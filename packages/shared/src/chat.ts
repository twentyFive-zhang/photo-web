import { z } from "zod";
import { NICKNAME_MAX_LENGTH } from "./auth.js";

/** 聊天室固定房间（v1）：前台公开房间 / 后台登录房间。schema 留 room 字段便于以后扩展。 */
export const CHAT_ROOMS = ["public", "admin"] as const;
export const chatRoomSchema = z.enum(CHAT_ROOMS);
export type ChatRoom = z.infer<typeof chatRoomSchema>;

export const CHAT_ROOM_LABELS: Record<ChatRoom, string> = {
  public: "公共聊天室",
  admin: "后台聊天室",
};

/** WebSocket 挂载路径（与 HTTP 全局前缀 /api 一致）。 */
export const CHAT_WS_PATH = "/api/chat/ws";

/** 单条消息最大长度（按 Unicode 码点计数：1 个中文 / emoji = 1 个字）。 */
export const CHAT_MESSAGE_MAX_LENGTH = 500;

/** 历史消息分页：默认/最大每页条数。 */
export const CHAT_HISTORY_PAGE_SIZE = 50;
export const CHAT_HISTORY_MAX_PAGE_SIZE = 100;

/** 断线补拉上限：超过则该次重连退化为拉最新一页。 */
export const CHAT_CATCHUP_MAX_MESSAGES = 500;

/** 心跳：服务端每 30s 发 ping，超时未响应（或任何消息）则断开。 */
export const CHAT_HEARTBEAT_INTERVAL_MS = 30_000;
export const CHAT_HEARTBEAT_TIMEOUT_MS = 60_000;

/** 消息保留天数（默认 30 天，每日清理；可由 CHAT_RETENTION_DAYS 覆盖）。 */
export const CHAT_RETENTION_DAYS = 30;

/** 防滥用硬规则：单身份 1 条/秒且 20 条/分；单 IP 60 条/分；重复内容拦截窗口 5 分钟。 */
export const CHAT_MIN_SEND_INTERVAL_MS = 1_000;
export const CHAT_MAX_MESSAGES_PER_MINUTE = 20;
export const CHAT_MAX_MESSAGES_PER_IP_PER_MINUTE = 60;
export const CHAT_DUPLICATE_WINDOW_MS = 5 * 60 * 1000;

/** 聊天室「常在客服」（JIANGLIUER-570）：bot 成员显示名与触发词。 */
export const CHAT_BOT_NAME = "客服";
export const CHAT_BOT_MENTION = "@客服";

/** 客服触发限流：前台单访客 3 次/分 + 前台 per-IP 6 次/分；后台单用户 10 次/分。 */
export const CHAT_BOT_FRONT_RATE_LIMIT_PER_MINUTE = 3;
export const CHAT_BOT_ADMIN_RATE_LIMIT_PER_MINUTE = 10;
export const CHAT_BOT_FRONT_IP_RATE_LIMIT_PER_MINUTE = 6;

/** 全站每日客服回复上限默认值（按当日 bot 消息数跨房间合计）与可配上限。 */
export const CHAT_BOT_DEFAULT_DAILY_LIMIT = 200;
export const CHAT_BOT_DAILY_LIMIT_MAX = 100_000;

/** 客服回答最大长度（超过截断，按 Unicode 码点计）与单次 Dify 请求超时（30s）。 */
export const CHAT_BOT_ANSWER_MAX_LENGTH = 4_000;
export const CHAT_BOT_TIMEOUT_MS = 30_000;

/** 触发者本地「客服正在输入…」占位的最长展示时间（超时自动消失）。 */
export const CHAT_BOT_TYPING_TIMEOUT_MS = 35_000;

/** WebSocket 关闭码：鉴权失败 / 被封禁（客户端据此不再重连）。 */
export const CHAT_CLOSE_UNAUTHORIZED = 4401;
export const CHAT_CLOSE_FORBIDDEN = 4403;
export const CHAT_FATAL_CLOSE_CODES: readonly number[] = [
  CHAT_CLOSE_UNAUTHORIZED,
  CHAT_CLOSE_FORBIDDEN,
];

/** 访客标识：客户端生成的 UUID（localStorage 持久化）；封禁/限速以 guestId 为准。 */
export const CHAT_GUEST_ID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const chatGuestIdSchema = z
  .string()
  .regex(CHAT_GUEST_ID_REGEX, "访客标识格式不正确");

/** 聊天显示名黑名单（与昵称规范一致）：控制/零宽/双向/不可见填充字符。 */
const CHAT_NAME_FORBIDDEN_PATTERN =
  /[\p{C}\u061C\u202A-\u202E\u2066-\u2069\u115F\u1160\u2800\u3164\uFFA0]/u;
/** 至少含一个可见基础字符（排除纯组合符号/空白）。 */
const CHAT_NAME_VISIBLE_PATTERN = /[^\p{M}\p{Z}\p{C}]/u;

/** 访客昵称规范化：NFC + 去首尾空白。 */
export function normalizeChatNickname(raw: string): string {
  return raw.normalize("NFC").trim();
}

/**
 * 校验已规范化访客昵称：沿用 nicknameSchema 风格（1–20 码点、去控制/零宽字符），
 * 但必填（空串拒绝）；聊天昵称非登录身份，不沿用 admin 保留名限制。
 */
export function validateChatNickname(normalized: string): string | null {
  if (normalized.length === 0) {
    return "请输入昵称";
  }
  if (CHAT_NAME_FORBIDDEN_PATTERN.test(normalized)) {
    return "昵称不能包含控制字符、零宽字符、双向控制字符或不可见填充字符";
  }
  if (!CHAT_NAME_VISIBLE_PATTERN.test(normalized)) {
    return "昵称至少需要包含一个可见字符";
  }
  if ([...normalized].length > NICKNAME_MAX_LENGTH) {
    return `昵称最长 ${NICKNAME_MAX_LENGTH} 个字`;
  }
  return null;
}

export const chatNicknameSchema = z
  .string()
  .transform(normalizeChatNickname)
  .superRefine((value, ctx) => {
    const message = validateChatNickname(value);
    if (message) {
      ctx.addIssue({ code: "custom", message });
    }
  });

/** 消息正文规范化：NFC、\r\n / \r → \n、去首尾空白（保留内部换行与 emoji）。 */
export function normalizeChatContent(raw: string): string {
  return raw.normalize("NFC").replace(/\r\n?/g, "\n").trim();
}

/**
 * 校验已规范化消息正文：非空、≤500 码点、不含控制/零宽/双向/不可见填充字符
 * （允许换行 \n 与制表符 \t）、至少含一个可见字符。HTML 不剥除——前端以纯文本渲染转义。
 */
export function validateChatContent(normalized: string): string | null {
  if (normalized.length === 0) {
    return "消息不能为空";
  }
  if ([...normalized].length > CHAT_MESSAGE_MAX_LENGTH) {
    return `消息最长 ${CHAT_MESSAGE_MAX_LENGTH} 字`;
  }
  const withoutAllowed = normalized.replace(/[\n\t]/g, "");
  if (CHAT_NAME_FORBIDDEN_PATTERN.test(withoutAllowed)) {
    return "消息不能包含控制字符或不可见字符";
  }
  if (!CHAT_NAME_VISIBLE_PATTERN.test(normalized)) {
    return "消息至少需要包含一个可见字符";
  }
  return null;
}

/** 编辑框/发送前校验（服务端与前端共用）：返回规范化正文或错误文案。 */
export function validateChatContentInput(raw: string): {
  content: string;
  error: string | null;
} {
  const content = normalizeChatContent(raw);
  return { content, error: validateChatContent(content) };
}

/**
 * 消息发送者类型：guest 公开房间匿名访客 / user 后台房间已登录用户 /
 * bot 房间客服机器人（JIANGLIUER-570，displayName「客服」、senderKey "bot"）。
 */
export const chatSenderKindSchema = z.enum(["guest", "user", "bot"]);
export type ChatSenderKind = z.infer<typeof chatSenderKindSchema>;

export interface ChatBotTrigger {
  /** 正文是否包含 @客服 触发词。 */
  triggered: boolean;
  /** 第一个 `@客服` 之后的文本（去首尾空白）；未触发或空问题均为空串。 */
  query: string;
}

/**
 * 解析客服触发（JIANGLIUER-570）：消息含 `@客服` 才触发，取第一个 `@客服` 之后的文本作 query。
 * query 为空时调用方只对触发者报 `BOT_BAD_TRIGGER`（「在 @客服 后面写下问题」）。
 */
export function parseBotTrigger(content: string): ChatBotTrigger {
  const index = content.indexOf(CHAT_BOT_MENTION);
  if (index === -1) {
    return { triggered: false, query: "" };
  }
  return {
    triggered: true,
    query: content.slice(index + CHAT_BOT_MENTION.length).trim(),
  };
}

/**
 * 消息视图（广播/历史给客户端）：
 * - senderKey：发送者稳定标识（guest = guestId；user = userId），客户端据此判断自己的消息；
 * - 已撤回/被删除消息 content 为空串、deleted=true，客户端渲染为「已撤回」Marker 行。
 */
export const chatMessageSchema = z.object({
  id: z.string(),
  room: chatRoomSchema,
  senderKind: chatSenderKindSchema,
  senderKey: z.string(),
  senderName: z.string(),
  content: z.string(),
  createdAt: z.string(),
  deleted: z.boolean(),
});
export type ChatMessageView = z.infer<typeof chatMessageSchema>;

/** 客服相关错误码（JIANGLIUER-570）：只发给触发者（toast），不落库不广播。 */
export const CHAT_BOT_ERROR_CODES = [
  "BOT_DISABLED",
  "BOT_LIMITED",
  "BOT_UNAVAILABLE",
  "BOT_BAD_TRIGGER",
  "BOT_BUSY",
] as const;
export type ChatBotErrorCode = (typeof CHAT_BOT_ERROR_CODES)[number];

/** 协议错误码。 */
export const CHAT_ERROR_CODES = [
  "INVALID",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "BANNED",
  "RATE_LIMITED",
  "DUPLICATE",
  "SENSITIVE",
  "NOT_JOINED",
  "NOT_FOUND",
  ...CHAT_BOT_ERROR_CODES,
  "INTERNAL",
] as const;
export const chatErrorCodeSchema = z.enum(CHAT_ERROR_CODES);
export type ChatErrorCode = z.infer<typeof chatErrorCodeSchema>;

/** 是否为客服相关错误码（前端据此展示 toast）。 */
export function isChatBotErrorCode(code: string): code is ChatBotErrorCode {
  return (CHAT_BOT_ERROR_CODES as readonly string[]).includes(code);
}

/** 客户端 → 服务端协议（JSON）。 */
export const chatClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("join"),
    room: chatRoomSchema,
    /** 公开房间必填：访客标识。 */
    guestId: chatGuestIdSchema.optional(),
    /** 公开房间必填：访客昵称。 */
    nickname: chatNicknameSchema.optional(),
    /** 断线重连补拉：客户端已收到的最后一条消息 id。 */
    lastMessageId: z.string().min(1).max(64).optional(),
  }),
  z.object({
    type: z.literal("send"),
    content: z.string().max(5000),
    clientId: z.string().min(1).max(64).optional(),
  }),
  z.object({
    type: z.literal("history"),
    /** 拉取该消息 id 之前的更早消息（上滚分页）。 */
    before: z.string().min(1).max(64).optional(),
    limit: z.number().int().min(1).max(CHAT_HISTORY_MAX_PAGE_SIZE).optional(),
  }),
  z.object({ type: z.literal("ping"), t: z.number().optional() }),
  z.object({ type: z.literal("pong"), t: z.number().optional() }),
]);
export type ChatClientMessage = z.infer<typeof chatClientMessageSchema>;

/** 服务端 → 客户端协议（JSON）。 */
export const chatServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    room: chatRoomSchema,
    senderKind: chatSenderKindSchema,
    senderKey: z.string(),
    senderName: z.string(),
    canModerate: z.boolean(),
    online: z.number().int(),
    messages: z.array(chatMessageSchema),
    hasMore: z.boolean(),
    /** true = 断线补拉（messages 为 lastMessageId 之后的增量）；false = 最近一页初始历史。 */
    catchup: z.boolean(),
  }),
  z.object({ type: z.literal("msg"), message: chatMessageSchema }),
  z.object({ type: z.literal("deleted"), id: z.string() }),
  z.object({ type: z.literal("cleared"), room: chatRoomSchema }),
  z.object({
    type: z.literal("history"),
    messages: z.array(chatMessageSchema),
    hasMore: z.boolean(),
    /** 本页最早消息 id；客户端下次上滚分页传 before=nextBefore。没有更早消息为 null。 */
    nextBefore: z.string().nullable(),
  }),
  z.object({
    type: z.literal("presence"),
    room: chatRoomSchema,
    online: z.number().int(),
  }),
  z.object({ type: z.literal("ping"), t: z.number().optional() }),
  z.object({ type: z.literal("pong"), t: z.number().optional() }),
  z.object({
    type: z.literal("error"),
    code: chatErrorCodeSchema,
    message: z.string(),
  }),
]);
export type ChatServerMessage = z.infer<typeof chatServerMessageSchema>;

// ---------- 超管聊天管理（HTTP） ----------

/** 后台管理消息行（含删除审计与发送者标识）。 */
export const chatAdminMessageSchema = chatMessageSchema.extend({
  guestId: z.string().nullable(),
  userId: z.string().nullable(),
  deletedAt: z.string().nullable(),
  deletedBy: z.string().nullable(),
});
export type ChatAdminMessage = z.infer<typeof chatAdminMessageSchema>;

export const chatAdminMessagePageSchema = z.object({
  messages: z.array(chatAdminMessageSchema),
  hasMore: z.boolean(),
  nextBefore: z.string().nullable(),
});
export type ChatAdminMessagePage = z.infer<typeof chatAdminMessagePageSchema>;

export const chatAdminMessagesQuerySchema = z.object({
  room: chatRoomSchema.default("public"),
  before: z.string().min(1).max(64).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CHAT_HISTORY_MAX_PAGE_SIZE)
    .default(CHAT_HISTORY_PAGE_SIZE),
});
export type ChatAdminMessagesQuery = z.infer<
  typeof chatAdminMessagesQuerySchema
>;

/** 封禁访客（guestId 黑名单）。 */
export const chatBanSchema = z.object({
  guestId: z.string(),
  createdAt: z.string(),
});
export type ChatBan = z.infer<typeof chatBanSchema>;

export const chatBansSchema = z.array(chatBanSchema);

export const chatBanInputSchema = z.object({
  guestId: chatGuestIdSchema,
});
export type ChatBanInput = z.infer<typeof chatBanInputSchema>;

/** 敏感词表：默认空，超管在后台维护；命中拒发。 */
export const CHAT_BANNED_WORDS_MAX = 200;
export const CHAT_BANNED_WORD_MAX_LENGTH = 50;

export const chatBannedWordsSchema = z.object({
  words: z.array(z.string()),
});
export type ChatBannedWords = z.infer<typeof chatBannedWordsSchema>;

export const chatBannedWordsInputSchema = z.object({
  words: z
    .array(
      z
        .string()
        .trim()
        .min(1, "敏感词不能为空")
        .max(
          CHAT_BANNED_WORD_MAX_LENGTH,
          `敏感词最长 ${CHAT_BANNED_WORD_MAX_LENGTH} 字`,
        ),
    )
    .max(CHAT_BANNED_WORDS_MAX, `敏感词最多 ${CHAT_BANNED_WORDS_MAX} 个`),
});
export type ChatBannedWordsInput = z.infer<typeof chatBannedWordsInputSchema>;

/** 敏感词规范化：NFC + trim + 小写（匹配时忽略大小写）。 */
export function normalizeBannedWord(raw: string): string {
  return raw.normalize("NFC").trim().toLowerCase();
}

/** 正文是否命中敏感词表（忽略大小写子串匹配；空词表不命中）。 */
export function containsBannedWord(
  content: string,
  words: readonly string[],
): boolean {
  if (words.length === 0) {
    return false;
  }
  const haystack = content.toLowerCase();
  return words.some((word) => {
    const needle = normalizeBannedWord(word);
    return needle.length > 0 && haystack.includes(needle);
  });
}

// ---------- 聊天室「常在客服」设置（超管 HTTP） ----------

/** 客服设置：开关 + 全站每日回复上限（按当日 bot 消息数跨房间合计）。 */
export const chatBotSettingsSchema = z.object({
  enabled: z.boolean(),
  dailyLimit: z.number().int().min(1).max(CHAT_BOT_DAILY_LIMIT_MAX),
});
export type ChatBotSettings = z.infer<typeof chatBotSettingsSchema>;

/** 超管保存客服设置请求体。 */
export const chatBotSettingsInputSchema = z.object({
  enabled: z.boolean(),
  dailyLimit: z
    .number()
    .int()
    .min(1, "每日上限至少为 1")
    .max(CHAT_BOT_DAILY_LIMIT_MAX, `每日上限最多 ${CHAT_BOT_DAILY_LIMIT_MAX}`),
});
export type ChatBotSettingsInput = z.infer<typeof chatBotSettingsInputSchema>;
