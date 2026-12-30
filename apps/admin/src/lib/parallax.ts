import type {
  ParallaxActiveRenderer,
  ParallaxLayer,
  ResolvedPhotoParallax,
} from "@photo/shared";
import { effectiveParallaxLayer } from "@photo/shared";

export interface AdminParallaxAttrsOptions {
  /** 覆盖下发图层（叠层模式传底层 background/flat 或前景 foreground）；缺省按门控规则。 */
  layer?: ParallaxLayer;
  /** 叠层模式：悬停目标固定 document，使底层与前景同步跟随指针。 */
  stack?: boolean;
}

/**
 * 后台视差查看器参数 → `<img-auto-parallax>` 属性。
 * 非 image 层只在 WebGPU 实际就绪后下发，否则以 image 层渲染保证照片可见；
 * 锁屏叠层通过 options.layer 分别下发底层与前景，并让两层共享 document 悬停目标。
 */
export function adminParallaxAttrs(
  values: ResolvedPhotoParallax,
  activeRenderer: ParallaxActiveRenderer,
  options: AdminParallaxAttrsOptions = {},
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
    ...(options.stack ? { "trigger-hover-target": "document" as const } : {}),
    cutoff: values.cutoff,
    layer:
      options.layer ??
      effectiveParallaxLayer(values.layer, activeRenderer, values.disabled),
    disabled: values.disabled,
  };
}
