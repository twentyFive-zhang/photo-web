"use client";

import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "photo:parallax-effect";

/**
 * 访客视差效果偏好（全局共享）：默认开启，持久化到 localStorage。
 * 读取放在 effect 里，避免 SSR 与客户端首帧不一致导致 hydration mismatch。
 */
export function useParallaxEffectPreference(): readonly [
  boolean,
  (enabled: boolean) => void,
] {
  const [enabled, setEnabled] = useState(true);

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
  }, []);

  const update = useCallback((value: boolean) => {
    setEnabled(value);
    try {
      window.localStorage.setItem(STORAGE_KEY, value ? "on" : "off");
    } catch {
      // localStorage 不可用时仅更新内存状态
    }
  }, []);

  return [enabled, update] as const;
}
