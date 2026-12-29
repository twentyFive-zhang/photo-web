"use client";

import type { PublicPhoto } from "@photo/shared";
import { ChevronLeft, ChevronRight, Sparkles, X, ZoomIn } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ParallaxViewer } from "@/components/parallax-viewer";
import { exifLine, renditionUrl } from "@/lib/photo";

export function PhotoGallery({
  albumPublicId,
  photos,
}: {
  albumPublicId: string;
  photos: PublicPhoto[];
}) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [parallaxIndex, setParallaxIndex] = useState<number | null>(null);

  const close = useCallback(() => setSelectedIndex(null), []);
  const prev = useCallback(
    () =>
      setSelectedIndex((index) =>
        index === null ? null : (index - 1 + photos.length) % photos.length,
      ),
    [photos.length],
  );
  const next = useCallback(
    () =>
      setSelectedIndex((index) =>
        index === null ? null : (index + 1) % photos.length,
      ),
    [photos.length],
  );

  useEffect(() => {
    if (selectedIndex === null) return;
    function handleKeydown(event: KeyboardEvent) {
      if (event.key === "Escape") close();
      if (event.key === "ArrowLeft") prev();
      if (event.key === "ArrowRight") next();
    }
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  }, [close, next, prev, selectedIndex]);

  const selected = selectedIndex === null ? null : photos[selectedIndex];
  const parallaxPhoto = parallaxIndex === null ? null : photos[parallaxIndex];
  const parallaxDepthSrc = parallaxPhoto?.depthUrl ?? null;
  const parallaxSrc = parallaxPhoto
    ? renditionUrl(parallaxPhoto, "DISPLAY")
    : null;

  return (
    <>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {photos.map((photo, index) => {
          const thumb = renditionUrl(photo, "THUMB");
          const display = renditionUrl(photo, "DISPLAY");
          return (
            <li
              className="group relative overflow-hidden rounded-xl bg-neutral-900"
              key={photo.publicId}
            >
              {/* 原生链接直达照片页（无 JS 也能用）；JS 正常时拦截为灯箱 */}
              <a
                className="block w-full"
                href={`/albums/${albumPublicId}/photos/${photo.publicId}`}
                onClick={(event) => {
                  event.preventDefault();
                  setParallaxIndex(null);
                  setSelectedIndex(index);
                }}
              >
                {thumb && (
                  // biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化
                  <img
                    alt={photo.title ?? "照片"}
                    className="aspect-square w-full object-cover transition-opacity hover:opacity-80"
                    loading="lazy"
                    src={thumb}
                  />
                )}
              </a>

              {/* 双入口：大图预览/视差渲染，移动端无 hover 也常显 */}
              <div className="absolute top-2 right-2 flex items-center gap-1.5">
                <button
                  aria-label="大图预览"
                  className="rounded-full border border-neutral-700 bg-black/60 p-2 text-neutral-100 backdrop-blur transition-colors hover:border-neutral-400 hover:bg-black/80"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setParallaxIndex(null);
                    setSelectedIndex(index);
                  }}
                  title="大图预览"
                  type="button"
                >
                  <ZoomIn size={15} />
                </button>
                {photo.depthUrl &&
                  display &&
                  photo.parallax.disabled !== true && (
                    <button
                      aria-label="视差渲染"
                      className="rounded-full border border-neutral-700 bg-black/60 p-2 text-neutral-100 backdrop-blur transition-colors hover:border-neutral-400 hover:bg-black/80"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setSelectedIndex(null);
                        setParallaxIndex(index);
                      }}
                      title="视差渲染"
                      type="button"
                    >
                      <Sparkles size={15} />
                    </button>
                  )}
              </div>
            </li>
          );
        })}
      </ul>

      {selected && (
        // biome-ignore lint/a11y/noStaticElementInteractions: 灯箱背景点击关闭是标准交互，关闭/翻页均有键盘替代
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/95"
          onClick={close}
          role="presentation"
        >
          <header className="flex items-center justify-between px-6 py-4 text-neutral-300">
            <span className="text-sm">
              {(selectedIndex ?? 0) + 1} / {photos.length}
            </span>
            <button
              aria-label="关闭"
              className="rounded-full border border-neutral-700 p-2 hover:border-neutral-400"
              onClick={close}
              type="button"
            >
              <X size={15} />
            </button>
          </header>

          <div className="relative flex flex-1 items-center justify-center px-4 pb-6">
            <button
              aria-label="上一张"
              className="absolute left-4 top-1/2 -translate-y-1/2 rounded-full border border-neutral-700 p-2 text-neutral-300 hover:border-neutral-400"
              onClick={(event) => {
                event.stopPropagation();
                prev();
              }}
              type="button"
            >
              <ChevronLeft size={16} />
            </button>
            {(() => {
              const display = renditionUrl(selected, "DISPLAY");
              return display ? (
                // biome-ignore lint/a11y/noStaticElementInteractions: 点击大图不关闭灯箱（阻止冒泡），关闭有按钮与 Esc
                // biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化
                <img
                  alt={selected.title ?? "照片"}
                  className="max-h-full max-w-full object-contain"
                  onClick={(event) => event.stopPropagation()}
                  role="presentation"
                  src={display}
                />
              ) : null;
            })()}
            <button
              aria-label="下一张"
              className="absolute right-4 top-1/2 -translate-y-1/2 rounded-full border border-neutral-700 p-2 text-neutral-300 hover:border-neutral-400"
              onClick={(event) => {
                event.stopPropagation();
                next();
              }}
              type="button"
            >
              <ChevronRight size={16} />
            </button>
          </div>

          {/* biome-ignore lint/a11y/noStaticElementInteractions: 说明区点击不关闭灯箱（阻止冒泡），关闭有按钮与 Esc */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: 同上；说明区不需要键盘交互 */}
          <footer
            className="space-y-1 px-6 pb-6 text-center text-sm text-neutral-400"
            onClick={(event) => event.stopPropagation()}
          >
            {selected.title && (
              <p className="font-medium text-neutral-200">{selected.title}</p>
            )}
            {exifLine(selected) && <p>{exifLine(selected)}</p>}
            {selected.caption && <p>{selected.caption}</p>}
          </footer>
        </div>
      )}

      {parallaxPhoto && parallaxDepthSrc && parallaxSrc && (
        <ParallaxViewer
          alt={parallaxPhoto.title ?? "照片"}
          depthSrc={parallaxDepthSrc}
          onClose={() => setParallaxIndex(null)}
          params={parallaxPhoto.parallax}
          src={parallaxSrc}
        />
      )}
    </>
  );
}
