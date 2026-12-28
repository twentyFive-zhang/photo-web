import type { PhotoDepth, PhotoParallax } from "@photo/shared";
import type { PhotoDepth as DbPhotoDepth } from "@prisma/client";

/** DB PhotoDepth → shared 后台视图（日期转 ISO 字符串）。 */
export function toPhotoDepth(depth: DbPhotoDepth): PhotoDepth {
  return {
    id: depth.id,
    photoId: depth.photoId,
    status: depth.status,
    revision: depth.revision,
    key: depth.key,
    width: depth.width,
    height: depth.height,
    bytes: depth.bytes,
    model: depth.model,
    levels: depth.levels,
    resolution: depth.resolution,
    error: depth.error,
    createdAt: depth.createdAt.toISOString(),
    updatedAt: depth.updatedAt.toISOString(),
  };
}

/** DB 照片视差列 → shared 视差参数（null 表示组件默认）。 */
export function toPhotoParallax(photo: {
  parallaxStrength: number | null;
  parallaxFocusDepth: number | null;
}): PhotoParallax {
  return {
    strength: photo.parallaxStrength ?? null,
    focusDepth: photo.parallaxFocusDepth ?? null,
  };
}
