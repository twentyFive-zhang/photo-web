"use client";

import type { ParallaxActiveRenderer } from "@photo/shared";
import { parallaxActiveRenderer } from "@photo/shared";
import { useCallback, useEffect, useState } from "react";

type ActiveRendererStats = {
  stats?: { renderer?: string };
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
 * 初始 static；parallax-ready 时读取 state=ready + data-renderer（webgpu/webgl）；
 * parallax-error / unsupported / webgl / 无 navigator.gpu 时保持或回落 static。
 * 返回的 ref 供自定义元素使用；src/depthSrc 变化时重新订阅并重置为 static。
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
  const [activeRenderer, setActiveRenderer] =
    useState<ParallaxActiveRenderer>("static");
  const ref = useCallback((node: HTMLElement | null) => setElement(node), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: src/depthSrc 变化时元素会重新估计深度，需重置并重读状态
  useEffect(() => {
    if (!active || !element) {
      setActiveRenderer("static");
      return;
    }
    const sync = () => setActiveRenderer(readElementActiveRenderer(element));
    const handleReady = () => sync();
    const handleError = () => setActiveRenderer("static");
    element.addEventListener("parallax-ready", handleReady);
    element.addEventListener("parallax-error", handleError);
    setActiveRenderer("static");
    sync();
    return () => {
      element.removeEventListener("parallax-ready", handleReady);
      element.removeEventListener("parallax-error", handleError);
    };
  }, [active, element, src, depthSrc]);

  return { ref, activeRenderer };
}
