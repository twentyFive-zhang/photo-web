import type { PhotoParallax } from "@photo/shared";
import { resolvePhotoParallax } from "@photo/shared";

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

/** 把解析后的视差参数转成 `<img-auto-parallax>` 的 kebab-case 属性。 */
export function parallaxAttrs(
  params: PhotoParallax | null | undefined,
  opts?: { viewer?: boolean },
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
    layer: resolved.layer,
  };
}
