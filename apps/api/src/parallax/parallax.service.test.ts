import { describe, expect, test } from "bun:test";
import { NotFoundException } from "@nestjs/common";
import type { AuthUser } from "@photo/shared";
import { Prisma } from "@prisma/client";
import { ParallaxService } from "./parallax.service.js";

/**
 * ParallaxService 单测（JIANGLIUER-528）：
 * 假 Prisma / Storage / Queue，不碰数据库 / Redis。
 * 覆盖 stale 恢复（TOCTOU 条件抢占）、代际 enqueue（active 旧代不吞 force）、
 * FAILED 重新入队、DB 先写、超时/失败传播、removeQueuedJobs、条件回写与 P2025 清理。
 */

interface UpdateManyArgs {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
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
    updateManyCount?: number | ((args: UpdateManyArgs) => number);
    updateManyError?: Error;
    photoDepthRecord?: { revision: number } | null;
    addError?: Error;
  } = {},
) {
  const findManyArgs: unknown[] = [];
  const findUniqueArgs: unknown[] = [];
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

  const revisions = new Map(Object.entries(options.revisions ?? {}));
  const jobs = new Map(Object.entries(options.existingJobs ?? {}));

  const prisma = {
    photo: {
      findFirst: async () =>
        options.photo === undefined ? { id: "photo-1" } : options.photo,
      findUnique: async () =>
        options.photo === undefined ? { id: "photo-1" } : options.photo,
    },
    photoDepth: {
      findMany: async (args: unknown) => {
        findManyArgs.push(args);
        return options.findMany ?? [];
      },
      findUnique: async (args: unknown) => {
        findUniqueArgs.push(args);
        return options.photoDepthRecord === undefined
          ? { revision: 0 }
          : options.photoDepthRecord;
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
        const count =
          typeof options.updateManyCount === "function"
            ? options.updateManyCount(args)
            : (options.updateManyCount ?? 1);
        return { count };
      },
    },
  };
  const storage = {
    deleteIfExists: async (key: string) => {
      deletedKeys.push(key);
    },
  };
  const queue = {
    getJob: async (jobId: string) => {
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
    add: async (name: string, data: unknown, opts: Record<string, unknown>) => {
      if (options.addError) {
        throw options.addError;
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
    upserts,
    updateManys,
    adds,
    removedJobIds,
    deletedKeys,
  };
}

const SUPER_ADMIN: AuthUser = {
  id: "user-1",
  username: "admin",
  role: "super_admin",
  mustChangePassword: false,
  tenantId: "tenant-main",
  tenantName: "admin",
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

    await service.onApplicationBootstrap();

    expect(adds).toHaveLength(1);
    expect(adds[0].opts.jobId).toBe("depth-photo-1-r3");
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
        where: { photoId: "photo-1", revision: 2 },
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
        where: { photoId: "photo-1", revision: 2 },
        data: { error: "attempt boom" },
      },
      {
        where: { photoId: "photo-1", revision: 2 },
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

  test("markReady 未命中且新代已上位：不动文件（不 deleteIfExists）", async () => {
    const { service, deletedKeys, findUniqueArgs } = makeService({
      updateManyCount: 0,
      photoDepthRecord: { revision: 3 },
    });

    await service.markReady("photo-1", 2, {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });

    expect(findUniqueArgs).toEqual([
      { where: { photoId: "photo-1" }, select: { revision: true } },
    ]);
    expect(deletedKeys).toEqual([]);
  });

  test("markReady P2025 分支：清理刚写入的 depth 文件", async () => {
    const { service, deletedKeys } = makeService({
      updateManyError: makeP2025(),
    });

    await service.markReady("photo-1", 2, {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });

    expect(deletedKeys).toEqual(["photos/pub-1/depth.png"]);
  });

  test("markReady 未命中且记录随照片删除（findUnique=null）：清理 depth 文件", async () => {
    const { service, deletedKeys } = makeService({
      updateManyCount: 0,
      photoDepthRecord: null,
    });

    await service.markReady("photo-1", 2, {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });

    expect(deletedKeys).toEqual(["photos/pub-1/depth.png"]);
  });
});
