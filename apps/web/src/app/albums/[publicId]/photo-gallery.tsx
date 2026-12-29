"use client";

import type { PublicPhoto } from "@photo/shared";
import { useEffect, useMemo, useState } from "react";
import {
  PhotoZoomViewer,
  type ZoomPhoto,
} from "@/components/photo-zoom-viewer";
import { Button } from "@/components/ui/button";
import {
  canParallax,
  ensureParallaxDefined,
  parallaxAttrs,
} from "@/lib/parallax";
import { useParallaxEffectPreference } from "@/lib/parallax-preference";
import { exifLine } from "@/lib/photo";

interface GalleryItem {
  photo: PublicPhoto;
  src: string;
  width: number;
  height: number;
  alt: string;
  capable: boolean;
}

export function PhotoGallery({
  albumPublicId,
  photos,
}: {
  albumPublicId: string;
  photos: PublicPhoto[];
}) {
  const [zoomIndex, setZoomIndex] = useState<number | null>(null);
  const { effectEnabled, ready, setEffectEnabled } =
    useParallaxEffectPreference();

  const items = useMemo<GalleryItem[]>(
    () =>
      photos.flatMap((photo) => {
        const rendition =
          photo.renditions.find((r) => r.variant === "DISPLAY") ??
          photo.renditions.find((r) => r.variant === "THUMB");
        if (!rendition) return [];
        return [
          {
            photo,
            src: rendition.url,
            width: rendition.width,
            height: rendition.height,
            alt: photo.title ?? "照片",
            capable: canParallax(photo.depthUrl, photo.parallax),
          },
        ];
      }),
    [photos],
  );
  const hasCapable = items.some((item) => item.capable);
  const zoomPhotos = useMemo<ZoomPhoto[]>(
    () =>
      items.map((item) => ({
        publicId: item.photo.publicId,
        src: item.src,
        depthSrc: item.photo.depthUrl,
        alt: item.alt,
        parallax: item.photo.parallax,
        title: item.photo.title,
        exif: exifLine(item.photo),
        caption: item.photo.caption,
      })),
    [items],
  );

  useEffect(() => {
    if (ready && effectEnabled && hasCapable) {
      void ensureParallaxDefined();
    }
  }, [ready, effectEnabled, hasCapable]);

  return (
    <>
      {hasCapable && (
        <div className="mb-3 flex h-8 justify-end">
          {ready && (
            <Button
              className="h-8 rounded-full border border-neutral-800 px-3 text-xs text-neutral-300 hover:border-neutral-500 hover:bg-neutral-800 dark:hover:bg-neutral-800 hover:text-neutral-100"
              onClick={() => setEffectEnabled(!effectEnabled)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {effectEnabled ? "关闭效果" : "开启效果"}
            </Button>
          )}
        </div>
      )}

      <ul className="columns-1 gap-3 sm:columns-2 lg:columns-3">
        {items.map((item, index) => (
          <li className="mb-3 break-inside-avoid" key={item.photo.publicId}>
            {/* 原生链接直达照片页（无 JS 也能用）；普通左键拦截为 Zoom 查看器 */}
            <a
              aria-haspopup="dialog"
              aria-label={`查看 ${item.alt}`}
              className="block w-full cursor-zoom-in"
              href={`/albums/${albumPublicId}/photos/${item.photo.publicId}`}
              onClick={(event) => {
                if (
                  event.defaultPrevented ||
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                event.currentTarget.focus();
                setZoomIndex(index);
              }}
            >
              {ready && effectEnabled && item.capable && item.photo.depthUrl ? (
                <img-auto-parallax
                  {...parallaxAttrs(item.photo.parallax)}
                  alt={item.alt}
                  className="block h-auto w-full rounded-[8px] bg-neutral-900"
                  height={item.height}
                  loading="lazy"
                  src={item.src}
                  src-depth={item.photo.depthUrl}
                  width={item.width}
                >
                  {/* 自定义元素尚未定义/加载失败时的静态兜底，定义后由 Shadow DOM 接管 */}
                  {/* biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化 */}
                  <img
                    alt={item.alt}
                    className="block h-auto w-full rounded-[8px]"
                    height={item.height}
                    loading="lazy"
                    src={item.src}
                    width={item.width}
                  />
                </img-auto-parallax>
              ) : (
                // biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化
                <img
                  alt={item.alt}
                  className="block h-auto w-full rounded-[8px] bg-neutral-900"
                  height={item.height}
                  loading="lazy"
                  src={item.src}
                  width={item.width}
                />
              )}
            </a>
          </li>
        ))}
      </ul>

      {zoomIndex !== null && zoomPhotos[zoomIndex] && (
        <PhotoZoomViewer
          effectEnabled={effectEnabled}
          initialIndex={zoomIndex}
          onClose={() => setZoomIndex(null)}
          onEffectEnabledChange={setEffectEnabled}
          photos={zoomPhotos}
          ready={ready}
        />
      )}
    </>
  );
}
