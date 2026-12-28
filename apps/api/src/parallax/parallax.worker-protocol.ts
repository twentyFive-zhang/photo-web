/** worker_threads 消息协议：主线程 ↔ 深度推理 worker。 */

export interface DepthWorkerRequest {
  id: number;
  /** 待推理图片的 PNG 字节（img-auto-parallax-build 不接受 WebP）。 */
  png: Uint8Array;
}

export interface DepthInferenceResult {
  width: number;
  height: number;
  /** 灰度 PNG（near=亮）。 */
  png: Uint8Array;
}

export type DepthWorkerResponse =
  | ({ id: number; ok: true } & DepthInferenceResult)
  | { id: number; ok: false; error: string };
