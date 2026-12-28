import { describe, expect, test } from "bun:test";
import type { Job } from "bullmq";
import sharp from "sharp";
import { ParallaxProcessor } from "./parallax.processor.js";
import { ParallaxService } from "./parallax.service.js";

/**
 * ParallaxProcessor 单测（JIANGLIUER-528）：
 * 推理依赖注入 stub，不真起 worker / 不加载 onnx 模型；
 * ParallaxService 用假 Prisma / Storage / Queue 实例化，覆盖真实 markReady/markFailed 回写。
 */

interface DepthUpdate {
  where: { photoId: string };
  data: Record<string, unknown>;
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
    photo?: { publicId: string } | null;
    display?: Buffer | Error;
    inferenceResult?:
      | { width: number; height: number; png: Uint8Array }
      | Error;
    putError?: Error;
  } = {},
) {
  const depthUpdates: DepthUpdate[] = [];
  const storageWrites: Array<{ key: string; data: Buffer }> = [];
  const inferenceCalls: Uint8Array[] = [];

  const prisma = {
    photo: {
      findUnique: async () =>
        options.photo === undefined ? { publicId: "pub-1" } : options.photo,
    },
    photoDepth: {
      update: async (args: DepthUpdate) => {
        depthUpdates.push(args);
        return { ...args.data };
      },
      upsert: async (args: { create: Record<string, unknown> }) => ({
        id: "depth-1",
        photoId: "photo-1",
        key: null,
        width: null,
        height: null,
        bytes: null,
        model: null,
        levels: 128,
        resolution: 518,
        error: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        ...args.create,
      }),
      findMany: async () => [],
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
    deleteIfExists: async () => undefined,
  };
  const queue = {
    getJob: async () => null,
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
  const run = () =>
    processor.process({ data: { photoId: "photo-1" } } as unknown as Job<{
      photoId: string;
    }>);
  return { run, depthUpdates, storageWrites, inferenceCalls };
}

describe("ParallaxProcessor 深度预计算", () => {
  test("成功路径：DISPLAY WebP 转 PNG → 推理 → 落 depth.png → READY", async () => {
    const displayWebp = await makeDisplayWebp();
    const depthPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const { run, depthUpdates, storageWrites, inferenceCalls } = makeHarness({
      display: displayWebp,
      inferenceResult: { width: 4, height: 3, png: depthPng },
    });

    await expect(run()).resolves.toBeUndefined();

    expect(depthUpdates[0]).toEqual({
      where: { photoId: "photo-1" },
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
      where: { photoId: "photo-1" },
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
  });

  test("推理失败：回写 FAILED + error 并抛错交给 BullMQ 重试", async () => {
    const displayWebp = await makeDisplayWebp();
    const { run, depthUpdates, storageWrites } = makeHarness({
      display: displayWebp,
      inferenceResult: new Error("模型加载失败"),
    });

    await expect(run()).rejects.toThrow("模型加载失败");

    expect(storageWrites).toEqual([]);
    expect(depthUpdates[depthUpdates.length - 1]).toEqual({
      where: { photoId: "photo-1" },
      data: { status: "FAILED", error: "模型加载失败" },
    });
  });

  test("DISPLAY 变体缺失：回写 FAILED 并抛错", async () => {
    const { run, depthUpdates, inferenceCalls } = makeHarness({
      display: new Error("ENOENT: display.webp"),
    });

    await expect(run()).rejects.toThrow("ENOENT: display.webp");

    expect(inferenceCalls).toEqual([]);
    expect(depthUpdates[depthUpdates.length - 1]).toEqual({
      where: { photoId: "photo-1" },
      data: { status: "FAILED", error: "ENOENT: display.webp" },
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
