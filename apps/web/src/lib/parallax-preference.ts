"use client";

import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "photo:parallax-effect";

export interface ParallaxEffectPreference {
  effectEnabled: boolean;
  /** 首个 effect 读完 localStorage 后为 true；之前按静态图渲染，避免首帧闪动与 hydration mismatch。 */
  ready: boolean;
  setEffectEnabled: (enabled: boolean) => void;
}

/**
 * 访客视差效果偏好（全局共享）：默认开启，持久化到 localStorage。
 * 读取放在 effect 里，避免 SSR 与客户端首帧不一致导致 hydration mismatch。
 */
export function useParallaxEffectPreference(): ParallaxEffectPreference {
  const [enabled, setEnabled] = useState(true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === "on") {
        setEnabled(true);
      } else if (stored === "off") {
        setEnabled(false);
      }
    } catch {
      // localStorage 不可用时保持内存状态
    }
    setReady(true);
  }, []);

  const setEffectEnabled = useCallback((value: boolean) => {
    setEnabled(value);
    try {
      window.localStorage.setItem(STORAGE_KEY, value ? "on" : "off");
    } catch {
      // localStorage 不可用时仅更新内存状态
    }
  }, []);

  return { effectEnabled: enabled, ready, setEffectEnabled };
}
