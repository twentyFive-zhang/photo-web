import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";
import type {
  DepthWorkerRequest,
  DepthWorkerResponse,
} from "./parallax.worker-protocol.js";
import { ParallaxInferenceService } from "./parallax-inference.service.js";

/**
 * ParallaxInferenceService 单测（JIANGLIUER-528）：
 * 覆写 createWorker 注入假 Worker（EventEmitter），不真起线程 / 不加载 onnx。
 * 覆盖消息 id 匹配、失败响应、worker error/exit 清 pending 并重建、关闭清理。
 */

class FakeWorker extends EventEmitter {
  readonly posted: DepthWorkerRequest[] = [];
  terminated = false;

  postMessage(message: DepthWorkerRequest): void {
    this.posted.push(message);
  }

  async terminate(): Promise<number> {
    this.terminated = true;
    return 0;
  }
}

class TestInferenceService extends ParallaxInferenceService {
  readonly workers: FakeWorker[] = [];

  protected override createWorker(): Worker {
    const worker = new FakeWorker();
    this.workers.push(worker);
    return worker as unknown as Worker;
  }
}

describe("ParallaxInferenceService worker 通信", () => {
  test("响应按消息 id 匹配到对应请求；未知 id 忽略", async () => {
    const service = new TestInferenceService();
    const first = service.run(new Uint8Array([1]));
    const second = service.run(new Uint8Array([2]));

    expect(service.workers).toHaveLength(1);
    const worker = service.workers[0];
    expect(worker.posted).toHaveLength(2);
    expect(worker.posted[0].id).not.toBe(worker.posted[1].id);

    const secondId = worker.posted[1].id;
    const firstId = worker.posted[0].id;
    const secondResult = Promise.resolve(second);
    const firstResult = Promise.resolve(first);

    worker.emit("message", {
      id: 999_999,
      ok: true,
      width: 1,
      height: 1,
      png: new Uint8Array(),
    } satisfies DepthWorkerResponse);
    worker.emit("message", {
      id: secondId,
      ok: true,
      width: 2,
      height: 3,
      png: new Uint8Array([7]),
    } satisfies DepthWorkerResponse);

    await expect(secondResult).resolves.toEqual({
      width: 2,
      height: 3,
      png: new Uint8Array([7]),
    });

    worker.emit("message", {
      id: firstId,
      ok: true,
      width: 4,
      height: 5,
      png: new Uint8Array([8]),
    } satisfies DepthWorkerResponse);

    await expect(firstResult).resolves.toEqual({
      width: 4,
      height: 5,
      png: new Uint8Array([8]),
    });
  });

  test("worker 返回 ok=false：对应请求以错误 reject", async () => {
    const service = new TestInferenceService();
    const pending = service.run(new Uint8Array([1]));
    const assertion = expect(pending).rejects.toThrow("推理失败");
    const worker = service.workers[0];

    worker.emit("message", {
      id: worker.posted[0].id,
      ok: false,
      error: "推理失败",
    } satisfies DepthWorkerResponse);

    await assertion;
  });

  test("worker error：清空 pending 并拒绝全部请求，下次调用重建 worker", async () => {
    const service = new TestInferenceService();
    const first = service.run(new Uint8Array([1]));
    const second = service.run(new Uint8Array([2]));
    const results = Promise.allSettled([first, second]);

    const crashed = service.workers[0];
    crashed.emit("error", new Error("worker 崩溃"));

    const settled = await results;
    expect(settled).toEqual([
      { status: "rejected", reason: new Error("worker 崩溃") },
      { status: "rejected", reason: new Error("worker 崩溃") },
    ]);
    expect(service.workers).toHaveLength(1);

    const retried = service.run(new Uint8Array([3]));
    expect(service.workers).toHaveLength(2);
    const revived = service.workers[1];
    remitSuccess(revived, 0, 9, 8);
    await expect(retried).resolves.toMatchObject({ width: 9, height: 8 });
  });

  test("worker exit（非正常退出）：清空 pending 并拒绝，下次重建", async () => {
    const service = new TestInferenceService();
    const pending = service.run(new Uint8Array([1]));
    const assertion = expect(pending).rejects.toThrow("退出（code=1）");

    service.workers[0].emit("exit", 1);

    await assertion;

    const next = service.run(new Uint8Array([2]));
    expect(service.workers).toHaveLength(2);
    remitSuccess(service.workers[1], 0, 3, 4);
    await expect(next).resolves.toMatchObject({ width: 3, height: 4 });
  });

  test("onModuleDestroy：拒绝 pending 并 terminate worker，之后不再重建", async () => {
    const service = new TestInferenceService();
    const pending = service.run(new Uint8Array([1]));
    const assertion = expect(pending).rejects.toThrow("正在关闭");
    const worker = service.workers[0];

    service.onModuleDestroy();

    await assertion;
    expect(worker.terminated).toBe(true);
  });
});

function remitSuccess(
  worker: FakeWorker,
  requestIndex: number,
  width: number,
  height: number,
): void {
  const request = worker.posted[requestIndex];
  worker.emit("message", {
    id: request.id,
    ok: true,
    width,
    height,
    png: new Uint8Array([1]),
  } satisfies DepthWorkerResponse);
}
