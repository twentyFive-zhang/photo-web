import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "img-auto-parallax/define";
import { Button } from "@/components/ui/button";
import { lockPageScroll } from "@/lib/scroll-lock";

export interface ParallaxViewerProps {
  src: string;
  depthSrc: string;
  alt: string;
  onClose: () => void;
}

/** 后台全屏视差查看器：锁页面滚动、Esc/遮罩/按钮关闭、「关闭效果」切静态大图（不含调参）。 */
export function ParallaxViewer({
  src,
  depthSrc,
  alt,
  onClose,
}: ParallaxViewerProps) {
  const [effectEnabled, setEffectEnabled] = useState(true);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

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
          <Button
            onClick={(event) => {
              event.stopPropagation();
              setEffectEnabled((enabled) => !enabled);
            }}
            size="sm"
            type="button"
            variant="secondary"
          >
            {effectEnabled ? "关闭效果" : "开启效果"}
          </Button>
          <Button
            aria-label="关闭"
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
            ref={closeButtonRef}
            size="icon"
            type="button"
            variant="outline"
          >
            <X size={16} />
          </Button>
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
              alt={alt}
              className="block h-full w-full object-contain"
              src={src}
              src-depth={depthSrc}
            >
              {/* 自定义元素尚未升级时兜底；升级后由 Shadow DOM 接管 */}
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
