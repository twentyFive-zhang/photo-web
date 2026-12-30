import "reflect-metadata";
import { describe, expect, test } from "bun:test";
import { ConflictException, NotFoundException } from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { StorageService } from "../storage/storage.service.js";
import {
  MANAGED_UPLOAD_COMPLETED_TTL_SECONDS,
  NetdiskSyncService,
} from "./netdisk-sync.service.js";

/**
 * 后台上传任务删除 + completed 自动清理（JIANGLIUER-552）：
 * - 仅终态（completed/failed）的 uploadManaged 任务可手动删（job.remove）；
 * - active/waiting/delayed 进行中拒绝（409 ConflictException），任务不受影响；
 * - 非 uploadManaged 任务 / 不存在的 id 拒绝（404 NotFoundException）；
 * - completed 超龄（30s TTL）从列表过滤并主动移除（含上线前遗留的旧任务），
 *   未超龄短暂保留；failed 不自动消失（保留失败原因，仍可手动删）；
 * - 删除/自动清理只碰队列任务记录，不触碰 prisma / 百度网盘 / 存储（已上传
 *   文件、托管登记、照片索引均不受影响）。
 */

const TTL_MS = MANAGED_UPLOAD_COMPLETED_TTL_SECONDS * 1000;

interface FakeJob {
  id: string;
  data: { type: string; [key: string]: unknown };
  state: string;
  timestamp: number;
  finishedOn?: number;
  failedReason?: string;
  progress?: number;
  removed: number;
  removeError?: Error;
  getState: () => Promise<string>;
  remove: () => Promise<void>;
}

interface JobOptions {
  finishedOn?: number;
  timestamp?: number;
  failedReason?: string;
  removeError?: Error;
}

function makeJob(
  id: string,
  type: "uploadManaged" | "push" | "scan",
  state: string,
  options: JobOptions = {},
): FakeJob {
  const data =
    type === "uploadManaged"
      ? {
          type,
          taskId: "t1",
          tempPath: "/tmp/fake.part",
          destPath: "/apps/photo-app/upload/photo.jpg",
          filename: "photo.jpg",
          size: 1024,
        }
      : type === "push"
        ? { type, photoId: "photo-1" }
        : { type, source: "manual" };
  const job: FakeJob = {
    id,
    data,
    state,
    timestamp: options.timestamp ?? Date.now(),
    finishedOn: options.finishedOn,
    failedReason: options.failedReason,
    progress: 0,
    removed: 0,
    removeError: options.removeError,
    getState: async () => job.state,
    remove: async () => {
      if (job.removeError) {
        throw job.removeError;
      }
      job.removed += 1;
      // 真队列 remove 后 job 不再可取到
      jobs.delete(id);
    },
  };
  return job;
}

/** 队列假体：按 jobId 查 job（与 BullMQ queue.getJob 语义一致）。 */
let jobs = new Map<string, FakeJob>();

function makeSyncService() {
  jobs = new Map();
  const forbidden = (name: string) => () => {
    throw new Error(`删除/清理任务不应访问 ${name}`);
  };
  const prisma = new Proxy(
    {},
    {
      get: (_target, prop) => {
        forbidden(`prisma.${String(prop)}`)();
      },
    },
  ) as unknown as PrismaService;
  const baiduApi = new Proxy(
    {},
    {
      get: (_target, prop) => {
        forbidden(`baiduApi.${String(prop)}`)();
      },
    },
  );
  const credentials = new Proxy(
    {},
    {
      get: (_target, prop) => {
        forbidden(`credentials.${String(prop)}`)();
      },
    },
  );
  const storage = new Proxy(
    {},
    {
      get: (_target, prop) => {
        forbidden(`storage.${String(prop)}`)();
      },
    },
  ) as unknown as StorageService;
  const config = new Proxy(
    {},
    {
      get: (_target, prop) => {
        forbidden(`config.${String(prop)}`)();
      },
    },
  );
  const queue = {
    getJob: async (jobId: string) => jobs.get(jobId) ?? null,
    getJobs: async (types: string[], start = 0, end = -1) => {
      const all = [...jobs.values()]
        .filter((job) => types.includes(job.state))
        .sort((a, b) => b.timestamp - a.timestamp);
      return all.slice(start, end < 0 ? undefined : end + 1);
    },
    upsertJobScheduler: async () => undefined,
  };

  const service = new NetdiskSyncService(
    prisma,
    baiduApi as never,
    credentials as never,
    storage,
    config as never,
    queue as never,
  );
  return service;
}

describe("NetdiskSyncService.removeManagedUpload", () => {
  test("completed 托管任务：调用 job.remove，任务从队列移除", async () => {
    const service = makeSyncService();
    const job = makeJob("managed-upload-t1", "uploadManaged", "completed", {
      finishedOn: Date.now(),
    });
    jobs.set(job.id, job);

    await service.removeManagedUpload("managed-upload-t1");

    expect(job.removed).toBe(1);
    expect(jobs.has("managed-upload-t1")).toBe(false);
  });

  test("failed 托管任务：同样允许删除", async () => {
    const service = makeSyncService();
    const job = makeJob("managed-upload-t2", "uploadManaged", "failed", {
      finishedOn: Date.now(),
    });
    jobs.set(job.id, job);

    await service.removeManagedUpload("managed-upload-t2");

    expect(job.removed).toBe(1);
  });

  test("兼容裸 taskId（入队响应返回值）：按 managed-upload- 前缀定位", async () => {
    const service = makeSyncService();
    const job = makeJob("managed-upload-t3", "uploadManaged", "completed", {
      finishedOn: Date.now(),
    });
    jobs.set(job.id, job);

    await service.removeManagedUpload("t3");

    expect(job.removed).toBe(1);
  });

  test("active 进行中任务：409 拒绝且任务不受影响", async () => {
    const service = makeSyncService();
    const job = makeJob("managed-upload-t4", "uploadManaged", "active");
    jobs.set(job.id, job);

    await expect(
      service.removeManagedUpload("managed-upload-t4"),
    ).rejects.toThrow(ConflictException);
    expect(job.removed).toBe(0);
    expect(jobs.has("managed-upload-t4")).toBe(true);
  });

  test("waiting 任务：409 拒绝且任务不受影响", async () => {
    const service = makeSyncService();
    const job = makeJob("managed-upload-t5", "uploadManaged", "waiting");
    jobs.set(job.id, job);

    await expect(
      service.removeManagedUpload("managed-upload-t5"),
    ).rejects.toThrow(ConflictException);
    expect(job.removed).toBe(0);
  });

  test("delayed 任务（重试退避中）：409 拒绝且任务不受影响", async () => {
    const service = makeSyncService();
    const job = makeJob("managed-upload-t6", "uploadManaged", "delayed");
    jobs.set(job.id, job);

    await expect(
      service.removeManagedUpload("managed-upload-t6"),
    ).rejects.toThrow(ConflictException);
    expect(job.removed).toBe(0);
  });

  test("非 uploadManaged 任务：404 拒绝，不误删 push/scan 等其他队列任务", async () => {
    const service = makeSyncService();
    const pushJob = makeJob("push-photo-1", "push", "completed");
    jobs.set(pushJob.id, pushJob);
    const scanJob = makeJob("scan-1", "scan", "completed");
    jobs.set(scanJob.id, scanJob);
    // 异常场景：即使 jobId 撞上 managed-upload- 前缀，data.type 不符也拒绝
    const disguised = makeJob("managed-upload-t7", "push", "completed");
    jobs.set(disguised.id, disguised);

    // 传 push 的 jobId → 归一化为 managed-upload-push-photo-1，查无此任务
    await expect(service.removeManagedUpload("push-photo-1")).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.removeManagedUpload("scan-1")).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      service.removeManagedUpload("managed-upload-t7"),
    ).rejects.toThrow(NotFoundException);

    expect(pushJob.removed).toBe(0);
    expect(scanJob.removed).toBe(0);
    expect(disguised.removed).toBe(0);
  });

  test("不存在的 id：404", async () => {
    const service = makeSyncService();

    await expect(
      service.removeManagedUpload("managed-upload-missing"),
    ).rejects.toThrow(NotFoundException);
  });

  test("并发删除/过期清理导致 remove 失败：任务已不在队列视为成功", async () => {
    const service = makeSyncService();
    const job = makeJob("managed-upload-t8", "uploadManaged", "completed", {
      finishedOn: Date.now(),
    });
    // 模拟 remove 时任务已被另一请求删掉（getJob 查不到）
    job.removeError = new Error("Missing key for job");
    const originalRemove = job.remove;
    job.remove = async () => {
      jobs.delete("managed-upload-t8");
      await originalRemove();
    };
    jobs.set(job.id, job);

    await expect(
      service.removeManagedUpload("managed-upload-t8"),
    ).resolves.toBeUndefined();
  });

  test("remove 失败但任务仍在队列：错误上抛", async () => {
    const service = makeSyncService();
    const job = makeJob("managed-upload-t9", "uploadManaged", "completed", {
      finishedOn: Date.now(),
      removeError: new Error("redis down"),
    });
    jobs.set(job.id, job);

    await expect(
      service.removeManagedUpload("managed-upload-t9"),
    ).rejects.toThrow("redis down");
  });
});

describe("NetdiskSyncService.listManagedUploads completed 自动清理", () => {
  test("未超龄 completed：短暂保留在列表中，不 remove", async () => {
    const service = makeSyncService();
    const now = Date.now();
    const job = makeJob("managed-upload-fresh", "uploadManaged", "completed", {
      timestamp: now - 5_000,
      finishedOn: now - 5_000,
    });
    jobs.set(job.id, job);

    const result = await service.listManagedUploads();

    expect(result.tasks.map((task) => task.id)).toEqual([
      "managed-upload-fresh",
    ]);
    expect(result.tasks[0]?.state).toBe("completed");
    expect(job.removed).toBe(0);
  });

  test("超龄 completed（超过 30s TTL）：从列表消失并主动 remove", async () => {
    const service = makeSyncService();
    const now = Date.now();
    const job = makeJob(
      "managed-upload-expired",
      "uploadManaged",
      "completed",
      {
        timestamp: now - TTL_MS - 1_000,
        finishedOn: now - TTL_MS - 1_000,
      },
    );
    jobs.set(job.id, job);

    const result = await service.listManagedUploads();

    expect(result.tasks).toEqual([]);
    expect(job.removed).toBe(1);
    expect(jobs.has("managed-upload-expired")).toBe(false);
  });

  test("上线前遗留的旧 completed（原 7 天保留期内）：不再显示并被清理", async () => {
    const service = makeSyncService();
    const now = Date.now();
    const legacy = makeJob(
      "managed-upload-legacy",
      "uploadManaged",
      "completed",
      {
        timestamp: now - 3 * 24 * 3600 * 1000,
        finishedOn: now - 3 * 24 * 3600 * 1000,
      },
    );
    jobs.set(legacy.id, legacy);
    const fresh = makeJob(
      "managed-upload-just-done",
      "uploadManaged",
      "completed",
      {
        timestamp: now - 1_000,
        finishedOn: now - 1_000,
      },
    );
    jobs.set(fresh.id, fresh);

    const result = await service.listManagedUploads();

    expect(result.tasks.map((task) => task.id)).toEqual([
      "managed-upload-just-done",
    ]);
    expect(legacy.removed).toBe(1);
    expect(fresh.removed).toBe(0);
  });

  test("failed 任务不自动消失：保留失败原因、不 remove（仍可手动删）", async () => {
    const service = makeSyncService();
    const now = Date.now();
    const job = makeJob("managed-upload-failed", "uploadManaged", "failed", {
      timestamp: now - 3 * 24 * 3600 * 1000,
      finishedOn: now - 3 * 24 * 3600 * 1000,
      failedReason: "网络超时",
    });
    jobs.set(job.id, job);

    const result = await service.listManagedUploads();

    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]).toMatchObject({
      id: "managed-upload-failed",
      state: "failed",
      error: "网络超时",
    });
    expect(job.removed).toBe(0);
  });

  test("非 uploadManaged 的 completed job：不返回也不 remove", async () => {
    const service = makeSyncService();
    const now = Date.now();
    const pushJob = makeJob("push-photo-1", "push", "completed", {
      timestamp: now - 3 * 24 * 3600 * 1000,
      finishedOn: now - 3 * 24 * 3600 * 1000,
    });
    jobs.set(pushJob.id, pushJob);

    const result = await service.listManagedUploads();

    expect(result.tasks).toEqual([]);
    expect(pushJob.removed).toBe(0);
  });

  test("超龄 completed 移除失败：仍从列表过滤（不让旧任务长期挂着）", async () => {
    const service = makeSyncService();
    const now = Date.now();
    const job = makeJob("managed-upload-stuck", "uploadManaged", "completed", {
      timestamp: now - TTL_MS - 1_000,
      finishedOn: now - TTL_MS - 1_000,
      removeError: new Error("redis down"),
    });
    jobs.set(job.id, job);

    const result = await service.listManagedUploads();

    expect(result.tasks).toEqual([]);
  });

  test("onModuleInit 启动兜底清理：移除遗留旧 completed，保留未超龄与 failed", async () => {
    const service = makeSyncService();
    const now = Date.now();
    const legacy = makeJob("managed-upload-old", "uploadManaged", "completed", {
      timestamp: now - 5 * 24 * 3600 * 1000,
      finishedOn: now - 5 * 24 * 3600 * 1000,
    });
    jobs.set(legacy.id, legacy);
    const fresh = makeJob("managed-upload-new", "uploadManaged", "completed", {
      timestamp: now - 1_000,
      finishedOn: now - 1_000,
    });
    jobs.set(fresh.id, fresh);
    const failed = makeJob("managed-upload-fail", "uploadManaged", "failed", {
      timestamp: now - 5 * 24 * 3600 * 1000,
      finishedOn: now - 5 * 24 * 3600 * 1000,
    });
    jobs.set(failed.id, failed);

    await service.onModuleInit();

    expect(legacy.removed).toBe(1);
    expect(fresh.removed).toBe(0);
    expect(failed.removed).toBe(0);
  });
});
