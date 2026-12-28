import type { DepthStatus, PhotoParallax } from "@photo/shared";
import { configure } from "img-auto-parallax";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "img-auto-parallax/define";
import { Button } from "@/components/ui/button";
import { lockPageScroll } from "@/lib/scroll-lock";

// 兜底：React 19 切换分支时先移除 src-depth 再添加 cache-model，
// 元素 #estimate 时会读全局 configure({ cacheModel })；元素级属性仍优先。
configure({ cacheModel: "cache-api" });

const DEFAULT_STRENGTH = 0.03;
const DEFAULT_FOCUS_DEPTH = 0.5;

export interface ParallaxViewerProps {
  src: string;
  /** READY 且有 key 时为预计算深度图 URL；否则 null（走在线 WebGPU 估计）。 */
  depthSrc: string | null;
  alt: string;
  depthStatus: DepthStatus | null;
  depthError: string | null;
  params?: PhotoParallax | null;
  onClose: () => void;
  onRebuildDepth: () => void;
  rebuildPending: boolean;
  onSaveParams: (
    params: { strength: number; focusDepth: number } | null,
  ) => void;
  savePending: boolean;
}

function depthStatusText(
  status: DepthStatus | null,
  error: string | null,
): string {
  switch (status) {
    case "READY":
      return "深度图：已就绪（预计算）";
    case "QUEUED":
      return "深度图：排队中（当前为在线预览）";
    case "PROCESSING":
      return "深度图：计算中…（当前为在线预览）";
    case "FAILED":
      return `深度图：失败（${error ?? "未知错误"}）（当前为在线预览）`;
    default:
      return "深度图：未生成（当前为在线预览）";
  }
}

/**
 * 后台全屏视差查看器：预计算深度图（src-depth）或在线 WebGPU 估计（无 src-depth）；
 * 两条分支都带 cache-model="cache-api"，模块顶层另以 configure({ cacheModel: "cache-api" })
 * 兜底 React 19 切换分支时的属性顺序（元素级属性仍优先）；右侧/底部调参面板可实时调
 * strength / focus-depth、保存参数、恢复默认与重算深度。锁滚动、Esc/遮罩/按钮关闭、
 * 「关闭效果」切静态大图。
 */
export function ParallaxViewer({
  src,
  depthSrc,
  alt,
  depthStatus,
  depthError,
  params,
  onClose,
  onRebuildDepth,
  rebuildPending,
  onSaveParams,
  savePending,
}: ParallaxViewerProps) {
  const [effectEnabled, setEffectEnabled] = useState(true);
  const [strength, setStrength] = useState(
    params?.strength ?? DEFAULT_STRENGTH,
  );
  const [focusDepth, setFocusDepth] = useState(
    params?.focusDepth ?? DEFAULT_FOCUS_DEPTH,
  );
  const [fallbackState, setFallbackState] = useState<
    "error" | "unsupported" | null
  >(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const parallaxRef = useRef<HTMLElement>(null);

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

  // 监听自定义元素状态：parallax-ready 清除提示，parallax-error 显示回退提示；
  // 挂载/切换模式时若 dataset.state 已落在 error/unsupported 也立即显示。
  // biome-ignore lint/correctness/useExhaustiveDependencies: depthSrc/src 变化时重新挂监听并重读 dataset.state
  useEffect(() => {
    if (!effectEnabled) return;
    const element = parallaxRef.current;
    if (!element) return;
    setFallbackState(null);

    const handleReady = () => setFallbackState(null);
    const handleError = (event: Event) => {
      const detail = (event as CustomEvent<{ state?: string }>).detail;
      setFallbackState(
        detail?.state === "unsupported" ? "unsupported" : "error",
      );
    };
    const readDatasetState = () => {
      const state = element.dataset.state;
      if (state === "error" || state === "unsupported") {
        setFallbackState(state);
      }
    };

    element.addEventListener("parallax-ready", handleReady);
    element.addEventListener("parallax-error", handleError);
    readDatasetState();
    return () => {
      element.removeEventListener("parallax-ready", handleReady);
      element.removeEventListener("parallax-error", handleError);
    };
  }, [effectEnabled, depthSrc, src]);

  const fallbackMessage =
    depthSrc !== null
      ? "视差渲染失败，已回退静态图"
      : "当前浏览器无法在线预览（需 WebGPU），已回退静态图";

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

      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <div className="flex min-h-0 flex-1 items-center justify-center px-2 pb-4 sm:px-4 sm:pb-6">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: 点击画面不关闭（保留视差交互），关闭有按钮与 Esc */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: 同上；画面点击仅阻止冒泡关闭 */}
          <div
            className="relative h-full w-full"
            onClick={(event) => event.stopPropagation()}
          >
            {effectEnabled ? (
              <>
                {depthSrc !== null ? (
                  <img-auto-parallax
                    alt={alt}
                    cache-model="cache-api"
                    className="block h-full w-full object-contain"
                    focus-depth={focusDepth}
                    ref={parallaxRef}
                    src={src}
                    src-depth={depthSrc}
                    strength={strength}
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
                  <img-auto-parallax
                    alt={alt}
                    cache-model="cache-api"
                    className="block h-full w-full object-contain"
                    focus-depth={focusDepth}
                    ref={parallaxRef}
                    src={src}
                    strength={strength}
                  >
                    {/* 无预计算深度图：在线 WebGPU 估计；模型字节经 Cache API 跨页复用。
                        cache-model 在预计算分支也保留，React 19 切换分支时属性恒定存在 */}
                    {/* biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化 */}
                    <img
                      alt={alt}
                      className="block h-full w-full object-contain"
                      src={src}
                    />
                  </img-auto-parallax>
                )}
                {fallbackState && (
                  <p
                    className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-black/75 px-3 py-1 text-xs text-neutral-200"
                    role="status"
                  >
                    {fallbackMessage}
                  </p>
                )}
              </>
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

        {/* biome-ignore lint/a11y/useKeyWithClickEvents: 面板点击仅阻止冒泡关闭；面板内控件本身可键盘操作 */}
        <aside
          className="max-h-[45dvh] w-full shrink-0 overflow-y-auto border-t border-neutral-800 p-4 sm:max-h-none sm:w-72 sm:border-t-0 sm:border-l"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="space-y-4 text-sm text-neutral-300">
            <label className="block space-y-1.5">
              <span className="flex items-center justify-between">
                <span>强度</span>
                <span className="tabular-nums text-neutral-400">
                  {strength.toFixed(3)}
                </span>
              </span>
              <input
                className="w-full accent-neutral-100 disabled:opacity-50"
                disabled={savePending}
                max={0.3}
                min={0}
                onChange={(event) => setStrength(Number(event.target.value))}
                step={0.005}
                type="range"
                value={strength}
              />
            </label>

            <label className="block space-y-1.5">
              <span className="flex items-center justify-between">
                <span>焦点深度</span>
                <span className="tabular-nums text-neutral-400">
                  {focusDepth.toFixed(2)}
                </span>
              </span>
              <input
                className="w-full accent-neutral-100 disabled:opacity-50"
                disabled={savePending}
                max={1}
                min={0}
                onChange={(event) => setFocusDepth(Number(event.target.value))}
                step={0.01}
                type="range"
                value={focusDepth}
              />
            </label>

            <p className="text-xs text-neutral-400">
              {depthStatusText(depthStatus, depthError)}
            </p>

            <div className="flex flex-wrap gap-2">
              <Button
                disabled={savePending}
                onClick={() => onSaveParams({ strength, focusDepth })}
                size="sm"
                type="button"
                variant="secondary"
              >
                保存参数
              </Button>
              <Button
                disabled={savePending}
                onClick={() => {
                  setStrength(DEFAULT_STRENGTH);
                  setFocusDepth(DEFAULT_FOCUS_DEPTH);
                  onSaveParams(null);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                恢复默认
              </Button>
              <Button
                disabled={rebuildPending}
                onClick={onRebuildDepth}
                size="sm"
                type="button"
                variant="outline"
              >
                重算深度
              </Button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
