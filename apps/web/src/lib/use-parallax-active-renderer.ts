"use client";

import type { ParallaxActiveRenderer } from "@photo/shared";
import { parallaxActiveRenderer } from "@photo/shared";
import { useCallback, useEffect, useState } from "react";

type ActiveRendererStats = {
  stats?: { renderer?: string };
};

type TrackedRenderer = {
  key: string;
  renderer: ParallaxActiveRenderer;
  /** 当前源是否已确认 WebGPU 就绪（error/unsupported/ready 非 webgpu 置假；loading/static 保持）。 */
  webgpuConfirmed: boolean;
};

/** 读取自定义元素当前渲染状态与后端：仅 state=ready 时信任 data-renderer / stats.renderer。 */
function readElementRenderState(element: HTMLElement | null): {
  state: string | undefined;
  renderer: string | undefined;
} {
  if (!element) return { state: undefined, renderer: undefined };
  const statsRenderer = (element as HTMLElement & ActiveRendererStats).stats
    ?.renderer;
  return {
    state: element.dataset.state,
    renderer: element.dataset.renderer ?? statsRenderer,
  };
}

/**
 * 跟踪 `<img-auto-parallax>` 的实际渲染后端：
 * - 初始 static；parallax-ready 时读取 state=ready + data-renderer（webgpu/webgl）；
 * - parallax-error / unsupported / webgl / 无 navigator.gpu 时回落 static；
 * - 组件静默转入 static/loading（#hibernate、disabled 不发事件）由 MutationObserver
 *   持续观察 data-state / data-renderer 捕获，state !== ready 即视为 static；
 * - activeRenderer 与当前 src/depthSrc 键绑定：源变化在当次渲染立即回退 static，
 *   不等被动 effect，避免一帧旧 webgpu 非 image 层导致照片空白；
 * - webgpuConfirmed 为该源的粘性确认：ready+webgpu 置真，error/unsupported/ready 非 webgpu
 *   置假，loading/static 保持。叠层据此切换，休眠/重载期间不会在单层与叠层间抖动。
 */
export function useParallaxActiveRenderer({
  active,
  src,
  depthSrc,
}: {
  active: boolean;
  src: string;
  depthSrc?: string | null;
}): {
  ref: (element: HTMLElement | null) => void;
  activeRenderer: ParallaxActiveRenderer;
  webgpuConfirmed: boolean;
} {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const sourceKey = `${src}\u0000${depthSrc ?? ""}`;
  const [tracked, setTracked] = useState<TrackedRenderer>({
    key: sourceKey,
    renderer: "static",
    webgpuConfirmed: false,
  });
  const ref = useCallback((node: HTMLElement | null) => setElement(node), []);

  const matches = active && tracked.key === sourceKey;
  const activeRenderer: ParallaxActiveRenderer = matches
    ? tracked.renderer
    : "static";
  const webgpuConfirmed = matches && tracked.webgpuConfirmed;

  useEffect(() => {
    const update = (
      state: string | undefined,
      renderer: string | undefined,
    ) => {
      setTracked((current) => {
        const sameKey = current.key === sourceKey;
        const nextRenderer = parallaxActiveRenderer(state, renderer);
        let nextConfirmed = sameKey ? current.webgpuConfirmed : false;
        if (state === "ready") {
          nextConfirmed = nextRenderer === "webgpu";
        } else if (state === "error" || state === "unsupported") {
          nextConfirmed = false;
        }
        if (
          sameKey &&
          current.renderer === nextRenderer &&
          current.webgpuConfirmed === nextConfirmed
        ) {
          return current;
        }
        return {
          key: sourceKey,
          renderer: nextRenderer,
          webgpuConfirmed: nextConfirmed,
        };
      });
    };
    if (!active || !element) {
      setTracked((current) =>
        current.key === sourceKey &&
        current.renderer === "static" &&
        !current.webgpuConfirmed
          ? current
          : { key: sourceKey, renderer: "static", webgpuConfirmed: false },
      );
      return;
    }
    const sync = () => {
      const { state, renderer } = readElementRenderState(element);
      update(state, renderer);
    };
    const handleReady = () => sync();
    const handleError = () =>
      setTracked({
        key: sourceKey,
        renderer: "static",
        webgpuConfirmed: false,
      });
    const observer = new MutationObserver(sync);
    observer.observe(element, {
      attributes: true,
      attributeFilter: ["data-state", "data-renderer"],
    });
    element.addEventListener("parallax-ready", handleReady);
    element.addEventListener("parallax-error", handleError);
    sync();
    return () => {
      observer.disconnect();
      element.removeEventListener("parallax-ready", handleReady);
      element.removeEventListener("parallax-error", handleError);
    };
  }, [active, element, sourceKey]);

  return { ref, activeRenderer, webgpuConfirmed };
}
