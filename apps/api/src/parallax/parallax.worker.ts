import { parentPort } from "node:worker_threads";
import { generateDepthMap } from "img-auto-parallax-build";
import {
  DEPTH_LEVELS,
  DEPTH_MAP_SIZE,
  DEPTH_MODEL,
  DEPTH_RESOLUTION,
} from "./parallax.constants.js";
import type {
  DepthWorkerRequest,
  DepthWorkerResponse,
} from "./parallax.worker-protocol.js";

/**
 * 深度图推理 worker（worker_threads 独立线程）：
 * ONNX Runtime WASM CPU 推理是同步阻塞段，放主事件循环外避免卡住 API。
 * 主线程 / processor 不直接 import img-auto-parallax-build（避免 API 冷启动加载 onnx）。
 */
const port = parentPort;
if (!port) {
  throw new Error("parallax.worker 必须作为 worker_threads 线程运行");
}

port.on("message", async (message: DepthWorkerRequest) => {
  try {
    const result = await generateDepthMap(message.png, {
      model: DEPTH_MODEL,
      resolution: DEPTH_RESOLUTION,
      mapSize: DEPTH_MAP_SIZE,
      levels: DEPTH_LEVELS,
    });
    const response: DepthWorkerResponse = {
      id: message.id,
      ok: true,
      width: result.width,
      height: result.height,
      png: result.png,
    };
    port.postMessage(response);
  } catch (error) {
    const response: DepthWorkerResponse = {
      id: message.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
    port.postMessage(response);
  }
});
