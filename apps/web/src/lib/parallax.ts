import type {
  ParallaxActiveRenderer,
  ParallaxLayer,
  PhotoParallax,
} from "@photo/shared";
import { effectiveParallaxLayer, resolvePhotoParallax } from "@photo/shared";

// 动态 import 只在 effect 中触发一次：define 模块顶层会调 customElements.define，
// SSR 阶段执行会直接崩溃；模块单独缓存，多个实例只加载一次（define 本身幂等）。
let definePromise: Promise<void> | null = null;

export function ensureParallaxDefined(): Promise<void> {
  if (!definePromise) {
    definePromise = import("img-auto-parallax/define").then(
      () => undefined,
      (error: unknown) => {
        // 失败不永久缓存：清掉 Promise，下次可重试
        definePromise = null;
        console.warn("加载 img-auto-parallax/define 失败，下次重试", error);
      },
    );
  }
  return definePromise;
}

export type ParallaxParams = PhotoParallax;

/** 有深度图且后台未禁用视差时可渲染 `<img-auto-parallax>`。 */
export function canParallax(
  depthSrc: string | null | undefined,
  parallax: PhotoParallax | null | undefined,
): boolean {
  return Boolean(depthSrc) && parallax?.disabled !== true;
}

/**
 * 把解析后的视差参数转成 `<img-auto-parallax>` 的 kebab-case 属性。
 * 非 image 层只在 `activeRenderer === "webgpu"` 时下发，否则以 image 层渲染，
 * 防止 WebGL 回退 / 未就绪 / 无 WebGPU 时照片被隐藏。
 * 调用方已按叠层方案算好层时可通过 `layer` 覆盖（如叠层底层 background/flat、
 * 前景 foreground，或卡片无内容层时回退 image）。
 */
export function parallaxAttrs(
  params: Partial<PhotoParallax> | null | undefined,
  opts?: {
    viewer?: boolean;
    activeRenderer?: ParallaxActiveRenderer | null;
    layer?: ParallaxLayer;
  },
) {
  const resolved = resolvePhotoParallax(params);
  return {
    strength: resolved.strength,
    "focus-depth": resolved.focusDepth,
    smoothing: resolved.smoothing,
    trigger: opts?.viewer ? "hover gyro" : resolved.trigger,
    "trigger-target": resolved.triggerTarget,
    ...(opts?.viewer ? { "trigger-hover-target": "document" } : {}),
    idle: resolved.idle,
    multiplier: `${resolved.multiplierX} ${resolved.multiplierY}`,
    zoom: resolved.zoom,
    "focus-blur": resolved.focusBlur,
    "focus-blur-on": resolved.focusBlurOn,
    cutoff: resolved.cutoff,
    layer:
      opts?.layer ??
      effectiveParallaxLayer(
        resolved.layer,
        opts?.activeRenderer,
        resolved.disabled,
      ),
  };
}
