"use client";

import type { PublicPhoto } from "@photo/shared";
import { resolveParallaxLayerPlan } from "@photo/shared";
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
import { buildSrcSet, exifLine } from "@/lib/photo";
import { useParallaxActiveRenderer } from "@/lib/use-parallax-active-renderer";

interface GalleryItem {
  photo: PublicPhoto;
  src: string;
  srcSet: string | undefined;
  width: number;
  height: number;
  alt: string;
  capable: boolean;
}

/** 对应 max-w-6xl px-6 + columns-1/2/3 gap-3 的实际展示宽度。 */
const GALLERY_SIZES =
  "(min-width: 1152px) 360px, (min-width: 1024px) calc((100vw - 72px) / 3), (min-width: 640px) calc((100vw - 60px) / 2), calc(100vw - 48px)";

/**
 * 图库视差图：先以 image 层渲染，WebGPU 实际就绪后才切到期望的非 image 层。
 * 卡片没有内容层，锁屏叠层照片在卡片上仍按整图 image 层展示（避免只有抠图前景），
 * 打开查看器后再渲染底层 + 内容 + 前景完整叠层。
 */
function GalleryParallaxImage({
  item,
  depthSrc,
}: {
  item: GalleryItem;
  depthSrc: string;
}) {
  const { ref, activeRenderer, webgpuConfirmed } = useParallaxActiveRenderer({
    active: true,
    src: item.src,
    depthSrc,
  });
  const plan = resolveParallaxLayerPlan(item.photo.parallax, {
    activeRenderer,
    webgpuConfirmed,
  });
  const layer = plan.mode === "stack" ? "image" : plan.layer;
  return (
    <img-auto-parallax
      {...parallaxAttrs(item.photo.parallax, { activeRenderer, layer })}
      alt={item.alt}
      className="block h-auto w-full rounded-[8px] bg-neutral-900"
      decoding="async"
      height={item.height}
      loading="lazy"
      ref={ref}
      sizes={GALLERY_SIZES}
      src={item.src}
      src-depth={depthSrc}
      srcset={item.srcSet}
      width={item.width}
    >
      {/* 自定义元素尚未定义/加载失败时的静态兜底，定义后由 Shadow DOM 接管 */}
      {/* biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化 */}
      <img
        alt={item.alt}
        className="block h-auto w-full rounded-[8px]"
        decoding="async"
        height={item.height}
        loading="lazy"
        sizes={GALLERY_SIZES}
        src={item.src}
        srcSet={item.srcSet}
        width={item.width}
      />
    </img-auto-parallax>
  );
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
            srcSet: buildSrcSet(photo.renditions),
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
        width: item.width,
        height: item.height,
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
                <GalleryParallaxImage
                  depthSrc={item.photo.depthUrl}
                  item={item}
                />
              ) : (
                // biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化
                <img
                  alt={item.alt}
                  className="block h-auto w-full rounded-[8px] bg-neutral-900"
                  decoding="async"
                  height={item.height}
                  loading="lazy"
                  sizes={GALLERY_SIZES}
                  src={item.src}
                  srcSet={item.srcSet}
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
