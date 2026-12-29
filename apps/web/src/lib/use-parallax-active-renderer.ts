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
};

/** 读取自定义元素当前实际渲染后端：仅 state=ready 时取 data-renderer / stats.renderer。 */
function readElementActiveRenderer(
  element: HTMLElement | null,
): ParallaxActiveRenderer {
  if (!element) return "static";
  const statsRenderer = (element as HTMLElement & ActiveRendererStats).stats
    ?.renderer;
  return parallaxActiveRenderer(
    element.dataset.state,
    element.dataset.renderer ?? statsRenderer,
  );
}

/**
 * 跟踪 `<img-auto-parallax>` 的实际渲染后端：
 * - 初始 static；parallax-ready 时读取 state=ready + data-renderer（webgpu/webgl）；
 * - parallax-error / unsupported / webgl / 无 navigator.gpu 时回落 static；
 * - 组件静默转入 static/loading（#hibernate、disabled 不发事件）由 MutationObserver
 *   持续观察 data-state / data-renderer 捕获，state !== ready 即视为 static；
 * - activeRenderer 与当前 src/depthSrc 键绑定：源变化在当次渲染立即回退 static，
 *   不等被动 effect，避免一帧旧 webgpu 非 image 层导致照片空白。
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
} {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const sourceKey = `${src}\u0000${depthSrc ?? ""}`;
  const [tracked, setTracked] = useState<TrackedRenderer>({
    key: sourceKey,
    renderer: "static",
  });
  const ref = useCallback((node: HTMLElement | null) => setElement(node), []);

  const activeRenderer =
    active && tracked.key === sourceKey ? tracked.renderer : "static";

  useEffect(() => {
    const setRenderer = (next: ParallaxActiveRenderer) => {
      setTracked((current) =>
        current.key === sourceKey && current.renderer === next
          ? current
          : { key: sourceKey, renderer: next },
      );
    };
    if (!active || !element) {
      setRenderer("static");
      return;
    }
    const sync = () => setRenderer(readElementActiveRenderer(element));
    const handleReady = () => sync();
    const handleError = () => setRenderer("static");
    const observer = new MutationObserver(sync);
    observer.observe(element, {
      attributes: true,
      attributeFilter: ["data-state", "data-renderer"],
    });
    element.addEventListener("parallax-ready", handleReady);
    element.addEventListener("parallax-error", handleError);
    setRenderer("static");
    sync();
    return () => {
      observer.disconnect();
      element.removeEventListener("parallax-ready", handleReady);
      element.removeEventListener("parallax-error", handleError);
    };
  }, [active, element, sourceKey]);

  return { ref, activeRenderer };
}
