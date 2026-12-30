import {
  CHAT_BOT_MENTION,
  type ChatMessageView,
  type ChatSenderKind,
} from "@photo/shared";

/** 当前身份（用于判断消息是否「自己的」：靠右显示）。 */
export interface ChatSelfIdentity {
  senderKind: ChatSenderKind;
  senderKey: string;
}

export type ChatRenderItem =
  | { kind: "date"; key: string; dateKey: string; label: string }
  | { kind: "recalled"; key: string; id: string }
  | {
      kind: "message";
      key: string;
      message: ChatMessageView;
      own: boolean;
      /** 是否客服（bot）消息：非 own、左对齐、名字「客服」+ 机器人图标。 */
      fromBot: boolean;
    };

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

/** 是否为房间客服（bot）消息（JIANGLIUER-570）。 */
export function isBotMessage(message: ChatMessageView): boolean {
  return message.senderKind === "bot";
}

/**
 * 自己刚发出的消息是否应触发本地「客服正在输入…」占位（JIANGLIUER-570）：
 * 仅自己的（非 bot）消息且正文含 @客服 触发词。
 */
export function shouldStartBotTyping(
  message: ChatMessageView,
  self: ChatSelfIdentity | null,
): boolean {
  return (
    !isBotMessage(message) &&
    isOwnMessage(message, self) &&
    message.content.includes(CHAT_BOT_MENTION)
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
        fromBot: isBotMessage(message),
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
