import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PARALLAX_PARAMS,
  effectiveParallaxLayer,
  parallaxActiveRenderer,
} from "@photo/shared";
import { parallaxAttrs } from "./parallax";

describe("effectiveParallaxLayer", () => {
  test("仅 WebGPU 生效非 image 层；webgl/static/未就绪/缺省回退 image", () => {
    for (const layer of ["foreground", "flat", "background"] as const) {
      expect(effectiveParallaxLayer(layer, "webgpu")).toBe(layer);
      expect(effectiveParallaxLayer(layer, "webgl")).toBe("image");
      expect(effectiveParallaxLayer(layer, "static")).toBe("image");
      expect(effectiveParallaxLayer(layer, null)).toBe("image");
      expect(effectiveParallaxLayer(layer, undefined)).toBe("image");
      expect(effectiveParallaxLayer(layer, "webgpu", true)).toBe("image");
    }
    expect(effectiveParallaxLayer("image", "webgpu")).toBe("image");
    expect(effectiveParallaxLayer("image", "static")).toBe("image");
    expect(effectiveParallaxLayer(null, "webgpu")).toBe("image");
    expect(effectiveParallaxLayer(undefined, "webgpu")).toBe("image");
  });

  test("loading/static/disabled 等非就绪状态均回退 image", () => {
    for (const state of [
      "loading",
      "static",
      "error",
      "unsupported",
      undefined,
    ]) {
      expect(
        effectiveParallaxLayer(
          "foreground",
          parallaxActiveRenderer(state, "webgpu"),
        ),
      ).toBe("image");
    }
    expect(
      effectiveParallaxLayer(
        "foreground",
        parallaxActiveRenderer("ready", "webgpu", true),
      ),
    ).toBe("image");
  });
});

describe("parallaxActiveRenderer", () => {
  test("仅 data-state=ready 时信任 data-renderer，其余回落 static", () => {
    expect(parallaxActiveRenderer("ready", "webgpu")).toBe("webgpu");
    expect(parallaxActiveRenderer("ready", "webgl")).toBe("webgl");
    expect(parallaxActiveRenderer("ready", "static")).toBe("static");
    expect(parallaxActiveRenderer("loading", "webgpu")).toBe("static");
    expect(parallaxActiveRenderer("static", "webgpu")).toBe("static");
    expect(parallaxActiveRenderer("unsupported", "webgpu")).toBe("static");
    expect(parallaxActiveRenderer("error", "webgpu")).toBe("static");
    expect(parallaxActiveRenderer("ready", "webgpu", true)).toBe("static");
    expect(parallaxActiveRenderer(undefined, undefined)).toBe("static");
    expect(parallaxActiveRenderer("ready", undefined)).toBe("static");
  });
});

describe("parallaxAttrs layer gating", () => {
  test("默认未就绪不传非 image 层（即使参数为 foreground）", () => {
    const attrs = parallaxAttrs({ layer: "foreground", cutoff: 0.35 });
    expect(attrs.layer).toBe("image");
    expect(attrs.cutoff).toBe(0.35);
    const defaults = parallaxAttrs(null);
    expect(defaults.layer).toBe("image");
    expect(defaults.cutoff).toBe(DEFAULT_PARALLAX_PARAMS.cutoff);
  });

  test("WebGPU 就绪才下发期望层；WebGL/static 保持 image", () => {
    expect(
      parallaxAttrs(
        { layer: "foreground", cutoff: 0.35 },
        { activeRenderer: "webgpu" },
      ).layer,
    ).toBe("foreground");
    expect(
      parallaxAttrs(
        { layer: "flat", cutoff: 0.35 },
        { activeRenderer: "webgpu" },
      ).layer,
    ).toBe("flat");
    expect(
      parallaxAttrs({ layer: "background" }, { activeRenderer: "webgpu" })
        .layer,
    ).toBe("background");
    expect(
      parallaxAttrs({ layer: "foreground" }, { activeRenderer: "webgl" }).layer,
    ).toBe("image");
    expect(
      parallaxAttrs({ layer: "foreground" }, { activeRenderer: "static" })
        .layer,
    ).toBe("image");
    expect(
      parallaxAttrs({ layer: "foreground" }, { activeRenderer: null }).layer,
    ).toBe("image");
    expect(
      parallaxAttrs(
        { layer: "image", cutoff: 0.35 },
        { activeRenderer: "webgpu" },
      ),
    ).toMatchObject({ layer: "image", cutoff: 0.35 });
    expect(
      parallaxAttrs(
        { layer: "foreground", disabled: true },
        { activeRenderer: "webgpu" },
      ).layer,
    ).toBe("image");
  });

  test("viewer 选项保持 hover gyro/document，同时按 activeRenderer 门控 layer", () => {
    const notReady = parallaxAttrs(
      { layer: "flat", strength: 0.02 },
      { viewer: true },
    );
    expect(notReady.trigger).toBe("hover gyro");
    expect(notReady["trigger-hover-target"]).toBe("document");
    expect(notReady.strength).toBe(0.02);
    expect(notReady.layer).toBe("image");

    const ready = parallaxAttrs(
      { layer: "flat" },
      { viewer: true, activeRenderer: "webgpu" },
    );
    expect(ready.layer).toBe("flat");
  });

  test("显式 layer 覆盖用于叠层底层 / 前景与卡片整图回退", () => {
    expect(
      parallaxAttrs(
        { layer: "image", cutoff: 0.55 },
        { viewer: true, activeRenderer: "webgpu", layer: "background" },
      ),
    ).toMatchObject({ layer: "background", cutoff: 0.55 });
    expect(
      parallaxAttrs(
        { layer: "background", cutoff: 0.55 },
        { viewer: true, activeRenderer: "webgpu", layer: "foreground" },
      ).layer,
    ).toBe("foreground");
    // 叠层期间元素休眠（activeRenderer=static）仍保持已确认的叠层图层，不来回切换
    expect(
      parallaxAttrs(
        { layered: true, layer: "flat" },
        { viewer: true, activeRenderer: "static", layer: "flat" },
      ).layer,
    ).toBe("flat");
    // 卡片无内容层：叠层照片按整图 image 层展示
    expect(
      parallaxAttrs(
        { layered: true, layer: "background" },
        { activeRenderer: "webgpu", layer: "image" },
      ).layer,
    ).toBe("image");
  });
});
