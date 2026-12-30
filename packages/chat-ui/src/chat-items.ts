import type { ChatMessageView, ChatSenderKind } from "@photo/shared";

/** 当前身份（用于判断消息是否「自己的」：靠右显示）。 */
export interface ChatSelfIdentity {
  senderKind: ChatSenderKind;
  senderKey: string;
}

export type ChatRenderItem =
  | { kind: "date"; key: string; dateKey: string; label: string }
  | { kind: "recalled"; key: string; id: string }
  | { kind: "message"; key: string; message: ChatMessageView; own: boolean };

export function isOwnMessage(
  message: ChatMessageView,
  self: ChatSelfIdentity | null,
): boolean {
  return (
    self !== null &&
    message.senderKind === self.senderKind &&
    message.senderKey === self.senderKey
  );
}

export function dateKeyOf(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatChatDate(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export function formatChatTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/**
 * 把升序消息列表转换成渲染项：跨天插入日期 Marker；已撤回消息渲染为 Marker 行（不显示气泡与正文）。
 */
export function buildChatItems(
  messages: readonly ChatMessageView[],
  self: ChatSelfIdentity | null,
): ChatRenderItem[] {
  const items: ChatRenderItem[] = [];
  let lastDateKey: string | null = null;
  for (const message of messages) {
    const createdAt = new Date(message.createdAt);
    if (!Number.isNaN(createdAt.getTime())) {
      const dateKey = dateKeyOf(createdAt);
      if (dateKey !== lastDateKey) {
        items.push({
          kind: "date",
          key: `date-${dateKey}`,
          dateKey,
          label: formatChatDate(createdAt),
        });
        lastDateKey = dateKey;
      }
    }
    if (message.deleted) {
      items.push({
        kind: "recalled",
        key: `recalled-${message.id}`,
        id: message.id,
      });
    } else {
      items.push({
        kind: "message",
        key: `msg-${message.id}`,
        message,
        own: isOwnMessage(message, self),
      });
    }
  }
  return items;
}

/**
 * 合并历史/增量消息：按 id 去重（后到的覆盖先到的，如 deleted 更新），按 createdAt 升序（同时间按 id）。
 */
export function mergeChatMessages(
  existing: readonly ChatMessageView[],
  incoming: readonly ChatMessageView[],
): ChatMessageView[] {
  const map = new Map<string, ChatMessageView>();
  for (const message of existing) {
    map.set(message.id, message);
  }
  for (const message of incoming) {
    map.set(message.id, message);
  }
  return [...map.values()].sort((a, b) => {
    const diff =
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (diff !== 0) {
      return diff;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
