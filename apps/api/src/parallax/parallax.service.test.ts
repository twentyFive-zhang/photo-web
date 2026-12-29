import { describe, expect, spyOn, test } from "bun:test";
import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { AuthUser } from "@photo/shared";
import { type DepthStatus, Prisma } from "@prisma/client";
import {
  MAX_DEPTH_BATCH,
  ORPHAN_SWEEP_INTERVAL_MS,
  RECENT_DEPTH_JOB_WINDOW,
} from "./parallax.constants.js";
import { ParallaxService } from "./parallax.service.js";

/**
 * ParallaxService 单测（JIANGLIUER-528）：
 * 假 Prisma / Storage / Queue，不碰数据库 / Redis。
 * 覆盖 stale 恢复（TOCTOU 条件抢占）、代际 enqueue（active 旧代不吞 force）、
 * FAILED 重新入队、DB 先写、超时/失败传播、removeQueuedJobs、条件回写与 P2025 清理；
 * M4 追加批量 rebuildDepthBatch（mode 过滤/跳过在途/去重/租户/上限/中止）与
 * recoverOrphans（缺失 job 同代自愈/已存在不动/错误中止）。
 */

interface UpdateManyArgs {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
}

interface FakeDepthRow {
  photoId: string;
  revision: number;
  status: DepthStatus;
  key?: string | null;
  width?: number | null;
  height?: number | null;
  bytes?: number | null;
  model?: string | null;
  levels?: number;
  resolution?: number;
  error?: string | null;
  [key: string]: unknown;
}

/** 模拟 Prisma where 条件（标量相等 + `{ in: [...] }`）。 */
function matchesDepthWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  for (const [key, condition] of Object.entries(where)) {
    const value = row[key];
    if (
      typeof condition === "object" &&
      condition !== null &&
      "in" in condition
    ) {
      const allowed = (condition as { in?: unknown[] }).in;
      if (!Array.isArray(allowed) || !allowed.includes(value)) {
        return false;
      }
    } else if (value !== condition) {
      return false;
    }
  }
  return true;
}

function makeDbDepth(photoId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `depth-${photoId}`,
    photoId,
    status: "QUEUED",
    revision: 0,
    key: null,
    width: null,
    height: null,
    bytes: null,
    model: null,
    levels: 128,
    resolution: 518,
    error: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function makeP2025(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("记录不存在", {
    code: "P2025",
    clientVersion: "6.19.3",
  });
}

function makeService(
  options: {
    findMany?: Array<{ photoId: string; revision: number }>;
    /** jobId → BullMQ 状态 */
    existingJobs?: Record<string, string>;
    /** photoId → 入队前的 revision（缺省视为新照片 create，revision=0） */
    revisions?: Record<string, number>;
    photo?: { id: string } | null;
    /** album.findFirst 返回值（undefined 视为存在 id="album-1"） */
    album?: { id: string } | null;
    albumMembers?: Array<{
      photoId: string;
      photo: { depth: { status: DepthStatus } | null };
    }>;
    photoRows?: Array<{
      id: string;
      tenantId?: string;
      depth: { status: DepthStatus } | null;
    }>;
    updateManyCount?: number | ((args: UpdateManyArgs) => number);
    updateManyError?: Error;
    photoDepthRecord?: { revision: number } | null;
    addError?:
      | Error
      | ((data: { photoId?: string }, call: number) => Error | undefined);
    getJobError?: Error;
    /** getStats 的 photoDepth.groupBy 返回值（按状态聚合）。 */
    depthGroups?: Array<{
      status: DepthStatus;
      count?: number;
      bytes?: number | null;
    }>;
    /** queue.getJobCounts 返回值；传 Error 模拟队列不可用。 */
    jobCounts?: Record<string, number> | Error;
    /** 提供后 updateMany 按 where 条件匹配并就地改写行（模拟真实 DB 条件写）。 */
    depthRows?: FakeDepthRow[];
  } = {},
) {
  const findManyArgs: unknown[] = [];
  const findUniqueArgs: unknown[] = [];
  const albumFindFirstArgs: unknown[] = [];
  const albumPhotoFindManyArgs: unknown[] = [];
  const photoFindManyArgs: unknown[] = [];
  const upserts: Array<{
    where: { photoId: string };
    update: Record<string, unknown>;
    create: Record<string, unknown>;
  }> = [];
  const updateManys: UpdateManyArgs[] = [];
  const adds: Array<{
    name: string;
    data: unknown;
    opts: Record<string, unknown>;
  }> = [];
  const removedJobIds: string[] = [];
  const deletedKeys: string[] = [];
  const groupByArgs: unknown[] = [];
  const jobCountCalls: string[][] = [];

  const revisions = new Map(Object.entries(options.revisions ?? {}));
  const jobs = new Map(Object.entries(options.existingJobs ?? {}));
  const depthRows = new Map<string, FakeDepthRow>();
  for (const row of options.depthRows ?? []) {
    depthRows.set(row.photoId, {
      key: null,
      width: null,
      height: null,
      bytes: null,
      model: null,
      error: null,
      ...row,
    });
  }

  const prisma = {
    photo: {
      findFirst: async () =>
        options.photo === undefined ? { id: "photo-1" } : options.photo,
      findUnique: async () =>
        options.photo === undefined ? { id: "photo-1" } : options.photo,
      findMany: async (args: {
        where?: { id?: { in?: string[] }; tenantId?: string };
      }) => {
        photoFindManyArgs.push(args);
        const ids = args.where?.id?.in;
        const tenantId = args.where?.tenantId;
        return (options.photoRows ?? []).filter((row) => {
          if (ids !== undefined && !ids.includes(row.id)) {
            return false;
          }
          if (tenantId !== undefined && row.tenantId !== tenantId) {
            return false;
          }
          return true;
        });
      },
    },
    album: {
      findFirst: async (args: unknown) => {
        albumFindFirstArgs.push(args);
        return options.album === undefined ? { id: "album-1" } : options.album;
      },
    },
    albumPhoto: {
      findMany: async (args: unknown) => {
        albumPhotoFindManyArgs.push(args);
        return options.albumMembers ?? [];
      },
    },
    photoDepth: {
      findMany: async (args: unknown) => {
        findManyArgs.push(args);
        return options.findMany ?? [];
      },
      findUnique: async (args: { where?: { photoId?: string } }) => {
        findUniqueArgs.push(args);
        if (options.photoDepthRecord !== undefined) {
          return options.photoDepthRecord;
        }
        if (options.depthRows !== undefined) {
          const row = depthRows.get(args.where?.photoId ?? "");
          return row ? { revision: row.revision } : null;
        }
        return { revision: 0 };
      },
      groupBy: async (args: unknown) => {
        groupByArgs.push(args);
        return (options.depthGroups ?? []).map((group) => ({
          status: group.status,
          _count: { _all: group.count ?? 0 },
          _sum: { bytes: group.bytes ?? null },
        }));
      },
      upsert: async (args: {
        where: { photoId: string };
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      }) => {
        upserts.push(args);
        const previous = revisions.get(args.where.photoId);
        const revision = previous === undefined ? 0 : previous + 1;
        revisions.set(args.where.photoId, revision);
        const base = previous === undefined ? args.create : args.update;
        return makeDbDepth(args.where.photoId, { ...base, revision });
      },
      updateMany: async (args: UpdateManyArgs) => {
        updateManys.push(args);
        if (options.updateManyError) {
          throw options.updateManyError;
        }
        if (typeof options.updateManyCount === "function") {
          return { count: options.updateManyCount(args) };
        }
        if (options.updateManyCount !== undefined) {
          return { count: options.updateManyCount };
        }
        if (options.depthRows === undefined) {
          return { count: 1 };
        }
        let count = 0;
        for (const row of depthRows.values()) {
          if (!matchesDepthWhere(row, args.where)) {
            continue;
          }
          Object.assign(row, args.data);
          count += 1;
        }
        return { count };
      },
    },
  };
  const storage = {
    deleteIfExists: async (key: string) => {
      deletedKeys.push(key);
    },
  };
  let addCalls = 0;
  const queue = {
    getJob: async (jobId: string) => {
      if (options.getJobError) {
        throw options.getJobError;
      }
      const state = jobs.get(jobId);
      if (state === undefined) {
        return null;
      }
      return {
        getState: async () => state,
        remove: async () => {
          removedJobIds.push(jobId);
          jobs.delete(jobId);
        },
      };
    },
    getJobCounts: async (...types: string[]) => {
      jobCountCalls.push(types);
      if (options.jobCounts instanceof Error) {
        throw options.jobCounts;
      }
      return options.jobCounts ?? {};
    },
    add: async (name: string, data: unknown, opts: Record<string, unknown>) => {
      const call = addCalls;
      addCalls += 1;
      const error =
        typeof options.addError === "function"
          ? options.addError(data as { photoId?: string }, call)
          : options.addError;
      if (error) {
        throw error;
      }
      adds.push({ name, data, opts });
      return {};
    },
  };

  const service = new ParallaxService(
    prisma as never,
    storage as never,
    queue as never,
  );
  return {
    service,
    findManyArgs,
    findUniqueArgs,
    albumFindFirstArgs,
    albumPhotoFindManyArgs,
    photoFindManyArgs,
    upserts,
    updateManys,
    adds,
    removedJobIds,
    deletedKeys,
    groupByArgs,
    jobCountCalls,
    depthRows,
  };
}

/** 捕获 service 内部 logger.warn，用于断言「中止时只 warn 一次」等。 */
function captureWarnings(service: ParallaxService): string[] {
  const warnings: string[] = [];
  const logger = (
    service as unknown as {
      logger: { warn: (message: string) => void };
    }
  ).logger;
  logger.warn = (message: string) => {
    warnings.push(message);
  };
  return warnings;
}

/** 捕获 service 内部 logger.log（队列深度日志断言用）。 */
function captureLogs(service: ParallaxService): string[] {
  const logs: string[] = [];
  const logger = (
    service as unknown as {
      logger: { log: (message: string) => void };
    }
  ).logger;
  logger.log = (message: string) => {
    logs.push(message);
  };
  return logs;
}

const SUPER_ADMIN: AuthUser = {
  id: "user-1",
  username: "admin",
  nickname: null,
  role: "super_admin",
  mustChangePassword: false,
  tenantId: "tenant-main",
  tenantName: "admin",
};

const REGULAR_USER: AuthUser = {
  id: "user-2",
  username: "tenant-user",
  nickname: null,
  role: "user",
  mustChangePassword: false,
  tenantId: "tenant-a",
  tenantName: "tenant-a",
};

describe("ParallaxService 入队与恢复", () => {
  test("stale 恢复：条件 updateMany 抢占后按同代 jobId 重新入队", async () => {
    const { service, findManyArgs, updateManys, adds } = makeService({
      findMany: [
        { photoId: "photo-1", revision: 2 },
        { photoId: "photo-2", revision: 0 },
      ],
    });

    const recovered = await service.recoverStale();

    expect(recovered).toBe(2);
    expect(findManyArgs[0]).toEqual({
      where: { status: { in: ["QUEUED", "PROCESSING"] } },
      select: { photoId: true, revision: true },
    });
    expect(updateManys).toEqual([
      {
        where: {
          photoId: "photo-1",
          revision: 2,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { status: "QUEUED", error: null },
      },
      {
        where: {
          photoId: "photo-2",
          revision: 0,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { status: "QUEUED", error: null },
      },
    ]);
    expect(adds).toEqual([
      {
        name: "depth",
        data: { photoId: "photo-1", revision: 2 },
        opts: {
          attempts: 3,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: true,
          jobId: "depth-photo-1-r2",
        },
      },
      {
        name: "depth",
        data: { photoId: "photo-2", revision: 0 },
        opts: {
          attempts: 3,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: true,
          jobId: "depth-photo-2-r0",
        },
      },
    ]);
  });

  test("stale 恢复 TOCTOU：快照后已被新代/状态变化抢先（count=0）则不 add", async () => {
    const { service, adds, updateManys } = makeService({
      findMany: [{ photoId: "photo-1", revision: 1 }],
      updateManyCount: 0,
    });

    const recovered = await service.recoverStale();

    expect(recovered).toBe(0);
    expect(updateManys).toHaveLength(1);
    expect(adds).toEqual([]);
  });

  test("onApplicationBootstrap 触发 stale 恢复", async () => {
    const { service, adds } = makeService({
      findMany: [{ photoId: "photo-1", revision: 3 }],
    });
    try {
      await service.onApplicationBootstrap();

      expect(adds).toHaveLength(1);
      expect(adds[0].opts.jobId).toBe("depth-photo-1-r3");
    } finally {
      service.onModuleDestroy();
    }
  });

  test("孤儿扫描定时器生命周期：重复 bootstrap 幂等，destroy 清理", async () => {
    const { service } = makeService();
    let unrefCalled = 0;
    const fakeTimer = {
      unref: () => {
        unrefCalled += 1;
      },
    } as unknown as ReturnType<typeof setInterval>;
    const fakeSetInterval = (() => fakeTimer) as unknown as typeof setInterval;
    const setIntervalSpy = spyOn(globalThis, "setInterval").mockImplementation(
      fakeSetInterval,
    );
    const fakeClearInterval = (() =>
      undefined) as unknown as typeof clearInterval;
    const clearIntervalSpy = spyOn(
      globalThis,
      "clearInterval",
    ).mockImplementation(fakeClearInterval);
    try {
      await service.onApplicationBootstrap();
      await service.onApplicationBootstrap();
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(setIntervalSpy.mock.calls[0]?.[1]).toBe(ORPHAN_SWEEP_INTERVAL_MS);
      expect(unrefCalled).toBe(1);

      service.onModuleDestroy();
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
      expect(clearIntervalSpy.mock.calls[0]?.[0]).toBe(fakeTimer);

      // 已清理后再 destroy 不重复清理；再次 bootstrap 可重新创建
      service.onModuleDestroy();
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
      await service.onApplicationBootstrap();
      expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    } finally {
      service.onModuleDestroy();
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });

  test("首次 enqueue：upsert QUEUED/revision=0/清元数据，add 带代际 jobId", async () => {
    const { service, upserts, adds } = makeService();

    const depth = await service.enqueue("photo-1");

    expect(upserts).toEqual([
      {
        where: { photoId: "photo-1" },
        update: {
          status: "QUEUED",
          error: null,
          revision: { increment: 1 },
          key: null,
          width: null,
          height: null,
          bytes: null,
          model: null,
        },
        create: {
          photoId: "photo-1",
          status: "QUEUED",
          levels: 128,
          resolution: 518,
        },
      },
    ]);
    expect(adds).toEqual([
      {
        name: "depth",
        data: { photoId: "photo-1", revision: 0 },
        opts: {
          attempts: 3,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: true,
          jobId: "depth-photo-1-r0",
        },
      },
    ]);
    expect(depth.status).toBe("QUEUED");
    expect(depth.revision).toBe(0);
  });

  test("重复 enqueue：revision 自增，新 jobId 入队，旧 waiting 代任务被移除", async () => {
    const { service, adds, removedJobIds } = makeService({
      revisions: { "photo-1": 3 },
      existingJobs: { "depth-photo-1-r3": "waiting" },
    });

    const depth = await service.enqueue("photo-1");

    expect(depth.revision).toBe(4);
    expect(removedJobIds).toEqual(["depth-photo-1-r3"]);
    expect(adds).toHaveLength(1);
    expect(adds[0].data).toEqual({ photoId: "photo-1", revision: 4 });
    expect(adds[0].opts.jobId).toBe("depth-photo-1-r4");
  });

  test("旧代 job active 时 force 重算：不删旧任务，新代 job 正常入队不被吞", async () => {
    const { service, adds, removedJobIds } = makeService({
      revisions: { "photo-1": 0 },
      existingJobs: { "depth-photo-1-r0": "active" },
    });

    const depth = await service.enqueue("photo-1", { force: true });

    expect(depth.revision).toBe(1);
    expect(removedJobIds).toEqual([]);
    expect(adds).toHaveLength(1);
    expect(adds[0].data).toEqual({ photoId: "photo-1", revision: 1 });
    expect(adds[0].opts.jobId).toBe("depth-photo-1-r1");
  });

  test("FAILED 的照片重新入队：移除残留 failed 的旧代任务并开新代", async () => {
    const { service, adds, removedJobIds } = makeService({
      revisions: { "photo-1": 0 },
      existingJobs: { "depth-photo-1-r0": "failed" },
    });

    await service.enqueue("photo-1");

    expect(removedJobIds).toEqual(["depth-photo-1-r0"]);
    expect(adds).toHaveLength(1);
    expect(adds[0].opts.jobId).toBe("depth-photo-1-r1");
  });

  test("rebuildDepth：照片不存在抛 404，不 upsert 不入队", async () => {
    const { service, upserts, adds } = makeService({ photo: null });

    await expect(
      service.rebuildDepth(SUPER_ADMIN, "photo-missing"),
    ).rejects.toThrow(NotFoundException);
    expect(upserts).toEqual([]);
    expect(adds).toEqual([]);
  });

  test("rebuildDepth：照片存在按新代入队并返回 depth 状态", async () => {
    const { service, adds } = makeService({
      revisions: { "photo-1": 2 },
      existingJobs: { "depth-photo-1-r2": "delayed" },
    });

    const depth = await service.rebuildDepth(SUPER_ADMIN, "photo-1");

    expect(adds).toHaveLength(1);
    expect(adds[0].data).toEqual({ photoId: "photo-1", revision: 3 });
    expect(adds[0].opts.jobId).toBe("depth-photo-1-r3");
    expect(depth.photoId).toBe("photo-1");
    expect(depth.status).toBe("QUEUED");
    expect(depth.revision).toBe(3);
  });

  test("队列异常（Redis 离线/超时）：先写 DB QUEUED 再抛错，rebuild-depth 不挂起", async () => {
    const { service, upserts, adds } = makeService({
      addError: new Error("Redis 不可用"),
    });

    await expect(service.rebuildDepth(SUPER_ADMIN, "photo-1")).rejects.toThrow(
      "Redis 不可用",
    );
    expect(upserts).toHaveLength(1);
    expect(upserts[0].update).toMatchObject({
      status: "QUEUED",
      error: null,
      revision: { increment: 1 },
    });
    expect(adds).toEqual([]);
  });

  test("removeQueuedJobs：只移除 waiting/delayed，active 保留", async () => {
    const { service, removedJobIds } = makeService({
      findMany: [
        { photoId: "photo-1", revision: 2 },
        { photoId: "photo-2", revision: 0 },
        { photoId: "photo-3", revision: 1 },
      ],
      existingJobs: {
        "depth-photo-1-r2": "waiting",
        "depth-photo-2-r0": "delayed",
        "depth-photo-3-r1": "active",
      },
    });

    await service.removeQueuedJobs(["photo-1", "photo-2", "photo-3"]);

    expect([...removedJobIds].sort()).toEqual([
      "depth-photo-1-r2",
      "depth-photo-2-r0",
    ]);
  });

  test("markReady/markFailed/recordAttemptError 带 revision 条件回写", async () => {
    const { service, updateManys } = makeService();

    await service.markReady("photo-1", 2, {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });
    await service.recordAttemptError("photo-1", 2, new Error("attempt boom"));
    await service.markFailed("photo-1", 2, new Error("final boom"));

    expect(updateManys).toEqual([
      {
        where: {
          photoId: "photo-1",
          revision: 2,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: {
          status: "READY",
          key: "photos/pub-1/depth.png",
          width: 4,
          height: 3,
          bytes: 12,
          model: "depth-anything",
          levels: 128,
          resolution: 518,
          error: null,
        },
      },
      {
        where: {
          photoId: "photo-1",
          revision: 2,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { error: "attempt boom" },
      },
      {
        where: {
          photoId: "photo-1",
          revision: 2,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: {
          status: "FAILED",
          error: "final boom",
          key: null,
          width: null,
          height: null,
          bytes: null,
          model: null,
        },
      },
    ]);
  });

  test("状态守卫：markFailed/recordAttemptError/markReady 不覆盖 READY/FAILED 行", async () => {
    const readyResult = {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 1234,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    };
    const { service, depthRows, deletedKeys } = makeService({
      depthRows: [
        {
          photoId: "photo-ready",
          revision: 2,
          status: "READY",
          key: "photos/pub-1/depth.png",
          bytes: 1234,
          error: null,
        },
        {
          photoId: "photo-failed",
          revision: 2,
          status: "FAILED",
          key: null,
          bytes: null,
          error: "old failure",
        },
      ],
    });

    await service.markFailed("photo-ready", 2, new Error("late failure"));
    await service.recordAttemptError(
      "photo-ready",
      2,
      new Error("late attempt"),
    );
    const readyOnReady = await service.markReady("photo-ready", 2, readyResult);
    await service.markFailed("photo-failed", 2, new Error("another"));
    await service.recordAttemptError("photo-failed", 2, new Error("attempt"));
    const readyOnFailed = await service.markReady(
      "photo-failed",
      2,
      readyResult,
    );

    expect(readyOnReady).toBe(false);
    expect(readyOnFailed).toBe(false);
    expect(depthRows.get("photo-ready")).toMatchObject({
      status: "READY",
      key: "photos/pub-1/depth.png",
      bytes: 1234,
      error: null,
    });
    expect(depthRows.get("photo-failed")).toMatchObject({
      status: "FAILED",
      key: null,
      bytes: null,
      error: "old failure",
    });
    expect(deletedKeys).toEqual([]);
  });

  test("状态守卫：QUEUED/PROCESSING 中间态仍可迁移到 READY/FAILED", async () => {
    const { service, depthRows, updateManys } = makeService({
      depthRows: [
        { photoId: "photo-queued", revision: 1, status: "QUEUED" },
        {
          photoId: "photo-processing",
          revision: 1,
          status: "PROCESSING",
          error: "previous attempt",
        },
      ],
    });

    await service.recordAttemptError(
      "photo-queued",
      1,
      new Error("attempt boom"),
    );
    expect(depthRows.get("photo-queued")).toMatchObject({
      status: "QUEUED",
      error: "attempt boom",
    });
    const readyApplied = await service.markReady("photo-processing", 1, {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });
    await service.markFailed("photo-queued", 1, new Error("final boom"));

    expect(readyApplied).toBe(true);
    expect(depthRows.get("photo-processing")).toMatchObject({
      status: "READY",
      key: "photos/pub-1/depth.png",
      bytes: 12,
      error: null,
    });
    expect(depthRows.get("photo-queued")).toMatchObject({
      status: "FAILED",
      error: "final boom",
      key: null,
      bytes: null,
    });
    for (const update of updateManys) {
      expect(update.where.status).toEqual({
        in: ["QUEUED", "PROCESSING"],
      });
    }
  });

  test("markReady 未命中且新代已上位：不动文件（不 deleteIfExists）", async () => {
    const { service, deletedKeys, findUniqueArgs } = makeService({
      updateManyCount: 0,
      photoDepthRecord: { revision: 3 },
    });

    const applied = await service.markReady("photo-1", 2, {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });

    expect(applied).toBe(false);
    expect(findUniqueArgs).toEqual([
      { where: { photoId: "photo-1" }, select: { revision: true } },
    ]);
    expect(deletedKeys).toEqual([]);
  });

  test("markReady P2025 分支：清理刚写入的 depth 文件", async () => {
    const { service, deletedKeys } = makeService({
      updateManyError: makeP2025(),
    });

    const applied = await service.markReady("photo-1", 2, {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });

    expect(applied).toBe(false);
    expect(deletedKeys).toEqual(["photos/pub-1/depth.png"]);
  });

  test("markReady 未命中且记录随照片删除（findUnique=null）：清理 depth 文件", async () => {
    const { service, deletedKeys } = makeService({
      updateManyCount: 0,
      photoDepthRecord: null,
    });

    const applied = await service.markReady("photo-1", 2, {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });

    expect(applied).toBe(false);
    expect(deletedKeys).toEqual(["photos/pub-1/depth.png"]);
  });
});

describe("ParallaxService.rebuildDepthBatch", () => {
  test("album + pending：缺失与 FAILED 入队，READY/QUEUED/PROCESSING 跳过", async () => {
    const {
      service,
      adds,
      upserts,
      albumFindFirstArgs,
      albumPhotoFindManyArgs,
    } = makeService({
      albumMembers: [
        { photoId: "p-missing", photo: { depth: null } },
        { photoId: "p-failed", photo: { depth: { status: "FAILED" } } },
        { photoId: "p-ready", photo: { depth: { status: "READY" } } },
        { photoId: "p-queued", photo: { depth: { status: "QUEUED" } } },
        {
          photoId: "p-processing",
          photo: { depth: { status: "PROCESSING" } },
        },
      ],
    });

    const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
      albumId: "album-1",
      mode: "pending",
    });

    expect(result).toEqual({ queued: 2, failed: 0, skipped: 3, remaining: 0 });
    expect(albumFindFirstArgs).toEqual([
      { where: { id: "album-1" }, select: { id: true } },
    ]);
    expect(albumPhotoFindManyArgs).toEqual([
      {
        where: { albumId: "album-1" },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: {
          photoId: true,
          photo: { select: { depth: { select: { status: true } } } },
        },
      },
    ]);
    expect(upserts.map((u) => u.where.photoId)).toEqual([
      "p-missing",
      "p-failed",
    ]);
    expect(upserts[0]?.update).toMatchObject({ status: "QUEUED", error: null });
    expect(adds.map((a) => (a.data as { photoId: string }).photoId)).toEqual([
      "p-missing",
      "p-failed",
    ]);
  });

  test("album + failed：仅 FAILED 入队，缺失/READY 跳过", async () => {
    const { service, adds } = makeService({
      albumMembers: [
        { photoId: "p-missing", photo: { depth: null } },
        { photoId: "p-failed", photo: { depth: { status: "FAILED" } } },
        { photoId: "p-ready", photo: { depth: { status: "READY" } } },
      ],
    });

    const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
      albumId: "album-1",
      mode: "failed",
    });

    expect(result).toEqual({ queued: 1, failed: 0, skipped: 2, remaining: 0 });
    expect(adds).toHaveLength(1);
    expect(adds[0]?.data).toEqual({ photoId: "p-failed", revision: 0 });
  });

  test("album + all：强制重算全部非在途，QUEUED/PROCESSING 一律跳过", async () => {
    const { service, adds } = makeService({
      albumMembers: [
        { photoId: "p-missing", photo: { depth: null } },
        { photoId: "p-failed", photo: { depth: { status: "FAILED" } } },
        { photoId: "p-ready", photo: { depth: { status: "READY" } } },
        { photoId: "p-queued", photo: { depth: { status: "QUEUED" } } },
        {
          photoId: "p-processing",
          photo: { depth: { status: "PROCESSING" } },
        },
      ],
    });

    const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
      albumId: "album-1",
      mode: "all",
    });

    expect(result).toEqual({ queued: 3, failed: 0, skipped: 2, remaining: 0 });
    expect(adds.map((a) => (a.data as { photoId: string }).photoId)).toEqual([
      "p-missing",
      "p-failed",
      "p-ready",
    ]);
  });

  test("album 不存在/不可见 → 404；非超管校验租户并约束成员照片租户", async () => {
    const missing = makeService({
      album: null,
      albumMembers: [{ photoId: "p-missing", photo: { depth: null } }],
    });
    await expect(
      missing.service.rebuildDepthBatch(REGULAR_USER, {
        albumId: "album-x",
        mode: "pending",
      }),
    ).rejects.toThrow(NotFoundException);
    expect(missing.albumFindFirstArgs).toEqual([
      {
        where: { id: "album-x", tenantId: "tenant-a" },
        select: { id: true },
      },
    ]);
    expect(missing.adds).toEqual([]);

    const visible = makeService({
      albumMembers: [{ photoId: "p-missing", photo: { depth: null } }],
    });
    const result = await visible.service.rebuildDepthBatch(REGULAR_USER, {
      albumId: "album-1",
      mode: "pending",
    });
    expect(result.queued).toBe(1);
    expect(visible.albumPhotoFindManyArgs[0]).toMatchObject({
      where: { albumId: "album-1", photo: { tenantId: "tenant-a" } },
    });
  });

  test("photoIds 去重保序 + 非超管租户过滤 + 不存在/不可见计入 skipped", async () => {
    const { service, adds, photoFindManyArgs } = makeService({
      photoRows: [
        { id: "p3", tenantId: "tenant-a", depth: null },
        { id: "p2", tenantId: "tenant-b", depth: null },
        { id: "p1", tenantId: "tenant-a", depth: { status: "FAILED" } },
      ],
    });

    const result = await service.rebuildDepthBatch(REGULAR_USER, {
      photoIds: ["p3", "p2", "p1", "p3", "ghost"],
      mode: "pending",
    });

    expect(result).toEqual({ queued: 2, failed: 0, skipped: 2, remaining: 0 });
    expect(photoFindManyArgs).toEqual([
      {
        where: {
          id: { in: ["p3", "p2", "p1", "ghost"] },
          tenantId: "tenant-a",
        },
        select: { id: true, depth: { select: { status: true } } },
      },
    ]);
    expect(adds.map((a) => (a.data as { photoId: string }).photoId)).toEqual([
      "p3",
      "p1",
    ]);
  });

  test("photoIds 超管全局：where 不带 tenantId，跨租户照片都可入队", async () => {
    const { service, adds, photoFindManyArgs } = makeService({
      photoRows: [
        { id: "p1", tenantId: "tenant-a", depth: null },
        { id: "p2", tenantId: "tenant-b", depth: null },
      ],
    });

    const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
      photoIds: ["p1", "p2"],
      mode: "pending",
    });

    expect(result).toEqual({ queued: 2, failed: 0, skipped: 0, remaining: 0 });
    expect(photoFindManyArgs).toEqual([
      {
        where: { id: { in: ["p1", "p2"] } },
        select: { id: true, depth: { select: { status: true } } },
      },
    ]);
    expect(adds).toHaveLength(2);
  });

  test("全库 scope（都不给）：超管不筛租户、按 createdAt asc，默认过滤缺失/FAILED", async () => {
    const { service, adds, photoFindManyArgs } = makeService({
      photoRows: [
        { id: "p1", tenantId: "tenant-a", depth: null },
        { id: "p2", tenantId: "tenant-b", depth: { status: "FAILED" } },
        { id: "p3", tenantId: "tenant-a", depth: { status: "READY" } },
      ],
    });

    const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
      mode: "pending",
    });

    expect(result).toEqual({ queued: 2, failed: 0, skipped: 1, remaining: 0 });
    expect(photoFindManyArgs).toEqual([
      {
        where: {},
        orderBy: { createdAt: "asc" },
        select: { id: true, depth: { select: { status: true } } },
      },
    ]);
    expect(adds.map((a) => (a.data as { photoId: string }).photoId)).toEqual([
      "p1",
      "p2",
    ]);
  });

  test("全库 scope：非超管 where 带 tenantId", async () => {
    const { service, photoFindManyArgs } = makeService({
      photoRows: [{ id: "p1", tenantId: "tenant-a", depth: null }],
    });

    const result = await service.rebuildDepthBatch(REGULAR_USER, {
      mode: "pending",
    });

    expect(result.queued).toBe(1);
    expect(photoFindManyArgs[0]).toMatchObject({
      where: { tenantId: "tenant-a" },
      orderBy: { createdAt: "asc" },
    });
  });

  test("单次最多入队 MAX_DEPTH_BATCH 张：超出部分计入 remaining", async () => {
    const total = MAX_DEPTH_BATCH + 2;
    const photoRows = Array.from({ length: total }, (_, index) => ({
      id: `p-${index}`,
      tenantId: "tenant-a",
      depth: null,
    }));
    const { service, adds } = makeService({ photoRows });

    const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
      mode: "pending",
    });

    expect(result).toEqual({
      queued: MAX_DEPTH_BATCH,
      failed: 0,
      skipped: 0,
      remaining: 2,
    });
    expect(adds).toHaveLength(MAX_DEPTH_BATCH);
    expect((adds[0].data as { photoId: string }).photoId).toBe("p-0");
    expect(
      (adds[MAX_DEPTH_BATCH - 1].data as { photoId: string }).photoId,
    ).toBe(`p-${MAX_DEPTH_BATCH - 1}`);
  });

  test("单张入队失败 failed++ 并继续处理后续候选", async () => {
    const { service, adds } = makeService({
      photoRows: [
        { id: "p1", depth: null },
        { id: "p2", depth: null },
        { id: "p3", depth: null },
      ],
      addError: (data) =>
        data.photoId === "p1" ? new Error("Redis 抖了一下") : undefined,
    });
    const warnings = captureWarnings(service);

    const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
      photoIds: ["p1", "p2", "p3"],
      mode: "pending",
    });

    expect(result).toEqual({ queued: 2, failed: 1, skipped: 0, remaining: 0 });
    expect(adds.map((a) => (a.data as { photoId: string }).photoId)).toEqual([
      "p2",
      "p3",
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("p1");
  });

  test("队列不可用（ServiceUnavailableException）立即中止，未尝试候选计入 remaining", async () => {
    const { service, adds, upserts } = makeService({
      photoRows: [
        { id: "p1", depth: null },
        { id: "p2", depth: null },
        { id: "p3", depth: null },
      ],
      addError: () => new ServiceUnavailableException("深度任务队列操作超时"),
    });
    const warnings = captureWarnings(service);

    const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
      photoIds: ["p1", "p2", "p3"],
      mode: "pending",
    });

    expect(result).toEqual({ queued: 0, failed: 1, skipped: 0, remaining: 2 });
    expect(upserts.map((u) => u.where.photoId)).toEqual(["p1"]);
    expect(adds).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  test("Redis 连接级错误（立即拒绝）：同样中止本轮并填 remaining", async () => {
    const connectionErrors: Error[] = [
      Object.assign(new Error("Connection is closed."), {
        code: "ECONNREFUSED",
      }),
      Object.assign(new Error("Reached the max retries per request limit"), {
        name: "MaxRetriesPerRequestError",
      }),
      new Error("connect ECONNREFUSED 127.0.0.1:6379"),
    ];
    for (const connectionError of connectionErrors) {
      const { service, upserts, adds } = makeService({
        photoRows: [
          { id: "p1", depth: null },
          { id: "p2", depth: null },
          { id: "p3", depth: null },
        ],
        addError: () => connectionError,
      });
      const warnings = captureWarnings(service);

      const result = await service.rebuildDepthBatch(SUPER_ADMIN, {
        photoIds: ["p1", "p2", "p3"],
        mode: "pending",
      });

      expect(result).toEqual({
        queued: 0,
        failed: 1,
        skipped: 0,
        remaining: 2,
      });
      expect(upserts.map((u) => u.where.photoId)).toEqual(["p1"]);
      expect(adds).toEqual([]);
      expect(warnings).toHaveLength(1);
    }
  });
});

describe("ParallaxService.recoverOrphans", () => {
  test("孤儿 QUEUED 无 job：条件重置 QUEUED 并同 revision 同 jobId 重新入队", async () => {
    const { service, findManyArgs, updateManys, adds } = makeService({
      findMany: [{ photoId: "photo-1", revision: 2 }],
    });

    const recovered = await service.recoverOrphans();

    expect(recovered).toBe(1);
    expect(findManyArgs[0]).toEqual({
      where: { status: { in: ["QUEUED", "PROCESSING"] } },
      select: { photoId: true, revision: true },
    });
    expect(updateManys).toEqual([
      {
        where: {
          photoId: "photo-1",
          revision: 2,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { status: "QUEUED", error: null },
      },
    ]);
    expect(adds).toEqual([
      {
        name: "depth",
        data: { photoId: "photo-1", revision: 2 },
        opts: {
          attempts: 3,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: true,
          jobId: "depth-photo-1-r2",
        },
      },
    ]);
  });

  test("孤儿 PROCESSING 无 job：同样重置 QUEUED 并同 revision 重入队", async () => {
    const { service, updateManys, adds } = makeService({
      findMany: [{ photoId: "photo-2", revision: 5 }],
    });

    const recovered = await service.recoverOrphans();

    expect(recovered).toBe(1);
    expect(updateManys[0]?.data).toEqual({ status: "QUEUED", error: null });
    expect(adds[0]?.data).toEqual({ photoId: "photo-2", revision: 5 });
    expect(adds[0]?.opts.jobId).toBe("depth-photo-2-r5");
  });

  test("队列中已有同代 job（waiting/failed 瞬态）：不动 DB 也不重复 add", async () => {
    const { service, updateManys, adds, removedJobIds } = makeService({
      findMany: [
        { photoId: "photo-1", revision: 1 },
        { photoId: "photo-2", revision: 0 },
      ],
      existingJobs: {
        "depth-photo-1-r1": "waiting",
        "depth-photo-2-r0": "failed",
      },
    });

    const recovered = await service.recoverOrphans();

    expect(recovered).toBe(0);
    expect(updateManys).toEqual([]);
    expect(adds).toEqual([]);
    expect(removedJobIds).toEqual([]);
  });

  test("孤儿 TOCTOU：快照后已被新代/状态变化抢先（count=0）不 add", async () => {
    const { service, updateManys, adds } = makeService({
      findMany: [{ photoId: "photo-1", revision: 1 }],
      updateManyCount: 0,
    });

    const recovered = await service.recoverOrphans();

    expect(recovered).toBe(0);
    expect(updateManys).toHaveLength(1);
    expect(adds).toEqual([]);
  });

  test("单条 add 失败：warn 后继续下一行（下轮扫描重试）", async () => {
    const { service, updateManys, adds } = makeService({
      findMany: [
        { photoId: "photo-1", revision: 0 },
        { photoId: "photo-2", revision: 0 },
      ],
      addError: (data) =>
        data.photoId === "photo-1" ? new Error("add boom") : undefined,
    });
    const warnings = captureWarnings(service);

    const recovered = await service.recoverOrphans();

    expect(recovered).toBe(1);
    expect(updateManys).toHaveLength(2);
    expect(adds).toHaveLength(1);
    expect(adds[0]?.opts.jobId).toBe("depth-photo-2-r0");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("photo-1");
  });

  test("getJob 队列级错误（超时或连接失败）：只 warn 一次并中止本轮扫描", async () => {
    for (const error of [
      new ServiceUnavailableException("深度任务队列操作超时"),
      new Error("connect ECONNREFUSED"),
    ]) {
      const { service, updateManys, adds } = makeService({
        findMany: [
          { photoId: "photo-1", revision: 0 },
          { photoId: "photo-2", revision: 0 },
          { photoId: "photo-3", revision: 0 },
        ],
        getJobError: error,
      });
      const warnings = captureWarnings(service);

      const recovered = await service.recoverOrphans();

      expect(recovered).toBe(0);
      expect(updateManys).toEqual([]);
      expect(adds).toEqual([]);
      expect(warnings).toHaveLength(1);
    }
  });

  test("add 抛队列级错误（超时或 Redis 连接级）：warn 一次并中止本轮", async () => {
    const queueErrors: Error[] = [
      new ServiceUnavailableException("深度任务队列操作超时"),
      Object.assign(new Error("Connection is closed."), {
        code: "ECONNREFUSED",
      }),
    ];
    for (const queueError of queueErrors) {
      const { service, updateManys, adds } = makeService({
        findMany: [
          { photoId: "photo-1", revision: 0 },
          { photoId: "photo-2", revision: 0 },
        ],
        addError: queueError,
      });
      const warnings = captureWarnings(service);

      const recovered = await service.recoverOrphans();

      expect(recovered).toBe(0);
      expect(updateManys).toHaveLength(1);
      expect(adds).toEqual([]);
      expect(warnings).toHaveLength(1);
    }
  });
});

describe("ParallaxService.getStats 可观测性", () => {
  test("按状态聚合计数与 READY bytes，缺状态补 0；队列计数归一化", async () => {
    const { service, groupByArgs, jobCountCalls } = makeService({
      depthGroups: [
        { status: "READY", count: 3, bytes: 4096 },
        { status: "QUEUED", count: 2, bytes: null },
        { status: "FAILED", count: 1, bytes: null },
      ],
      jobCounts: { waiting: 2, active: 1, delayed: 0, failed: 4 },
    });

    const stats = await service.getStats();

    expect(groupByArgs).toEqual([
      { by: ["status"], _count: { _all: true }, _sum: { bytes: true } },
    ]);
    expect(jobCountCalls).toEqual([["waiting", "active", "delayed", "failed"]]);
    expect(stats.depth).toEqual({
      total: 6,
      queued: 2,
      processing: 0,
      ready: 3,
      failed: 1,
      bytes: 4096,
    });
    expect(stats.queue).toEqual({
      waiting: 2,
      active: 1,
      delayed: 0,
      failed: 4,
    });
    expect(stats.recent).toEqual({
      window: RECENT_DEPTH_JOB_WINDOW,
      total: 0,
      succeeded: 0,
      failed: 0,
      successRate: null,
      avgDurationMs: null,
      p95DurationMs: null,
      lastFailure: null,
    });
  });

  test("空库与缺队列计数字段均补 0", async () => {
    const { service } = makeService({ jobCounts: { waiting: 3 } });
    const stats = await service.getStats();
    expect(stats.depth).toEqual({
      total: 0,
      queued: 0,
      processing: 0,
      ready: 0,
      failed: 0,
      bytes: 0,
    });
    expect(stats.queue).toEqual({
      waiting: 3,
      active: 0,
      delayed: 0,
      failed: 0,
    });
  });

  test("队列不可用（错误/超时）→ queue=null，DB 统计照常返回", async () => {
    for (const error of [
      new Error("Connection is closed."),
      new ServiceUnavailableException("深度任务队列操作超时"),
    ]) {
      const { service } = makeService({
        depthGroups: [{ status: "READY", count: 2, bytes: 100 }],
        jobCounts: error,
      });
      const stats = await service.getStats();
      expect(stats.queue).toBeNull();
      expect(stats.depth).toEqual({
        total: 2,
        queued: 0,
        processing: 0,
        ready: 2,
        failed: 0,
        bytes: 100,
      });
    }
  });

  test("recent：成功率/均值/P95 仅统计成功，lastFailure 取最近失败", async () => {
    const { service } = makeService();
    service.recordDepthJobFailure("p-a", 50, new Error("first"));
    for (let duration = 1; duration <= 20; duration += 1) {
      service.recordDepthJobSuccess(`p-${duration}`, duration, 100);
    }
    service.recordDepthJobFailure("p-b", 70, new Error("second"));

    const { recent } = await service.getStats();

    expect(recent.window).toBe(RECENT_DEPTH_JOB_WINDOW);
    expect(recent.total).toBe(22);
    expect(recent.succeeded).toBe(20);
    expect(recent.failed).toBe(2);
    expect(recent.successRate).toBeCloseTo(20 / 22);
    // durations 1..20：均值 10.5 → 11；nearest-rank P95 = 第 19 个 = 19
    expect(recent.avgDurationMs).toBe(11);
    expect(recent.p95DurationMs).toBe(19);
    expect(recent.lastFailure?.photoId).toBe("p-b");
    expect(recent.lastFailure?.error).toBe("second");
    expect(typeof recent.lastFailure?.at).toBe("string");
  });

  test("recent：仅成功时 successRate=1 且 lastFailure=null", async () => {
    const { service } = makeService();
    service.recordDepthJobSuccess("p-1", 10.4, 100);
    service.recordDepthJobSuccess("p-2", 20.6, 100);
    const { recent } = await service.getStats();
    expect(recent.total).toBe(2);
    expect(recent.succeeded).toBe(2);
    expect(recent.failed).toBe(0);
    expect(recent.successRate).toBe(1);
    // 记录时四舍五入为 10 / 21，均值 15.5 → 16
    expect(recent.avgDurationMs).toBe(16);
    expect(recent.p95DurationMs).toBe(21);
    expect(recent.lastFailure).toBeNull();
  });

  test("recent：环形缓冲上限 100，淘汰最旧记录", async () => {
    const { service } = makeService();
    service.recordDepthJobFailure("p-old", 10, new Error("old failure"));
    for (let index = 0; index < RECENT_DEPTH_JOB_WINDOW; index += 1) {
      service.recordDepthJobSuccess(`p-${index}`, 5, 10);
    }
    const { recent } = await service.getStats();
    expect(recent.total).toBe(RECENT_DEPTH_JOB_WINDOW);
    expect(recent.succeeded).toBe(RECENT_DEPTH_JOB_WINDOW);
    expect(recent.failed).toBe(0);
    expect(recent.successRate).toBe(1);
    expect(recent.avgDurationMs).toBe(5);
    expect(recent.p95DurationMs).toBe(5);
    expect(recent.lastFailure).toBeNull();
  });
});

/** 捕获 startOrphanSweep 注册的 setInterval 回调并手动触发一次 tick。 */
async function withCapturedTick(
  service: ParallaxService,
  body: (tick: () => void) => Promise<void>,
): Promise<void> {
  let tick: (() => void) | undefined;
  const fakeTimer = {
    unref: () => undefined,
  } as unknown as ReturnType<typeof setInterval>;
  const setIntervalSpy = spyOn(globalThis, "setInterval").mockImplementation(((
    callback: (...args: unknown[]) => void,
  ) => {
    tick = callback as () => void;
    return fakeTimer;
  }) as unknown as typeof setInterval);
  const clearIntervalSpy = spyOn(
    globalThis,
    "clearInterval",
  ).mockImplementation((() => undefined) as unknown as typeof clearInterval);
  try {
    await service.onApplicationBootstrap();
    if (!tick) {
      throw new Error("未捕获到孤儿扫描 tick");
    }
    await body(tick);
  } finally {
    service.onModuleDestroy();
    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  }
}

describe("深度队列深度日志（孤儿扫描 tick）", () => {
  test("tick 后按 waiting/active/delayed 打一行日志（不查 failed）", async () => {
    const { service, jobCountCalls } = makeService({
      jobCounts: { waiting: 2, active: 1, delayed: 3, failed: 9 },
    });
    const logs = captureLogs(service);
    const warnings = captureWarnings(service);

    await withCapturedTick(service, async (tick) => {
      tick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(jobCountCalls).toEqual([["waiting", "active", "delayed"]]);
      expect(logs).toEqual(["深度队列：等待 2 · 处理中 1 · 延迟 3"]);
      expect(warnings).toEqual([]);
    });
  });

  test("空闲时不打日志；队列不可用静默忽略不刷屏", async () => {
    const idle = makeService({
      jobCounts: { waiting: 0, active: 0, delayed: 0, failed: 5 },
    });
    const idleLogs = captureLogs(idle.service);
    const idleWarnings = captureWarnings(idle.service);
    await withCapturedTick(idle.service, async (tick) => {
      tick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(idle.jobCountCalls).toEqual([["waiting", "active", "delayed"]]);
      expect(idleLogs).toEqual([]);
      expect(idleWarnings).toEqual([]);
    });

    const broken = makeService({
      jobCounts: new Error("Connection is closed."),
    });
    const brokenLogs = captureLogs(broken.service);
    const brokenWarnings = captureWarnings(broken.service);
    await withCapturedTick(broken.service, async (tick) => {
      tick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(broken.jobCountCalls).toEqual([["waiting", "active", "delayed"]]);
      expect(brokenLogs).toEqual([]);
      expect(brokenWarnings).toEqual([]);
    });
  });
});
