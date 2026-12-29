import { useEffect } from "react";
import {
  createBrowserDifyChatDom,
  createDifyChatController,
} from "./dify-chat";

// 模块级单例：同一页面生命周期内跨 AdminShell 重挂载（SPA 路由切换）复用，
// 保证不重复注入脚本；登出由 cleanupDifyChatWidget 统一清理。
const controller = createDifyChatController(
  {
    VITE_DIFY_BASE_URL: import.meta.env.VITE_DIFY_BASE_URL,
    VITE_DIFY_WEBAPP_TOKEN: import.meta.env.VITE_DIFY_WEBAPP_TOKEN,
  },
  createBrowserDifyChatDom(),
);

/**
 * 租户后台全局悬浮 Dify 聊天助手（ADR 0009）：传入当前登录用户名（小写租户名，
 * 超管为 admin）即注入，空/未登录不加载。
 *
 * 有意不在 effect 里返回清理函数：AdminShell 随每个页面组件重挂载，
 * 路由切换时若清理再注入会重复插脚本；清理改为登出时显式调用
 * `cleanupDifyChatWidget()`（以及 username 变为空时），StrictMode 双挂载
 * 第二次 mount 因用户名相同直接幂等返回。
 */
export function useDifyChatWidget(username: string | null | undefined): void {
  const normalized = username?.trim() ?? "";
  useEffect(() => {
    if (!normalized) {
      controller.cleanup();
      return;
    }
    controller.mount(normalized);
  }, [normalized]);
}

/** 清理气泡 DOM、注入的 <style>、脚本标签与 window.difyChatbotConfig。 */
export function cleanupDifyChatWidget(): void {
  controller.cleanup();
}
