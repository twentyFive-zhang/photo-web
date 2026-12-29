import type { PublicPhoto, PublicRendition } from "@photo/shared";

export function renditionUrl(
  photo: PublicPhoto,
  variant: "THUMB" | "DISPLAY",
): string | null {
  return photo.renditions.find((r) => r.variant === variant)?.url ?? null;
}

/**
 * 由实际存在的变体生成响应式 srcset：`${url} ${width}w`，
 * 按 width 去重（先出现者优先）并升序；没有有效变体返回 undefined。
 */
export function buildSrcSet(
  renditions: readonly Pick<PublicRendition, "url" | "width">[],
): string | undefined {
  const byWidth = new Map<number, string>();
  for (const rendition of renditions) {
    if (
      !Number.isFinite(rendition.width) ||
      rendition.width <= 0 ||
      !rendition.url ||
      byWidth.has(rendition.width)
    ) {
      continue;
    }
    byWidth.set(rendition.width, rendition.url);
  }
  if (byWidth.size === 0) return undefined;
  return [...byWidth.entries()]
    .sort(([left], [right]) => left - right)
    .map(([width, url]) => `${url} ${width}w`)
    .join(", ");
}

export function exifLine(photo: PublicPhoto): string | null {
  const exif = photo.exif as Record<string, unknown> | null;
  if (!exif) return null;
  const parts = [
    exif.camera,
    exif.lens,
    exif.focalLength,
    exif.aperture,
    exif.shutter,
    typeof exif.iso === "number" ? `ISO ${exif.iso}` : null,
  ].filter((part): part is string => typeof part === "string" && part !== "");
  return parts.join(" · ") || null;
}
