import type { DepthStatus } from "@photo/shared";
import {
  ACTIVE_POLL_INTERVAL_MS,
  POLL_FAILURE_THRESHOLD,
  PROBE_INTERVAL_MS,
} from "../features/albums/import-poll";

/** 专辑深度图进度汇总（depth=null 计为未生成）。 */
export interface DepthSummary {
  total: number;
  ready: number;
  queued: number;
  processing: number;
  failed: number;
  missing: number;
}

/** 进度判定所需的最小输入（AlbumPhotoRow 结构兼容）。 */
export interface DepthPhotoLike {
  readonly depth: { readonly status: DepthStatus } | null;
}

/** 汇总专辑内各深度状态数量。 */
export function summarizeDepths(
  photos: readonly DepthPhotoLike[],
): DepthSummary {
  const summary: DepthSummary = {
    total: photos.length,
    ready: 0,
    queued: 0,
    processing: 0,
    failed: 0,
    missing: 0,
  };
  for (const { depth } of photos) {
    switch (depth?.status) {
      case "READY":
        summary.ready += 1;
        break;
      case "QUEUED":
        summary.queued += 1;
        break;
      case "PROCESSING":
        summary.processing += 1;
        break;
      case "FAILED":
        summary.failed += 1;
        break;
      default:
        summary.missing += 1;
    }
  }
  return summary;
}

/** 是否存在在途深度任务（排队中或计算中）→ 需要轮询。 */
export function hasActiveDepth(photos: readonly DepthPhotoLike[]): boolean {
  return photos.some(
    ({ depth }) => depth?.status === "QUEUED" || depth?.status === "PROCESSING",
  );
}

/**
 * 深度进度下次轮询间隔（沿用导入横幅节奏）：
 * - 无在途任务 → false，停止轮询（全部就绪/失败/未生成都不再刷新）；
 * - 有在途任务且连续失败 < 阈值 → 2s；
 * - 连续失败 ≥ 阈值 → 退避 60s 探测，成功一次即恢复 2s。
 */
export function nextDepthPollInterval(
  photos: readonly DepthPhotoLike[] | undefined,
  failureCount: number,
): number | false {
  if (!photos || !hasActiveDepth(photos)) {
    return false;
  }
  return failureCount >= POLL_FAILURE_THRESHOLD
    ? PROBE_INTERVAL_MS
    : ACTIVE_POLL_INTERVAL_MS;
}

/** 决策所需的查询状态快照（字段与 react-query QueryState 同名，可直接传 query.state）。 */
export interface DepthPollSnapshot {
  /** 最近一次成功的数据（失败时 react-query 保留旧 data）。 */
  data: readonly DepthPhotoLike[] | undefined;
  /** 最近一次失败完成的时间戳（0 表示从未失败）。 */
  errorUpdatedAt: number;
  /** 最近一次成功完成的时间戳。 */
  dataUpdatedAt: number;
}

/**
 * 由查询状态推算连续失败次数再决策轮询间隔（镜像 createImportPollTimer）：
 * 按 dataUpdatedAt / errorUpdatedAt 是否推进计数（query-core 的 fetchFailureCount
 * 每次 fetch 开始都会清零，不能跨轮询累计）；一次回调两者都推进时以成功为准归零。
 */
export function createDepthPollTimer(): (
  snapshot: DepthPollSnapshot,
) => number | false {
  let consecutiveFailures = 0;
  let seenErrorAt = 0;
  let seenDataAt = 0;
  return ({ data, errorUpdatedAt, dataUpdatedAt }) => {
    if (errorUpdatedAt > seenErrorAt) {
      seenErrorAt = errorUpdatedAt;
      consecutiveFailures += 1;
    }
    if (dataUpdatedAt > seenDataAt) {
      seenDataAt = dataUpdatedAt;
      consecutiveFailures = 0;
    }
    return nextDepthPollInterval(data, consecutiveFailures);
  };
}
