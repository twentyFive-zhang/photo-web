"use client";

import { ChatWidget } from "@photo/chat-ui";

// 与 src/lib/fetch-api.ts 相同的 API 基地址；生产可由 NEXT_PUBLIC_API_URL 覆盖
const apiBase = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

/** 前台公开聊天室：每页右下角悬浮气泡（ADR 0009 同款交互）。 */
export function SiteChatWidget() {
  return <ChatWidget apiBase={apiBase} position="bottom-right" room="public" />;
}
