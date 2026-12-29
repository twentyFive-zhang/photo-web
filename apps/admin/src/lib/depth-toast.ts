import type { BatchRebuildDepthResult } from "@photo/shared";
import { MAX_DEPTH_BATCH } from "@photo/shared";

/** 批量深度入队结果 → 统一 toast 文案/级别（覆盖部分失败与未入队剩余）。 */
export function buildBatchDepthToast(result: BatchRebuildDepthResult): {
  level: "success" | "error" | "info";
  message: string;
} {
  const remainingText =
    result.remaining > 0 ? `还有 ${result.remaining} 张未入队，可再次点击` : "";
  if (result.queued > 0) {
    const parts = [`已入队 ${result.queued} 张深度图`];
    if (result.failed > 0) {
      parts.push(`${result.failed} 张入队失败`);
    }
    if (remainingText) {
      parts.push(remainingText);
    }
    return { level: "success", message: parts.join("，") };
  }
  if (result.failed > 0) {
    const parts = [`${result.failed} 张入队失败`];
    if (remainingText) {
      parts.push(remainingText);
    }
    return { level: "error", message: parts.join("，") };
  }
  if (remainingText) {
    return { level: "info", message: remainingText };
  }
  return { level: "info", message: "没有需要处理的照片" };
}

/**
 * 截断批量目标到 API 单次上限（MAX_DEPTH_BATCH），返回要发送的 photoIds
 * 与本地未发送的溢出数量（并入 toast 的 remaining，便于再次点击）。
 */
export function sliceDepthBatch(ids: readonly string[]): {
  photoIds: string[];
  overflow: number;
} {
  const photoIds = ids.slice(0, MAX_DEPTH_BATCH);
  return { photoIds, overflow: ids.length - photoIds.length };
}

/** 把本地截断溢出数并入服务端返回的 remaining（无溢出原样返回）。 */
export function withDepthBatchOverflow(
  result: BatchRebuildDepthResult,
  overflow: number,
): BatchRebuildDepthResult {
  if (overflow <= 0) {
    return result;
  }
  return { ...result, remaining: result.remaining + overflow };
}
