import { describe, expect, test } from "bun:test";
import type { DepthStatus } from "@photo/shared";
import type { Job } from "bullmq";
import sharp from "sharp";
import { ParallaxProcessor } from "./parallax.processor.js";
import { ParallaxService } from "./parallax.service.js";

/**
 * ParallaxProcessor 单测（JIANGLIUER-528）：
 * 推理依赖注入 stub，不真起 worker / 不加载 onnx 模型；
 * ParallaxService 用假 Prisma / Storage / Queue 实例化，覆盖真实条件回写
 * （fakes 按 where 状态条件模拟条件写，覆盖 READY/FAILED 跳过与 PROCESSING 重试）。
 */

interface DepthUpdate {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
}

interface FakeDepthRow {
  status: DepthStatus;
  revision: number;
  error: string | null;
  key: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  model: string | null;
  [key: string]: unknown;
}

/** 模拟 Prisma where 条件（photoId/revision 相等 + status 相等或 `{ in }`）。 */
function matchesDepthWhere(
  row: FakeDepthRow,
  where: Record<string, unknown>,
): boolean {
  if (where.photoId !== undefined && where.photoId !== "photo-1") {
    return false;
  }
  if (typeof where.revision === "number" && row.revision !== where.revision) {
    return false;
  }
  const statusCondition = where.status;
  if (typeof statusCondition === "string") {
    return row.status === statusCondition;
  }
  if (
    typeof statusCondition === "object" &&
    statusCondition !== null &&
    "in" in statusCondition
  ) {
    const allowed = (statusCondition as { in?: unknown[] }).in;
    return Array.isArray(allowed) && allowed.includes(row.status);
  }
  return true;
}

async function makeDisplayWebp(): Promise<Buffer> {
  return sharp({
    create: {
      width: 8,
      height: 6,
      channels: 3,
      background: { r: 20, g: 40, b: 60 },
    },
  })
    .webp()
    .toBuffer();
}

function makeHarness(
  options: {
    photo?: { publicId: string; depth: { revision: number } | null } | null;
    display?: Buffer | Error;
    inferenceResult?:
      | { width: number; height: number; png: Uint8Array }
      | Error;
    putError?: Error;
    updateManyCount?: (args: DepthUpdate) => number;
    photoDepthRecord?: { revision: number } | null;
    depthRow?: Partial<FakeDepthRow>;
  } = {},
) {
  const depthUpdates: DepthUpdate[] = [];
  const storageWrites: Array<{ key: string; data: Buffer }> = [];
  const storageDeletes: string[] = [];
  const inferenceCalls: Uint8Array[] = [];
  const logs: string[] = [];
  const warns: string[] = [];
  const depthRow: FakeDepthRow = {
    status: "QUEUED",
    revision: 0,
    error: null,
    key: null,
    bytes: null,
    width: null,
    height: null,
    model: null,
    ...options.depthRow,
  };

  const prisma = {
    photo: {
      findUnique: async () =>
        options.photo === undefined
          ? { publicId: "pub-1", depth: { revision: 0 } }
          : options.photo,
    },
    photoDepth: {
      updateMany: async (args: DepthUpdate) => {
        depthUpdates.push(args);
        if (options.updateManyCount) {
          return { count: options.updateManyCount(args) };
        }
        if (!matchesDepthWhere(depthRow, args.where)) {
          return { count: 0 };
        }
        Object.assign(depthRow, args.data);
        return { count: 1 };
      },
      findUnique: async () =>
        options.photoDepthRecord === undefined
          ? { revision: depthRow.revision }
          : options.photoDepthRecord,
      groupBy: async () => [],
    },
  };
  const storage = {
    get: async () => {
      if (options.display instanceof Error) {
        throw options.display;
      }
      return options.display ?? Buffer.from("display");
    },
    put: async (key: string, data: Buffer) => {
      if (options.putError) {
        throw options.putError;
      }
      storageWrites.push({ key, data });
    },
    deleteIfExists: async (key: string) => {
      storageDeletes.push(key);
    },
  };
  const queue = {
    getJob: async () => null,
    getJobCounts: async () => ({}),
    add: async () => ({}),
  };
  const parallax = new ParallaxService(
    prisma as never,
    storage as never,
    queue as never,
  );
  const inference = {
    run: async (png: Uint8Array) => {
      inferenceCalls.push(png);
      if (options.inferenceResult instanceof Error) {
        throw options.inferenceResult;
      }
      return (
        options.inferenceResult ?? {
          width: 4,
          height: 3,
          png: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        }
      );
    },
  };
  const processor = new ParallaxProcessor(
    prisma as never,
    storage as never,
    parallax,
    inference as never,
  );
  const processorLogger = (
    processor as unknown as {
      logger: {
        log: (message: string) => void;
        warn: (message: string) => void;
      };
    }
  ).logger;
  processorLogger.log = (message: string) => {
    logs.push(message);
  };
  processorLogger.warn = (message: string) => {
    warns.push(message);
  };
  const run = (
    jobOptions: {
      revision?: number;
      attemptsMade?: number;
      attempts?: number;
    } = {},
  ) =>
    processor.process({
      data: { photoId: "photo-1", revision: jobOptions.revision ?? 0 },
      attemptsMade: jobOptions.attemptsMade ?? 2,
      opts: { attempts: jobOptions.attempts ?? 3 },
    } as unknown as Job<{ photoId: string; revision: number }>);
  return {
    run,
    parallax,
    depthRow,
    logs,
    warns,
    depthUpdates,
    storageWrites,
    storageDeletes,
    inferenceCalls,
  };
}

describe("ParallaxProcessor 深度预计算", () => {
  test("成功路径：DISPLAY WebP 转 PNG → 推理 → 落 depth.png → READY（带 revision 条件）", async () => {
    const displayWebp = await makeDisplayWebp();
    const depthPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const {
      run,
      depthUpdates,
      storageWrites,
      inferenceCalls,
      parallax,
      depthRow,
      logs,
    } = makeHarness({
      display: displayWebp,
      inferenceResult: { width: 4, height: 3, png: depthPng },
    });

    await expect(run()).resolves.toBeUndefined();

    expect(depthUpdates[0]).toEqual({
      where: {
        photoId: "photo-1",
        revision: 0,
        status: { in: ["QUEUED", "PROCESSING"] },
      },
      data: { status: "PROCESSING", error: null },
    });
    // 交给推理的是转码后的 PNG（8 字节 PNG 签名），不是 WebP
    expect(inferenceCalls).toHaveLength(1);
    expect(Array.from(inferenceCalls[0].subarray(0, 8))).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10,
    ]);
    expect(storageWrites).toEqual([
      { key: "photos/pub-1/depth.png", data: Buffer.from(depthPng) },
    ]);
    expect(depthUpdates[depthUpdates.length - 1]).toEqual({
      where: {
        photoId: "photo-1",
        revision: 0,
        status: { in: ["QUEUED", "PROCESSING"] },
      },
      data: {
        status: "READY",
        key: "photos/pub-1/depth.png",
        width: 4,
        height: 3,
        bytes: depthPng.byteLength,
        model: "depth-anything",
        levels: 128,
        resolution: 518,
        error: null,
      },
    });
    expect(depthRow.status).toBe("READY");
    const stats = await parallax.getStats();
    expect(stats.recent.total).toBe(1);
    expect(stats.recent.succeeded).toBe(1);
    expect(stats.recent.failed).toBe(0);
    expect(stats.recent.successRate).toBe(1);
    expect(stats.recent.avgDurationMs).not.toBeNull();
    expect(stats.recent.p95DurationMs).toBe(stats.recent.avgDurationMs ?? -1);
    expect(stats.recent.lastFailure).toBeNull();
    expect(logs).toContain(
      `深度预计算完成（photo-1 r0）：耗时 ${stats.recent.avgDurationMs}ms，深度图 ${depthPng.byteLength}B`,
    );
  });

  test("过代任务（DB revision 已前进）：stale-skip，不推理不回写", async () => {
    const { run, depthUpdates, inferenceCalls } = makeHarness({
      photo: { publicId: "pub-1", depth: { revision: 2 } },
    });

    await expect(run({ revision: 0 })).resolves.toBeUndefined();

    expect(depthUpdates).toEqual([]);
    expect(inferenceCalls).toEqual([]);
  });

  test("PROCESSING 条件抢占失败（count=0，新代/删除竞态）：跳过不推理", async () => {
    const { run, depthUpdates, inferenceCalls } = makeHarness({
      updateManyCount: () => 0,
    });

    await expect(run()).resolves.toBeUndefined();

    expect(depthUpdates).toEqual([
      {
        where: {
          photoId: "photo-1",
          revision: 0,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { status: "PROCESSING", error: null },
      },
    ]);
    expect(inferenceCalls).toEqual([]);
  });

  test("同 revision 遇到 READY 行：跳过不覆盖、不推理不记录", async () => {
    const {
      run,
      depthUpdates,
      inferenceCalls,
      storageWrites,
      depthRow,
      logs,
      parallax,
    } = makeHarness({
      depthRow: {
        status: "READY",
        revision: 0,
        key: "photos/pub-1/depth.png",
        bytes: 4321,
        error: null,
      },
    });

    await expect(run({ revision: 0 })).resolves.toBeUndefined();

    expect(depthUpdates).toEqual([
      {
        where: {
          photoId: "photo-1",
          revision: 0,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { status: "PROCESSING", error: null },
      },
    ]);
    expect(inferenceCalls).toEqual([]);
    expect(storageWrites).toEqual([]);
    expect(depthRow).toMatchObject({
      status: "READY",
      key: "photos/pub-1/depth.png",
      bytes: 4321,
      error: null,
    });
    expect(logs.some((line) => line.includes("跳过（photo-1 r0）"))).toBe(true);
    const stats = await parallax.getStats();
    expect(stats.recent.total).toBe(0);
  });

  test("同 revision 遇到 FAILED 行：跳过不覆盖、不推理不记录", async () => {
    const { run, depthUpdates, inferenceCalls, depthRow, parallax } =
      makeHarness({
        depthRow: {
          status: "FAILED",
          revision: 0,
          error: "final failure",
        },
      });

    await expect(run({ revision: 0 })).resolves.toBeUndefined();

    expect(depthUpdates).toEqual([
      {
        where: {
          photoId: "photo-1",
          revision: 0,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { status: "PROCESSING", error: null },
      },
    ]);
    expect(inferenceCalls).toEqual([]);
    expect(depthRow).toMatchObject({
      status: "FAILED",
      error: "final failure",
    });
    const stats = await parallax.getStats();
    expect(stats.recent.total).toBe(0);
  });

  test("重试 attempt（PROCESSING 带 error）仍可抢占并成功", async () => {
    const displayWebp = await makeDisplayWebp();
    const depthPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 2]);
    const { run, depthUpdates, depthRow, storageWrites, parallax } =
      makeHarness({
        display: displayWebp,
        inferenceResult: { width: 4, height: 3, png: depthPng },
        depthRow: {
          status: "PROCESSING",
          revision: 0,
          error: "previous attempt failed",
        },
      });

    await expect(
      run({ attemptsMade: 1, attempts: 3 }),
    ).resolves.toBeUndefined();

    expect(depthUpdates[0]).toEqual({
      where: {
        photoId: "photo-1",
        revision: 0,
        status: { in: ["QUEUED", "PROCESSING"] },
      },
      data: { status: "PROCESSING", error: null },
    });
    expect(storageWrites).toHaveLength(1);
    expect(depthRow).toMatchObject({
      status: "READY",
      error: null,
      bytes: depthPng.byteLength,
      key: "photos/pub-1/depth.png",
    });
    const stats = await parallax.getStats();
    expect(stats.recent.total).toBe(1);
    expect(stats.recent.succeeded).toBe(1);
  });

  test("markReady 未命中落库（状态已变更）：不记录成功、不打完成日志", async () => {
    const displayWebp = await makeDisplayWebp();
    const depthPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 3]);
    const { run, depthUpdates, storageWrites, parallax, logs, warns } =
      makeHarness({
        display: displayWebp,
        inferenceResult: { width: 4, height: 3, png: depthPng },
        // 抢占 PROCESSING 成功，但 READY 条件回写未命中（状态已变更/被删除）
        updateManyCount: (args) => (args.data.status === "PROCESSING" ? 1 : 0),
      });

    await expect(run()).resolves.toBeUndefined();

    expect(depthUpdates).toHaveLength(2);
    expect(depthUpdates[1]?.data.status).toBe("READY");
    expect(storageWrites).toHaveLength(1);
    expect(logs.some((line) => line.includes("深度预计算完成"))).toBe(false);
    expect(
      warns.some((line) =>
        line.includes("深度预计算跳过落库（photo-1 r0）：状态已变更"),
      ),
    ).toBe(true);
    const stats = await parallax.getStats();
    expect(stats.recent.total).toBe(0);
    expect(stats.recent.succeeded).toBe(0);
  });

  test("最终 attempt 推理失败：回写 FAILED + error（清旧元数据）并抛错", async () => {
    const displayWebp = await makeDisplayWebp();
    const { run, depthUpdates, storageWrites, parallax, warns } = makeHarness({
      display: displayWebp,
      inferenceResult: new Error("模型加载失败"),
    });

    await expect(run({ attemptsMade: 2, attempts: 3 })).rejects.toThrow(
      "模型加载失败",
    );

    expect(storageWrites).toEqual([]);
    expect(depthUpdates[depthUpdates.length - 1]).toEqual({
      where: {
        photoId: "photo-1",
        revision: 0,
        status: { in: ["QUEUED", "PROCESSING"] },
      },
      data: {
        status: "FAILED",
        error: "模型加载失败",
        key: null,
        width: null,
        height: null,
        bytes: null,
        model: null,
      },
    });
    expect(
      warns.some((line) =>
        /^深度预计算失败（photo-1 r0）：耗时 \d+ms，模型加载失败$/.test(line),
      ),
    ).toBe(true);
    const stats = await parallax.getStats();
    expect(stats.recent.total).toBe(1);
    expect(stats.recent.succeeded).toBe(0);
    expect(stats.recent.failed).toBe(1);
    expect(stats.recent.successRate).toBe(0);
    expect(stats.recent.avgDurationMs).toBeNull();
    expect(stats.recent.p95DurationMs).toBeNull();
    expect(stats.recent.lastFailure).toMatchObject({
      photoId: "photo-1",
      error: "模型加载失败",
    });
    expect(typeof stats.recent.lastFailure?.at).toBe("string");
  });

  test("中间 attempt 失败：只写 error 保持 PROCESSING，不写 FAILED", async () => {
    const displayWebp = await makeDisplayWebp();
    const { run, depthUpdates, parallax, warns, depthRow } = makeHarness({
      display: displayWebp,
      inferenceResult: new Error("模型加载失败"),
    });

    await expect(run({ attemptsMade: 0, attempts: 3 })).rejects.toThrow(
      "模型加载失败",
    );

    expect(depthUpdates).toEqual([
      {
        where: {
          photoId: "photo-1",
          revision: 0,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { status: "PROCESSING", error: null },
      },
      {
        where: {
          photoId: "photo-1",
          revision: 0,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: { error: "模型加载失败" },
      },
    ]);
    expect(depthUpdates.some((update) => update.data.status === "FAILED")).toBe(
      false,
    );
    expect(depthRow).toMatchObject({
      status: "PROCESSING",
      error: "模型加载失败",
    });
    expect(
      warns.some((line) =>
        /^深度预计算失败（photo-1 r0）：耗时 \d+ms，模型加载失败$/.test(line),
      ),
    ).toBe(true);
    const stats = await parallax.getStats();
    expect(stats.recent.total).toBe(1);
    expect(stats.recent.failed).toBe(1);
    expect(stats.recent.lastFailure?.error).toBe("模型加载失败");
  });

  test("DISPLAY 变体缺失（最终 attempt）：回写 FAILED 并抛错", async () => {
    const { run, depthUpdates, inferenceCalls } = makeHarness({
      display: new Error("ENOENT: display.webp"),
    });

    await expect(run()).rejects.toThrow("ENOENT: display.webp");

    expect(inferenceCalls).toEqual([]);
    expect(depthUpdates[depthUpdates.length - 1]).toEqual({
      where: {
        photoId: "photo-1",
        revision: 0,
        status: { in: ["QUEUED", "PROCESSING"] },
      },
      data: {
        status: "FAILED",
        error: "ENOENT: display.webp",
        key: null,
        width: null,
        height: null,
        bytes: null,
        model: null,
      },
    });
  });

  test("照片已被删除：跳过不抛错、不回写状态", async () => {
    const { run, depthUpdates, inferenceCalls } = makeHarness({
      photo: null,
    });

    await expect(run()).resolves.toBeUndefined();

    expect(depthUpdates).toEqual([]);
    expect(inferenceCalls).toEqual([]);
  });
});
