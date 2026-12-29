"use client";

import type { PhotoParallax } from "@photo/shared";
import { resolvePhotoParallax } from "@photo/shared";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { lockPageScroll } from "@/lib/scroll-lock";

// 动态 import 只在 effect 中触发一次：define 模块顶层会调 customElements.define，
// SSR 阶段执行会直接崩溃；模块单独缓存，多个实例只加载一次（define 本身幂等）。
let definePromise: Promise<void> | null = null;
function ensureParallaxDefined(): Promise<void> {
  if (!definePromise) {
    definePromise = import("img-auto-parallax/define").then(
      () => undefined,
      (error: unknown) => {
        // 失败不永久缓存：清掉 Promise，下次打开可重试
        definePromise = null;
        console.warn("加载 img-auto-parallax/define 失败，下次打开重试", error);
      },
    );
  }
  return definePromise;
}

export type ParallaxParams = PhotoParallax;

export interface ParallaxViewerProps {
  src: string;
  depthSrc: string;
  alt: string;
  /** 照片视差参数；null/未传项取应用默认（idle 默认 sway）。 */
  params?: ParallaxParams | null;
  onClose: () => void;
}

/** 访客端全屏视差查看器：锁页面滚动、Esc/遮罩/按钮关闭、「关闭效果」切静态大图。 */
export function ParallaxViewer({
  src,
  depthSrc,
  alt,
  params,
  onClose,
}: ParallaxViewerProps) {
  const [effectEnabled, setEffectEnabled] = useState(true);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const resolved = resolvePhotoParallax(params);
  const parallaxAttrs = {
    strength: resolved.strength,
    "focus-depth": resolved.focusDepth,
    smoothing: resolved.smoothing,
    trigger: resolved.trigger,
    "trigger-target": resolved.triggerTarget,
    idle: resolved.idle,
    multiplier: `${resolved.multiplierX} ${resolved.multiplierY}`,
    zoom: resolved.zoom,
    "focus-blur": resolved.focusBlur,
    "focus-blur-on": resolved.focusBlurOn,
    disabled: resolved.disabled,
  };

  useEffect(() => {
    void ensureParallaxDefined();
  }, []);

  useEffect(() => lockPageScroll(document.documentElement, document.body), []);

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (
        previouslyFocused instanceof HTMLElement &&
        previouslyFocused.isConnected
      ) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    function handleKeydown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  }, [onClose]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: 全屏查看器点击遮罩关闭是标准交互，关闭有按钮与 Esc
    <div
      aria-label="视差渲染"
      aria-modal="true"
      className="fixed inset-0 z-[60] flex flex-col overflow-hidden bg-black"
      onClick={onClose}
      role="dialog"
      style={{ width: "100vw", height: "100dvh", overscrollBehavior: "none" }}
    >
      <header className="flex items-center justify-between gap-3 px-4 py-3 text-neutral-300 sm:px-6 sm:py-4">
        <span className="truncate text-sm text-neutral-400">{alt}</span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            className="rounded-full border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 transition-colors hover:border-neutral-400"
            onClick={(event) => {
              event.stopPropagation();
              setEffectEnabled((enabled) => !enabled);
            }}
            type="button"
          >
            {effectEnabled ? "关闭效果" : "开启效果"}
          </button>
          <button
            aria-label="关闭"
            className="rounded-full border border-neutral-700 p-2 text-neutral-300 transition-colors hover:border-neutral-400"
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
            ref={closeButtonRef}
            type="button"
          >
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 items-center justify-center px-2 pb-4 sm:px-4 sm:pb-6">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 点击画面不关闭（保留视差交互），关闭有按钮与 Esc */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: 同上；画面点击仅阻止冒泡关闭 */}
        <div
          className="h-full w-full"
          onClick={(event) => event.stopPropagation()}
        >
          {effectEnabled ? (
            <img-auto-parallax
              {...parallaxAttrs}
              alt={alt}
              className="block h-full w-full object-contain"
              src={src}
              src-depth={depthSrc}
            >
              {/* 自定义元素尚未定义/加载失败时的静态兜底，定义后由 Shadow DOM 接管 */}
              {/* biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化 */}
              <img
                alt={alt}
                className="block h-full w-full object-contain"
                src={src}
              />
            </img-auto-parallax>
          ) : (
            // biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化
            <img
              alt={alt}
              className="block h-full w-full object-contain"
              src={src}
            />
          )}
        </div>
      </div>
    </div>
  );
}
