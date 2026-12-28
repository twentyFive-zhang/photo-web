import { Worker } from "node:worker_threads";
import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import type {
  DepthInferenceResult,
  DepthWorkerRequest,
  DepthWorkerResponse,
} from "./parallax.worker-protocol.js";

interface PendingRequest {
  resolve: (result: DepthInferenceResult) => void;
  reject: (error: Error) => void;
}

/**
 * 深度推理 worker 客户端：
 * worker 懒启动并常驻（onnx 模型 session 复用）；线程异常退出时清空 pending，
 * 下次调用自动重建。测试中由 stub 替代，不真起 worker / 不加载模型。
 */
@Injectable()
export class ParallaxInferenceService implements OnModuleDestroy {
  private readonly logger = new Logger(ParallaxInferenceService.name);
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private shuttingDown = false;

  /** 提交一张 PNG 到推理线程，返回深度图（宽高 + 灰度 PNG）。 */
  run(png: Uint8Array): Promise<DepthInferenceResult> {
    const worker = this.ensureWorker();
    const id = this.nextRequestId++;
    return new Promise<DepthInferenceResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const request: DepthWorkerRequest = { id, png };
      try {
        worker.postMessage(request);
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
    this.failPending(new Error("深度推理 worker 正在关闭"));
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      void worker.terminate().catch(() => undefined);
    }
  }

  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }
    const worker = this.createWorker();
    worker.on("message", (message: DepthWorkerResponse) => {
      this.handleMessage(message);
    });
    worker.on("error", (error: Error) => {
      this.handleWorkerBroken(worker, error);
    });
    worker.on("exit", (code: number) => {
      if (this.shuttingDown || this.worker !== worker) {
        return;
      }
      this.handleWorkerBroken(
        worker,
        new Error(`深度推理 worker 退出（code=${code}）`),
      );
    });
    this.worker = worker;
    return worker;
  }

  /** 创建真实推理 worker（测试可覆写注入 stub，不真起 worker_threads）。 */
  protected createWorker(): Worker {
    // 编译产物 dist/parallax/*.js 同目录；src 侧测试不会走到这里（stub 注入）
    return new Worker(new URL("./parallax.worker.js", import.meta.url));
  }

  private handleMessage(message: DepthWorkerResponse): void {
    const request = this.pending.get(message.id);
    if (!request) {
      return;
    }
    this.pending.delete(message.id);
    if (message.ok) {
      request.resolve({
        width: message.width,
        height: message.height,
        png: message.png,
      });
    } else {
      request.reject(new Error(message.error));
    }
  }

  private handleWorkerBroken(worker: Worker, error: Error): void {
    const isCurrent = this.worker === worker;
    if (isCurrent) {
      this.worker = null;
      if (!this.shuttingDown) {
        this.logger.error(
          `深度推理 worker 异常，下次调用将重建：${error.message}`,
        );
      }
    }
    if (!this.shuttingDown) {
      this.failPending(error);
    }
  }

  private failPending(error: Error): void {
    for (const request of this.pending.values()) {
      request.reject(error);
    }
    this.pending.clear();
  }
}
