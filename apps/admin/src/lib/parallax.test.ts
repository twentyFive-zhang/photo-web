import { describe, expect, test } from "bun:test";
import { DEFAULT_PARALLAX_PARAMS, resolvePhotoParallax } from "@photo/shared";
import { adminParallaxAttrs } from "./parallax";

describe("adminParallaxAttrs layer gating", () => {
  test("未就绪 / WebGL / static 时即使期望 foreground 也回退 image", () => {
    const values = resolvePhotoParallax({ layer: "foreground", cutoff: 0.4 });
    for (const renderer of ["static", "webgl"] as const) {
      const attrs = adminParallaxAttrs(values, renderer);
      expect(attrs.layer).toBe("image");
      expect(attrs.cutoff).toBe(0.4);
    }
  });

  test("WebGPU 就绪后下发期望的非 image 层与全部属性", () => {
    const values = resolvePhotoParallax({
      layer: "background",
      cutoff: 0.7,
      trigger: "hover gyro",
      multiplierX: 1.25,
      multiplierY: -0.5,
    });
    expect(adminParallaxAttrs(values, "webgpu")).toEqual({
      strength: DEFAULT_PARALLAX_PARAMS.strength,
      "focus-depth": DEFAULT_PARALLAX_PARAMS.focusDepth,
      smoothing: DEFAULT_PARALLAX_PARAMS.smoothing,
      trigger: "hover gyro",
      "trigger-target": DEFAULT_PARALLAX_PARAMS.triggerTarget,
      idle: DEFAULT_PARALLAX_PARAMS.idle,
      multiplier: "1.25 -0.5",
      zoom: DEFAULT_PARALLAX_PARAMS.zoom,
      "focus-blur": DEFAULT_PARALLAX_PARAMS.focusBlur,
      "focus-blur-on": DEFAULT_PARALLAX_PARAMS.focusBlurOn,
      cutoff: 0.7,
      layer: "background",
      disabled: false,
    });
  });

  test("期望 image 层始终下发 image", () => {
    const values = resolvePhotoParallax({ layer: "image", cutoff: 0.2 });
    expect(adminParallaxAttrs(values, "webgpu").layer).toBe("image");
    expect(adminParallaxAttrs(values, "static").layer).toBe("image");
  });

  test("disabled=true 即使 WebGPU 就绪也回退 image 层", () => {
    const values = resolvePhotoParallax({
      layer: "foreground",
      disabled: true,
    });
    const attrs = adminParallaxAttrs(values, "webgpu");
    expect(attrs.layer).toBe("image");
    expect(attrs.disabled).toBe(true);
  });
});
