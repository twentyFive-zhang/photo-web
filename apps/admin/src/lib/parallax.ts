import type {
  ParallaxActiveRenderer,
  ResolvedPhotoParallax,
} from "@photo/shared";
import { effectiveParallaxLayer } from "@photo/shared";

/**
 * 后台视差查看器参数 → `<img-auto-parallax>` 属性。
 * 非 image 层只在 WebGPU 实际就绪后下发，否则以 image 层渲染保证照片可见。
 */
export function adminParallaxAttrs(
  values: ResolvedPhotoParallax,
  activeRenderer: ParallaxActiveRenderer,
) {
  return {
    strength: values.strength,
    "focus-depth": values.focusDepth,
    smoothing: values.smoothing,
    trigger: values.trigger,
    "trigger-target": values.triggerTarget,
    idle: values.idle,
    multiplier: `${values.multiplierX} ${values.multiplierY}`,
    zoom: values.zoom,
    "focus-blur": values.focusBlur,
    "focus-blur-on": values.focusBlurOn,
    cutoff: values.cutoff,
    layer: effectiveParallaxLayer(
      values.layer,
      activeRenderer,
      values.disabled,
    ),
    disabled: values.disabled,
  };
}
