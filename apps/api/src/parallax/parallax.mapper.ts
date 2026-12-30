import {
  type PhotoParallax,
  parseStoredParallax,
  type PhotoDepth as SharedPhotoDepth,
} from "@photo/shared";
import type { PhotoDepth as DbPhotoDepth } from "@prisma/client";

/** DB PhotoDepth → shared 后台视图（日期转 ISO 字符串）。 */
export function toPhotoDepth(depth: DbPhotoDepth): SharedPhotoDepth {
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

/** DB 照片 JSONB 视差参数 → shared 15 键视图（缺省 / 非法为 null）。 */
export function toPhotoParallax(photo: { parallax: unknown }): PhotoParallax {
  const stored = parseStoredParallax(photo.parallax);
  return {
    strength: stored.strength ?? null,
    focusDepth: stored.focusDepth ?? null,
    smoothing: stored.smoothing ?? null,
    trigger: stored.trigger ?? null,
    triggerTarget: stored.triggerTarget ?? null,
    idle: stored.idle ?? null,
    multiplierX: stored.multiplierX ?? null,
    multiplierY: stored.multiplierY ?? null,
    zoom: stored.zoom ?? null,
    focusBlur: stored.focusBlur ?? null,
    focusBlurOn: stored.focusBlurOn ?? null,
    disabled: stored.disabled ?? null,
    cutoff: stored.cutoff ?? null,
    layer: stored.layer ?? null,
    layered: stored.layered ?? null,
  };
}
