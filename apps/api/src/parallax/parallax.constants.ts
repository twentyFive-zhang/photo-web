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

/** BullMQ jobId：同一照片同一时刻只保留一个深度任务（重复 enqueue 幂等去重）。 */
export function depthJobId(photoId: string): string {
  return `depth-${photoId}`;
}

/** 深度图产物存储 key（灰度 PNG，near=亮）。 */
export function depthKey(publicId: string): string {
  return `photos/${publicId}/depth.png`;
}

/** 推理输入：DISPLAY 变体（1600px WebP；img-auto-parallax-build 不接受 WebP，需转 PNG）。 */
export function displayRenditionKey(publicId: string): string {
  return `photos/${publicId}/display.webp`;
}
