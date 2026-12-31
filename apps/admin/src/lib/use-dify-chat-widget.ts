import { useEffect } from "react";
import {
  createBrowserDifyChatDom,
  createDifyChatController,
  installDifyMobileBackdropDismiss,
} from "./dify-chat";

// 模块级单例：同一页面生命周期内跨 AdminShell 重挂载（SPA 路由切换）复用，
// 保证不重复注入脚本；登出由登录页 effect 调用 cleanupDifyChatWidget 清理。
const controller = createDifyChatController(
  {
    VITE_DIFY_BASE_URL: import.meta.env.VITE_DIFY_BASE_URL,
    VITE_DIFY_WEBAPP_TOKEN: import.meta.env.VITE_DIFY_WEBAPP_TOKEN,
  },
  createBrowserDifyChatDom(),
);

/** 注入所需的当前登录用户信息（AuthUser 结构子集，nickname 兼容 JIANGLIUER-540 昵称字段）。 */
export interface DifyChatIdentity {
  username: string;
  nickname?: string | null;
}

/**
 * 租户后台全局悬浮 Dify 聊天助手（ADR 0009）：传入当前登录用户（小写租户名 +
 * 展示昵称，超管为 admin）即注入，空/未登录不加载。username 作稳定标识写入
 * inputs.username 与 systemVariables.user_id，nickname 取 user.nickname ||
 * user.username 写入 inputs.nickname（JIANGLIUER-540 昵称修订）。
 *
 * 有意不在 effect 里返回清理函数：AdminShell 随每个页面组件重挂载，
 * 路由切换时若清理再注入会重复插脚本；清理改为登录页在 user 为空时
 * 调用 `cleanupDifyChatWidget()`（以及 username 变为空时），StrictMode 双挂载
 * 第二次 mount 因用户名相同直接幂等返回。
 */
export function useDifyChatWidget(
  user: DifyChatIdentity | null | undefined,
): void {
  const username = user?.username?.trim() ?? "";
  const nickname = user?.nickname?.trim() || username;
  useEffect(() => {
    if (!username) {
      controller.cleanup();
      return;
    }
    controller.mount(username, nickname);
  }, [username, nickname]);

  // 移动端 Dify 抽屉（index.css 的 body::after 遮罩）点遮罩关闭（JIANGLIUER-579）。
  useEffect(() => installDifyMobileBackdropDismiss(window, document), []);
}

/** 清理气泡 DOM、注入的 <style>、脚本标签与 window.difyChatbotConfig。 */
export function cleanupDifyChatWidget(): void {
  controller.cleanup();
}
