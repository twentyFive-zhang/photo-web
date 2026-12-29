"use client";

import type { PhotoParallax } from "@photo/shared";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Carousel,
  type CarouselApi,
  CarouselContent,
  CarouselItem,
} from "@/components/ui/carousel";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  canParallax,
  ensureParallaxDefined,
  parallaxAttrs,
} from "@/lib/parallax";

export interface ZoomPhoto {
  publicId: string;
  src: string;
  depthSrc: string | null;
  alt: string;
  parallax: PhotoParallax | null;
  title?: string | null;
  exif?: string | null;
  caption?: string | null;
}

export interface PhotoZoomViewerProps {
  photos: ZoomPhoto[];
  /** 初始显示的照片下标（默认 0）。 */
  initialIndex?: number;
  /** 父组件条件挂载；Dialog 请求关闭（Esc/关闭按钮）时调用。 */
  onClose: () => void;
  /** 偏好是否已从 localStorage 读出；未 ready 前按静态图渲染并隐藏效果开关。 */
  ready: boolean;
  effectEnabled: boolean;
  onEffectEnabledChange: (enabled: boolean) => void;
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(index, 0), length - 1);
}

function StaticPhoto({ photo }: { photo: ZoomPhoto }) {
  return (
    // biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化
    <img
      alt={photo.alt}
      className="block h-full w-full rounded-[8px] object-contain"
      loading="lazy"
      src={photo.src}
    />
  );
}

function ActivePhoto({ photo }: { photo: ZoomPhoto }) {
  if (!photo.depthSrc || !canParallax(photo.depthSrc, photo.parallax)) {
    return <StaticPhoto photo={photo} />;
  }
  return (
    <img-auto-parallax
      {...parallaxAttrs(photo.parallax, { viewer: true })}
      alt={photo.alt}
      className="block h-full w-full rounded-[8px] object-contain"
      src={photo.src}
      src-depth={photo.depthSrc}
    >
      {/* 自定义元素尚未定义/加载失败时的静态兜底，定义后由 Shadow DOM 接管 */}
      {/* biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化 */}
      <img
        alt={photo.alt}
        className="block h-full w-full rounded-[8px] object-contain"
        loading="lazy"
        src={photo.src}
      />
    </img-auto-parallax>
  );
}

/**
 * 访客全屏照片查看器（docs Zoom 行为）：shadcn Dialog + Carousel，
 * 仅当前 slide 按需挂 `<img-auto-parallax>`，可切换关闭效果显示静态大图。
 */
export function PhotoZoomViewer({
  photos,
  initialIndex = 0,
  onClose,
  ready,
  effectEnabled,
  onEffectEnabledChange,
}: PhotoZoomViewerProps) {
  const safeInitialIndex = clampIndex(initialIndex, photos.length);
  const [api, setApi] = useState<CarouselApi>();
  const [currentIndex, setCurrentIndex] = useState(safeInitialIndex);
  // 查看器由状态条件挂载（没有 DialogTrigger），Radix 默认只归还到 triggerRef；
  // 这里记住打开前的焦点元素并在关闭时归还（客户端挂载，SSR 不会执行到 document）。
  const returnFocusRef = useRef<Element | null>(null);
  if (returnFocusRef.current === null && typeof document !== "undefined") {
    returnFocusRef.current = document.activeElement;
  }

  const hasCapable = photos.some((photo) =>
    canParallax(photo.depthSrc, photo.parallax),
  );
  const activeIndex = clampIndex(currentIndex, photos.length);
  const current = photos[activeIndex];
  const multiple = photos.length > 1;

  const carouselOpts = useMemo(
    () => ({ loop: true, startIndex: safeInitialIndex }),
    [safeInitialIndex],
  );

  useEffect(() => {
    if (ready && effectEnabled && hasCapable) {
      void ensureParallaxDefined();
    }
  }, [ready, effectEnabled, hasCapable]);

  useEffect(() => {
    if (!api) return;
    const sync = () => setCurrentIndex(api.selectedScrollSnap());
    sync();
    api.on("select", sync);
    api.on("reInit", sync);
    return () => {
      api.off("select", sync);
      api.off("reInit", sync);
    };
  }, [api]);

  useEffect(() => {
    if (!multiple) return;
    function handleKeydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        api?.scrollPrev();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        api?.scrollNext();
      }
    }
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  }, [api, multiple]);

  if (!current) {
    return null;
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="fixed inset-0 top-0 left-0 z-[61] block h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 gap-0 rounded-none border-0 bg-transparent p-0 shadow-none outline-none sm:max-w-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnFocusRef.current;
          if (target instanceof HTMLElement && target.isConnected) {
            target.focus();
          }
        }}
        overlayClassName="z-[60] bg-black/[0.86] backdrop-blur-[8px]"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{current.alt}</DialogTitle>
        <DialogDescription className="sr-only">
          {multiple ? "全屏照片查看器，左右方向键切换照片" : "全屏照片查看器"}
        </DialogDescription>

        {multiple ? (
          <Carousel
            className="h-full w-full"
            opts={carouselOpts}
            setApi={setApi}
            viewportClassName="h-full outline-none"
          >
            <CarouselContent className="ml-0 h-full">
              {photos.map((photo, index) => (
                <CarouselItem
                  className="h-full p-[clamp(16px,5vmin,56px)]"
                  key={photo.publicId}
                >
                  {index === activeIndex && ready && effectEnabled ? (
                    <ActivePhoto photo={photo} />
                  ) : (
                    <StaticPhoto photo={photo} />
                  )}
                </CarouselItem>
              ))}
            </CarouselContent>
          </Carousel>
        ) : (
          <div className="absolute inset-[clamp(16px,5vmin,56px)]">
            {ready && effectEnabled ? (
              <ActivePhoto photo={current} />
            ) : (
              <StaticPhoto photo={current} />
            )}
          </div>
        )}

        <DialogClose asChild>
          <Button
            aria-label="关闭"
            className="fixed top-4 right-4 z-[62] size-9 rounded-full border border-white/20 bg-black/50 text-white shadow-none hover:bg-white/15 dark:hover:bg-white/15 hover:text-white"
            size="icon"
            type="button"
            variant="ghost"
          >
            <X size={16} />
          </Button>
        </DialogClose>

        {ready && hasCapable && (
          <Button
            className="fixed top-4 right-[60px] z-[62] h-9 rounded-full border border-white/20 bg-black/50 px-3 text-xs text-white shadow-none hover:bg-white/15 dark:hover:bg-white/15 hover:text-white"
            onClick={() => onEffectEnabledChange(!effectEnabled)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {effectEnabled ? "关闭效果" : "开启效果"}
          </Button>
        )}

        {multiple && (
          <>
            <Button
              aria-label="上一张"
              className="fixed top-1/2 left-4 z-[62] size-9 -translate-y-1/2 rounded-full border border-white/20 bg-black/50 text-white shadow-none hover:bg-white/15 dark:hover:bg-white/15 hover:text-white"
              onClick={() => api?.scrollPrev()}
              size="icon"
              type="button"
              variant="ghost"
            >
              <ChevronLeft size={16} />
            </Button>
            <Button
              aria-label="下一张"
              className="fixed top-1/2 right-4 z-[62] size-9 -translate-y-1/2 rounded-full border border-white/20 bg-black/50 text-white shadow-none hover:bg-white/15 dark:hover:bg-white/15 hover:text-white"
              onClick={() => api?.scrollNext()}
              size="icon"
              type="button"
              variant="ghost"
            >
              <ChevronRight size={16} />
            </Button>
          </>
        )}

        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[62] flex flex-col items-center gap-1 px-4 pb-4 text-center text-xs text-white/80 [text-shadow:0_1px_3px_rgb(0_0_0/0.8)]">
          {current.title && (
            <p className="text-sm font-medium text-white/90">{current.title}</p>
          )}
          {current.exif && <p>{current.exif}</p>}
          {current.caption && <p>{current.caption}</p>}
          <div aria-live="polite" className="sr-only">
            第 {activeIndex + 1} 张，共 {photos.length} 张
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
