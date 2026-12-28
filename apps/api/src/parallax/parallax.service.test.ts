import { describe, expect, test } from "bun:test";
import { NotFoundException } from "@nestjs/common";
import { ParallaxService } from "./parallax.service.js";

/**
 * ParallaxService 单测（JIANGLIUER-528）：
 * 假 Prisma / Storage / Queue，不碰数据库 / Redis。
 * 覆盖 stale 恢复、重复 enqueue 幂等、FAILED 重新入队、force 抢占、rebuildDepth 404。
 */

interface FakeJob {
  state: string;
  remove: () => Promise<void>;
}

function makeDbDepth(photoId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `depth-${photoId}`,
    photoId,
    status: "QUEUED",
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

function makeService(
  options: {
    stale?: Array<{ photoId: string }>;
    existingJob?: FakeJob | null;
    photo?: { id: string } | null;
    updateError?: Error;
  } = {},
) {
  const findManyArgs: unknown[] = [];
  const upserts: Array<{
    where: { photoId: string };
    update: Record<string, unknown>;
    create: Record<string, unknown>;
  }> = [];
  const updates: Array<{
    where: { photoId: string };
    data: Record<string, unknown>;
  }> = [];
  const adds: Array<{
    name: string;
    data: unknown;
    opts: Record<string, unknown>;
  }> = [];
  const removedJobs: string[] = [];
  const deletedKeys: string[] = [];

  const prisma = {
    photo: {
      findUnique: async () =>
        options.photo === undefined ? { id: "photo-1" } : options.photo,
    },
    photoDepth: {
      findMany: async (args: unknown) => {
        findManyArgs.push(args);
        return options.stale ?? [];
      },
      upsert: async (args: {
        where: { photoId: string };
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      }) => {
        upserts.push(args);
        return makeDbDepth(args.where.photoId, {
          ...args.create,
          ...args.update,
        });
      },
      update: async (args: {
        where: { photoId: string };
        data: Record<string, unknown>;
      }) => {
        updates.push(args);
        if (options.updateError) {
          throw options.updateError;
        }
        return {};
      },
    },
  };
  const storage = {
    deleteIfExists: async (key: string) => {
      deletedKeys.push(key);
    },
  };
  const queue = {
    getJob: async () => {
      const job = options.existingJob;
      if (!job) {
        return null;
      }
      return {
        getState: async () => job.state,
        remove: async () => {
          removedJobs.push("removed");
          await job.remove();
        },
      };
    },
    add: async (name: string, data: unknown, opts: Record<string, unknown>) => {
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
    upserts,
    updates,
    adds,
    removedJobs,
    deletedKeys,
  };
}

describe("ParallaxService 入队与恢复", () => {
  test("stale 恢复：QUEUED/PROCESSING 全部重置 QUEUED 并重新入队", async () => {
    const { service, findManyArgs, upserts, adds } = makeService({
      stale: [{ photoId: "photo-1" }, { photoId: "photo-2" }],
    });

    const recovered = await service.recoverStale();

    expect(recovered).toBe(2);
    expect(findManyArgs[0]).toEqual({
      where: { status: { in: ["QUEUED", "PROCESSING"] } },
      select: { photoId: true },
    });
    expect(upserts).toEqual([
      {
        where: { photoId: "photo-1" },
        update: { status: "QUEUED", error: null },
        create: {
          photoId: "photo-1",
          status: "QUEUED",
          levels: 128,
          resolution: 518,
        },
      },
      {
        where: { photoId: "photo-2" },
        update: { status: "QUEUED", error: null },
        create: {
          photoId: "photo-2",
          status: "QUEUED",
          levels: 128,
          resolution: 518,
        },
      },
    ]);
    expect(adds).toEqual([
      {
        name: "depth",
        data: { photoId: "photo-1" },
        opts: {
          attempts: 3,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: true,
          jobId: "depth-photo-1",
        },
      },
      {
        name: "depth",
        data: { photoId: "photo-2" },
        opts: {
          attempts: 3,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: true,
          jobId: "depth-photo-2",
        },
      },
    ]);
  });

  test("onApplicationBootstrap 触发 stale 恢复", async () => {
    const { service, adds } = makeService({
      stale: [{ photoId: "photo-1" }],
    });

    await service.onApplicationBootstrap();

    expect(adds).toHaveLength(1);
    expect(adds[0].opts.jobId).toBe("depth-photo-1");
  });

  test("重复 enqueue（已有 waiting 任务）：不删旧任务，同 jobId 交给 BullMQ 去重", async () => {
    let removed = false;
    const { service, adds, removedJobs } = makeService({
      existingJob: {
        state: "waiting",
        remove: async () => {
          removed = true;
        },
      },
    });

    const depth = await service.enqueue("photo-1");

    expect(removed).toBe(false);
    expect(removedJobs).toEqual([]);
    expect(adds).toHaveLength(1);
    expect(adds[0].opts.jobId).toBe("depth-photo-1");
    expect(depth.status).toBe("QUEUED");
  });

  test("FAILED 的照片重新入队：先移除残留 failed 任务再 add", async () => {
    const { service, adds, removedJobs } = makeService({
      existingJob: { state: "failed", remove: async () => undefined },
    });

    await service.enqueue("photo-1");

    expect(removedJobs).toEqual(["removed"]);
    expect(adds).toHaveLength(1);
    expect(adds[0].opts.jobId).toBe("depth-photo-1");
  });

  test("force 重算：抢占旧 waiting 任务并重新 enqueue", async () => {
    const { service, adds, removedJobs } = makeService({
      existingJob: { state: "waiting", remove: async () => undefined },
    });

    await service.enqueue("photo-1", { force: true });

    expect(removedJobs).toEqual(["removed"]);
    expect(adds).toHaveLength(1);
  });

  test("rebuildDepth：照片不存在抛 404，不入队", async () => {
    const { service, adds } = makeService({ photo: null });

    await expect(service.rebuildDepth("photo-missing")).rejects.toThrow(
      NotFoundException,
    );
    expect(adds).toEqual([]);
  });

  test("rebuildDepth：照片存在按 force 入队并返回 depth 状态", async () => {
    const { service, adds } = makeService();

    const depth = await service.rebuildDepth("photo-1");

    expect(adds).toHaveLength(1);
    expect(adds[0].opts.jobId).toBe("depth-photo-1");
    expect(depth.photoId).toBe("photo-1");
    expect(depth.status).toBe("QUEUED");
  });

  test("removeQueuedJobs：只移除 waiting/delayed 任务，活跃任务保留", async () => {
    const activeJob = {
      state: "active",
      remove: async () => undefined,
    };
    const { service, removedJobs } = makeService({
      existingJob: activeJob,
    });

    await service.removeQueuedJobs(["photo-1"]);

    expect(removedJobs).toEqual([]);
  });

  test("markReady/markFailed 写入 READY/FAILED 元数据", async () => {
    const { service, updates } = makeService();

    await service.markReady("photo-1", {
      key: "photos/pub-1/depth.png",
      width: 4,
      height: 3,
      bytes: 12,
      model: "depth-anything",
      levels: 128,
      resolution: 518,
    });
    await service.markFailed("photo-1", new Error("boom"));

    expect(updates).toEqual([
      {
        where: { photoId: "photo-1" },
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
        where: { photoId: "photo-1" },
        data: { status: "FAILED", error: "boom" },
      },
    ]);
  });
});
