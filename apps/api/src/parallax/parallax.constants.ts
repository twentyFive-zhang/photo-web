/**
 * 深度图预计算常量（img-auto-parallax 方案 E M1，JIANGLIUER-528）。
 * 模型/输入/输出参数与 img-auto-parallax-build 默认值保持一致。
 */
export const PARALLAX_QUEUE = "parallax-depth";
export const DEPTH_JOB_NAME = "depth";

/** 与 img-auto-parallax-build 默认模型一致（depth-anything）。 */
export const DEPTH_MODEL = "depth-anything";
/** 模型输入长边（Depth Anything 训练尺寸）。 */
export const DEPTH_RESOLUTION = 518;
/** 输出深度图尺寸：'model' 保留模型原始输出尺寸（由浏览器沿边缘上采样）。 */
export const DEPTH_MAP_SIZE = "model" as const;
/** 输出灰度级数（2–256）。 */
export const DEPTH_LEVELS = 128;

/** 队列操作有界超时：Redis 离线时 ioredis 命令会无限挂起，入队/清理不能拖死 HTTP。 */
export const QUEUE_OP_TIMEOUT_MS = 3_000;

/** 单次批量重算深度图最多入队的照片数（定义在 shared，与 input schema 校验共用）。 */
export { MAX_DEPTH_BATCH } from "@photo/shared";

/** 队列孤儿自愈扫描间隔：周期性补回「DB QUEUED 但队列无 job」的深度任务。 */
export const ORPHAN_SWEEP_INTERVAL_MS = 60_000;

/** 可观测性：内存环形缓冲保留的最近深度任务执行尝试数（重启清零）。 */
export const RECENT_DEPTH_JOB_WINDOW = 100;

/** BullMQ jobId：每代 revision 唯一（新代不与 active 旧代撞 id；同代重入队幂等去重）。 */
export function depthJobId(photoId: string, revision: number): string {
  return `depth-${photoId}-r${revision}`;
}

/** 深度图产物存储 key（灰度 PNG，near=亮）。 */
export function depthKey(publicId: string): string {
  return `photos/${publicId}/depth.png`;
}

/** 推理输入：DISPLAY 变体（1600px WebP；img-auto-parallax-build 不接受 WebP，需转 PNG）。 */
export function displayRenditionKey(publicId: string): string {
  return `photos/${publicId}/display.webp`;
}
