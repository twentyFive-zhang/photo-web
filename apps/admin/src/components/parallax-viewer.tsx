import type {
  DepthStatus,
  ParallaxActiveRenderer,
  PhotoParallax,
  ResolvedPhotoParallax,
} from "@photo/shared";
import {
  DEFAULT_PARALLAX_PARAMS,
  parallaxActiveRenderer,
  resolvePhotoParallax,
} from "@photo/shared";
import { configure } from "img-auto-parallax";
import { X } from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import "img-auto-parallax/define";
import { Button } from "@/components/ui/button";
import { adminParallaxAttrs } from "@/lib/parallax";
import { lockPageScroll } from "@/lib/scroll-lock";
import { type Point, shouldCloseOnBlankClick } from "@/lib/viewer-geometry";

// 兜底：React 19 切换分支时先移除 src-depth 再添加 cache-model，
// 元素 #estimate 时会读全局 configure({ cacheModel })；元素级属性仍优先。
configure({ cacheModel: "cache-api" });

const TRIGGER_MODES = ["hover", "gyro", "scroll"] as const;

export interface ParallaxViewerProps {
  src: string;
  /** 展示图原始宽高（用于点击空白关闭时计算 object-contain 渲染矩形）。 */
  width?: number;
  height?: number;
  /** READY 且有 key 时为预计算深度图 URL；否则 null（走在线 WebGPU 估计）。 */
  depthSrc: string | null;
  alt: string;
  depthStatus: DepthStatus | null;
  depthError: string | null;
  params?: PhotoParallax | null;
  onClose: () => void;
  /** 仅超管提供：强制重算深度图（缺省隐藏按钮）。 */
  onRebuildDepth?: () => void;
  rebuildPending: boolean;
  onSaveParams: (params: ResolvedPhotoParallax | null) => Promise<void>;
  savePending: boolean;
}

/** 当前图片渲染尺寸：优先 rendition 宽高，缺省取内层 img 的 naturalWidth/Height。 */
function resolveImageDimensions(
  container: HTMLDivElement | null,
  width?: number,
  height?: number,
): { width: number | null; height: number | null } {
  if (width && height) {
    return { width, height };
  }
  const custom = container?.querySelector("img-auto-parallax");
  const shadowImg = custom?.shadowRoot?.querySelector("img");
  const image =
    shadowImg instanceof HTMLImageElement
      ? shadowImg
      : container?.querySelector("img");
  if (
    image instanceof HTMLImageElement &&
    image.naturalWidth > 0 &&
    image.naturalHeight > 0
  ) {
    return { width: image.naturalWidth, height: image.naturalHeight };
  }
  return { width: null, height: null };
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

/** 触发属性字符串 → 选中的模式集合（auto / 空串 = 未选中任何模式）。 */
function triggerModes(trigger: string): string[] {
  return trigger === "auto" || trigger === "" ? [] : trigger.split(" ");
}

function segmentClass(active: boolean): string {
  return `rounded-md border px-2 py-1 text-xs transition-colors disabled:pointer-events-none disabled:opacity-50 ${
    active
      ? "border-neutral-200 bg-neutral-200 text-neutral-900"
      : "border-neutral-700 text-neutral-300 hover:border-neutral-500"
  }`;
}

function RangeControl({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
  disabled,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
  disabled: boolean;
  hint?: string;
}) {
  return (
    <label className="block space-y-1.5">
      <span className="flex items-center justify-between gap-2">
        <span>
          {label}
          {hint && (
            <span className="ml-1.5 text-[11px] text-neutral-500">{hint}</span>
          )}
        </span>
        <span className="tabular-nums text-neutral-400">{display}</span>
      </span>
      <input
        className="w-full accent-neutral-100 disabled:opacity-50"
        disabled={disabled}
        max={max}
        min={min}
        onChange={(event) => onChange(Number(event.target.value))}
        step={step}
        type="range"
        value={value}
      />
    </label>
  );
}

function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  hint,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled: boolean;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <span>
        {label}
        {hint && (
          <span className="ml-1.5 text-[11px] text-neutral-500">{hint}</span>
        )}
      </span>
      <div className="flex flex-wrap gap-1">
        {options.map((option) => (
          <button
            aria-pressed={option.value === value}
            className={segmentClass(option.value === value)}
            disabled={disabled}
            key={option.value}
            onClick={() => onChange(option.value)}
            type="button"
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 后台全屏视差查看器：预计算深度图（src-depth）或在线 WebGPU 估计（无 src-depth）；
 * 两条分支都带 cache-model="cache-api"，模块顶层另以 configure({ cacheModel: "cache-api" })
 * 兜底 React 19 切换分支时的属性顺序（元素级属性仍优先）；右侧/底部调参面板可实时调
 * 全部 14 项 motion / look 参数、保存参数、恢复默认与重算深度。锁滚动、Esc/遮罩/按钮关闭、
 * 点击照片外空白关闭（照片本体不关）、「关闭效果」切静态大图。
 */
export function ParallaxViewer({
  src,
  width,
  height,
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
  const [values, setValues] = useState<ResolvedPhotoParallax>(() =>
    resolvePhotoParallax(params),
  );
  const [fallbackState, setFallbackState] = useState<
    "error" | "unsupported" | null
  >(null);
  const disabled = values.disabled;
  const sourceKey = `${src}\u0000${depthSrc ?? ""}\u0000${disabled ? "1" : "0"}\u0000${effectEnabled ? "1" : "0"}`;
  const [trackedRenderer, setTrackedRenderer] = useState<{
    key: string;
    renderer: ParallaxActiveRenderer;
  }>(() => ({ key: sourceKey, renderer: "static" }));
  const activeRenderer =
    disabled || !effectEnabled || trackedRenderer.key !== sourceKey
      ? "static"
      : trackedRenderer.renderer;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const parallaxRef = useRef<HTMLElement>(null);
  const imageAreaRef = useRef<HTMLDivElement | null>(null);
  const pointerStartRef = useRef<Point | null>(null);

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

  // 监听自定义元素状态：parallax-ready 清除提示并按 data-renderer 判定实际后端；
  // parallax-error / unsupported / webgl 回退时回落 static（非 image 层自动回退 image）；
  // MutationObserver 捕获 #hibernate / disabled 等不派发事件的静默 state 变化；
  // disabled 或 src/depthSrc 变化通过 sourceKey 在当次渲染立即回落 static，并重挂监听。
  // biome-ignore lint/correctness/useExhaustiveDependencies: disabled/depthSrc/src 变化时重新挂监听并重读 dataset.state
  useEffect(() => {
    const setRenderer = (next: ParallaxActiveRenderer) => {
      setTrackedRenderer((current) =>
        current.key === sourceKey && current.renderer === next
          ? current
          : { key: sourceKey, renderer: next },
      );
    };
    if (!effectEnabled) {
      setRenderer("static");
      return;
    }
    const element = parallaxRef.current;
    if (!element) return;
    setFallbackState(null);
    setRenderer("static");

    const readActiveRenderer = () => {
      const statsRenderer = (
        element as HTMLElement & { stats?: { renderer?: string } }
      ).stats?.renderer;
      setRenderer(
        parallaxActiveRenderer(
          element.dataset.state,
          element.dataset.renderer ?? statsRenderer,
          disabled,
        ),
      );
    };
    const handleReady = () => {
      setFallbackState(null);
      readActiveRenderer();
    };
    const handleError = (event: Event) => {
      const detail = (event as CustomEvent<{ state?: string }>).detail;
      setFallbackState(
        detail?.state === "unsupported" ? "unsupported" : "error",
      );
      setRenderer("static");
    };
    const readDatasetState = () => {
      const state = element.dataset.state;
      if (state === "error" || state === "unsupported") {
        setFallbackState(state);
      }
      readActiveRenderer();
    };

    const observer = new MutationObserver(readDatasetState);
    observer.observe(element, {
      attributes: true,
      attributeFilter: ["data-state", "data-renderer"],
    });
    element.addEventListener("parallax-ready", handleReady);
    element.addEventListener("parallax-error", handleError);
    readDatasetState();
    return () => {
      observer.disconnect();
      element.removeEventListener("parallax-ready", handleReady);
      element.removeEventListener("parallax-error", handleError);
    };
  }, [disabled, depthSrc, effectEnabled, sourceKey, src]);

  function updateParam<K extends keyof ResolvedPhotoParallax>(
    key: K,
    value: ResolvedPhotoParallax[K],
  ) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function toggleTrigger(mode: (typeof TRIGGER_MODES)[number]) {
    setValues((current) => {
      const selected = new Set(triggerModes(current.trigger));
      if (selected.has(mode)) {
        selected.delete(mode);
      } else {
        selected.add(mode);
      }
      const next = TRIGGER_MODES.filter((item) => selected.has(item));
      return {
        ...current,
        trigger: next.length === 0 ? "auto" : next.join(" "),
      };
    });
  }

  /** 恢复默认：乐观置默认值，保存失败时回滚到操作前的编辑值。 */
  async function handleReset() {
    const previous = values;
    setValues({ ...DEFAULT_PARALLAX_PARAMS });
    try {
      await onSaveParams(null);
    } catch {
      setValues(previous);
    }
  }

  function handleRootPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    pointerStartRef.current =
      event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
  }

  function handleRootPointerCancel() {
    pointerStartRef.current = null;
  }

  function handleRootClick(event: ReactMouseEvent<HTMLDivElement>) {
    const pointerStart = pointerStartRef.current;
    pointerStartRef.current = null;
    const container = imageAreaRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const dimensions = resolveImageDimensions(container, width, height);
    if (
      shouldCloseOnBlankClick({
        target: event.target,
        pointerStart,
        point: { x: event.clientX, y: event.clientY },
        containerRect: {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        },
        imageWidth: dimensions.width,
        imageHeight: dimensions.height,
        button: event.button,
        defaultPrevented: event.defaultPrevented,
        extraInteractiveSelector: "aside",
      })
    ) {
      onClose();
    }
  }

  const parallaxAttrs = adminParallaxAttrs(values, activeRenderer);

  const fallbackMessage =
    depthSrc !== null
      ? "视差渲染失败，已回退静态图"
      : "当前浏览器无法在线预览（需 WebGPU），已回退静态图";

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: 全屏查看器点击空白关闭是标准交互，关闭有按钮与 Esc
    <div
      aria-label="视差渲染"
      aria-modal="true"
      className="fixed inset-0 z-[60] flex flex-col overflow-hidden bg-black"
      onClick={handleRootClick}
      onPointerCancel={handleRootPointerCancel}
      onPointerDown={handleRootPointerDown}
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
          <div className="relative h-full w-full" ref={imageAreaRef}>
            {effectEnabled ? (
              <>
                {depthSrc !== null ? (
                  <img-auto-parallax
                    {...parallaxAttrs}
                    alt={alt}
                    cache-model="cache-api"
                    className="block h-full w-full object-contain"
                    ref={parallaxRef}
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
                  <img-auto-parallax
                    {...parallaxAttrs}
                    alt={alt}
                    cache-model="cache-api"
                    className="block h-full w-full object-contain"
                    ref={parallaxRef}
                    src={src}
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
          className="max-h-[45dvh] w-full shrink-0 overflow-y-auto border-t border-neutral-800 p-4 sm:max-h-none sm:w-80 sm:border-t-0 sm:border-l"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="space-y-5 text-sm text-neutral-300">
            <section className="space-y-3">
              <h3 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">
                运动 motion
              </h3>
              <RangeControl
                disabled={savePending}
                display={values.strength.toFixed(3)}
                label="强度 strength"
                max={0.3}
                min={0}
                onChange={(value) => updateParam("strength", value)}
                step={0.005}
                value={values.strength}
              />
              <RangeControl
                disabled={savePending}
                display={`${values.smoothing} ms`}
                label="平滑 smoothing"
                max={800}
                min={0}
                onChange={(value) => updateParam("smoothing", value)}
                step={10}
                value={values.smoothing}
              />

              <div className="space-y-1.5">
                <span className="flex items-center justify-between gap-2">
                  <span>触发 trigger</span>
                  <span className="tabular-nums text-neutral-400">
                    {values.trigger}
                  </span>
                </span>
                <div className="flex flex-wrap gap-1">
                  {TRIGGER_MODES.map((mode) => {
                    const active = triggerModes(values.trigger).includes(mode);
                    return (
                      <button
                        aria-pressed={active}
                        className={segmentClass(active)}
                        disabled={savePending}
                        key={mode}
                        onClick={() => toggleTrigger(mode)}
                        type="button"
                      >
                        {mode}
                      </button>
                    );
                  })}
                </div>
              </div>

              <SegmentedControl
                disabled={savePending}
                label="触发目标 trigger-target"
                onChange={(value) => updateParam("triggerTarget", value)}
                options={[
                  { value: "self", label: "self" },
                  { value: "document", label: "document" },
                ]}
                value={values.triggerTarget}
              />
              <SegmentedControl
                disabled={savePending}
                label="空闲 idle"
                onChange={(value) => updateParam("idle", value)}
                options={[
                  { value: "none", label: "none" },
                  { value: "sway", label: "sway" },
                ]}
                value={values.idle}
              />
              <RangeControl
                disabled={savePending}
                display={values.multiplierX.toFixed(2)}
                label="横向倍率 multiplier x"
                max={2}
                min={-2}
                onChange={(value) => updateParam("multiplierX", value)}
                step={0.25}
                value={values.multiplierX}
              />
              <RangeControl
                disabled={savePending}
                display={values.multiplierY.toFixed(2)}
                label="纵向倍率 multiplier y"
                max={2}
                min={-2}
                onChange={(value) => updateParam("multiplierY", value)}
                step={0.25}
                value={values.multiplierY}
              />
            </section>

            <section className="space-y-3">
              <h3 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">
                外观 look
              </h3>
              <RangeControl
                disabled={savePending}
                display={values.focusDepth.toFixed(2)}
                label="焦点深度 focus-depth"
                max={1}
                min={0}
                onChange={(value) => updateParam("focusDepth", value)}
                step={0.01}
                value={values.focusDepth}
              />
              <SegmentedControl
                disabled={savePending}
                label="缩放 zoom"
                onChange={(value) => updateParam("zoom", value)}
                options={[
                  { value: "auto", label: "auto" },
                  { value: "fixed", label: "fixed" },
                  { value: "none", label: "none" },
                ]}
                value={values.zoom}
              />
              <RangeControl
                disabled={savePending}
                display={
                  values.focusBlur === 0 ? "off" : values.focusBlur.toFixed(2)
                }
                hint="仅 WebGPU"
                label="景深模糊 focus-blur"
                max={1}
                min={0}
                onChange={(value) => updateParam("focusBlur", value)}
                step={0.05}
                value={values.focusBlur}
              />
              <SegmentedControl
                disabled={savePending}
                hint="仅 WebGPU"
                label="模糊时机 focus-blur-on"
                onChange={(value) => updateParam("focusBlurOn", value)}
                options={[
                  { value: "always", label: "always" },
                  { value: "hover", label: "hover" },
                ]}
                value={values.focusBlurOn}
              />
              <SegmentedControl
                disabled={savePending}
                hint="仅 WebGPU"
                label="图层 layer"
                onChange={(value) => updateParam("layer", value)}
                options={[
                  { value: "image", label: "image" },
                  { value: "foreground", label: "foreground" },
                  { value: "flat", label: "flat" },
                  { value: "background", label: "background" },
                ]}
                value={values.layer}
              />
              <RangeControl
                disabled={savePending}
                display={values.cutoff.toFixed(2)}
                hint="仅非 image 层 / WebGPU"
                label="分层阈值 cutoff"
                max={1}
                min={0}
                onChange={(value) => updateParam("cutoff", value)}
                step={0.01}
                value={values.cutoff}
              />
              <p className="text-[11px] leading-relaxed text-neutral-500">
                非 image 层仅 WebGPU 生效，无 WebGPU / 未就绪自动回退为 image
                层；foreground 为透明前景抠图（无独立静态回退，本实现会回退到
                image 层），flat/background
                为单层分层、完整锁屏效果需多层叠加；cutoff 仅非 image 层 /
                WebGPU 生效。
              </p>

              <div className="flex items-center justify-between gap-3">
                <span>禁用视差 disabled</span>
                <button
                  aria-pressed={values.disabled}
                  className={segmentClass(values.disabled)}
                  disabled={savePending}
                  onClick={() => updateParam("disabled", !values.disabled)}
                  type="button"
                >
                  {values.disabled ? "已禁用" : "未禁用"}
                </button>
              </div>
            </section>

            <p className="text-xs text-neutral-400">
              {depthStatusText(depthStatus, depthError)}
            </p>

            <div className="flex flex-wrap gap-2">
              <Button
                disabled={savePending}
                onClick={() => {
                  void onSaveParams(values).catch(() => undefined);
                }}
                size="sm"
                type="button"
                variant="secondary"
              >
                保存参数
              </Button>
              <Button
                disabled={savePending}
                onClick={() => {
                  void handleReset();
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                恢复默认
              </Button>
              {onRebuildDepth && (
                <Button
                  disabled={rebuildPending || savePending}
                  onClick={onRebuildDepth}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  重算深度
                </Button>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
