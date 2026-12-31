/**
 * 聊天室移动端底部 Drawer（JIANGLIUER-579）：
 * ≤640px（与 Dify embed 的 `window.innerWidth <= 640` 判断一致）时聊天面板改为底部抽屉；
 * 断点、抽屉高度与背景滚动锁抽成纯函数/常量，便于单测。
 */

/** 移动端断点（px，含边界）：与 embed.min.js / index.css 的 640px 保持一致。 */
export const CHAT_MOBILE_MAX_WIDTH_PX = 640;

/** 移动端媒体查询：组件用 `window.matchMedia` 订阅它（SSR 首帧按桌面处理）。 */
export const CHAT_MOBILE_MEDIA_QUERY = `(max-width: ${CHAT_MOBILE_MAX_WIDTH_PX}px)`;

/** 移动端抽屉面板高度：视口 85% 与 640px 取小（与 Dify 抽屉一致）。 */
export const CHAT_DRAWER_HEIGHT = "min(85dvh, 640px)";

/** 视口宽度是否走移动端抽屉布局（边界 640px 含）。 */
export function isMobileChatWidth(width: number): boolean {
  return Number.isFinite(width) && width <= CHAT_MOBILE_MAX_WIDTH_PX;
}

export interface ScrollLockTarget {
  style: { overflow: string };
}

/** 锁住页面滚动，返回严格恢复进入前原值的清理函数（与 admin lockPageScroll 语义一致）。 */
export function lockChatBackgroundScroll(
  html: ScrollLockTarget,
  body: ScrollLockTarget,
): () => void {
  const htmlOverflow = html.style.overflow;
  const bodyOverflow = body.style.overflow;
  html.style.overflow = "hidden";
  body.style.overflow = "hidden";
  return () => {
    html.style.overflow = htmlOverflow;
    body.style.overflow = bodyOverflow;
  };
}
