import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from "@nestjs/common";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ConfigService } from "@nestjs/config";
import {
  CHAT_BOT_ANSWER_MAX_LENGTH,
  CHAT_BOT_DEFAULT_DAILY_LIMIT,
  CHAT_BOT_NAME,
  CHAT_ROOMS,
  type ChatBotErrorCode,
  type ChatBotSettings,
  type ChatBotSettingsInput,
  type ChatMessageView,
  type ChatRoom,
  type ChatSenderKind,
  normalizeChatContent,
  parseBotTrigger,
} from "@photo/shared";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ChatService } from "./chat.service.js";
import { ChatBotLimiter } from "./chat-bot-limiter.js";
import {
  DifyChatClient,
  type DifyChatOutcome,
  type DifyChatSendInput,
} from "./dify-chat.client.js";

/** 客服不可用时只发给触发者的可读文案（配合 BOT_* 错误码）。 */
export const CHAT_BOT_MESSAGES = {
  disabled: "客服暂未开启",
  dailyLimit: "客服今日回复已达上限，请明天再试",
  busy: "客服正在回复你的上一条问题，请稍等",
  badTrigger: "在 @客服 后面写下问题",
  unavailable: "客服暂时无法回复，请稍后再试",
} as const;

export const DEFAULT_DIFY_SERVICE_API_BASE =
  "https://dify.jiangliuer.online/v1";

const API_KEY_ENV_NAMES: Record<ChatRoom, string> = {
  public: "DIFY_FRONT_CHAT_API_KEY",
  admin: "DIFY_ADMIN_CHAT_API_KEY",
};

/** 触发客服的用户消息（由 ChatGateway 在消息落库+广播后传入）。 */
export interface ChatBotTriggerInput {
  room: ChatRoom;
  senderKind: ChatSenderKind;
  senderKey: string;
  senderName: string;
  /** 后台房间登录名（chatflow 隐藏 input username）；公开房间访客无。 */
  username?: string;
  /** 触发者连接 IP（前台 per-IP 触发限流用）。 */
  ip: string;
  /** 已规范化的消息正文。 */
  content: string;
}

/** 客服结果回调：成功落库后 onReply 广播给房间；任何失败只 onError 给触发者。 */
export interface ChatBotReplyCallbacks {
  onReply: (message: ChatMessageView) => void;
  onError: (code: ChatBotErrorCode, message: string) => void;
}

/**
 * 聊天室「常在客服」（JIANGLIUER-570）：Dify Service API 后端集成。
 * 触发判定（@客服，仅 guest/user 消息）→ 开关 → 每日上限（当日 bot 消息数跨房间合计）→
 * 单主体限流（前台 3/min、后台 10/min）→ 前台 per-IP 6/min → 同主体并发锁（BOT_BUSY）→
 * 会话映射 → 调 Dify（30s 超时；conversation_completed 400 清映射重试一次）。
 * 成功以 senderKind=bot / senderName=客服 落库并回调广播；失败只对触发者回调 error，不落库不广播。
 */
@Injectable()
export class ChatBotService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ChatBotService.name);
  private readonly limiter = new ChatBotLimiter();
  private readonly inFlight = new Set<string>();
  private readonly warnedRooms = new Set<ChatRoom>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly chat: ChatService,
  ) {}

  onApplicationBootstrap(): void {
    for (const room of CHAT_ROOMS) {
      if (!this.apiKeyFor(room)) {
        this.warnMissingKey(room);
      }
    }
  }

  /** 当前客服设置（SiteSetting 未初始化时返回默认值：开启、每日 200）。 */
  async getSettings(): Promise<ChatBotSettings> {
    const row = await this.prisma.siteSetting.findUnique({
      where: { id: "singleton" },
      select: { chatBotEnabled: true, chatBotDailyLimit: true },
    });
    return {
      enabled: row?.chatBotEnabled ?? true,
      dailyLimit: row?.chatBotDailyLimit ?? CHAT_BOT_DEFAULT_DAILY_LIMIT,
    };
  }

  /** 超管保存客服设置（开关 + 每日上限）。 */
  async updateSettings(input: ChatBotSettingsInput): Promise<ChatBotSettings> {
    const row = await this.prisma.siteSetting.upsert({
      where: { id: "singleton" },
      update: {
        chatBotEnabled: input.enabled,
        chatBotDailyLimit: input.dailyLimit,
      },
      create: {
        id: "singleton",
        chatBotEnabled: input.enabled,
        chatBotDailyLimit: input.dailyLimit,
      },
      select: { chatBotEnabled: true, chatBotDailyLimit: true },
    });
    return { enabled: row.chatBotEnabled, dailyLimit: row.chatBotDailyLimit };
  }

  /**
   * 处理一条可能触发客服的用户消息（gateway 落库+广播后异步 fire-and-forget 调用）。
   * 内部捕获所有异常（不向外抛出）；now 为测试注入时钟。
   */
  async handleTrigger(
    input: ChatBotTriggerInput,
    callbacks: ChatBotReplyCallbacks,
    now = Date.now(),
  ): Promise<void> {
    // bot 消息不触发（双保险；网关只对 guest/user 消息调用）。
    if (input.senderKind !== "guest" && input.senderKind !== "user") {
      return;
    }
    const trigger = parseBotTrigger(input.content);
    if (!trigger.triggered) {
      return;
    }
    try {
      await this.processTrigger(input, trigger.query, callbacks, now);
    } catch (error: unknown) {
      this.logger.error(
        `客服处理失败（${input.room}）：${error instanceof Error ? error.message : String(error)}`,
      );
      callbacks.onError("BOT_UNAVAILABLE", CHAT_BOT_MESSAGES.unavailable);
    }
  }

  private async processTrigger(
    input: ChatBotTriggerInput,
    query: string,
    callbacks: ChatBotReplyCallbacks,
    now: number,
  ): Promise<void> {
    if (query.length === 0) {
      callbacks.onError("BOT_BAD_TRIGGER", CHAT_BOT_MESSAGES.badTrigger);
      return;
    }
    const room = input.room;
    const settings = await this.getSettings();
    if (!settings.enabled || !this.apiKeyFor(room)) {
      if (!this.apiKeyFor(room)) {
        this.warnMissingKey(room);
      }
      callbacks.onError("BOT_DISABLED", CHAT_BOT_MESSAGES.disabled);
      return;
    }
    const dayStart = startOfLocalDay(new Date(now));
    const usedToday = await this.chat.countBotMessagesSince(dayStart);
    if (usedToday >= settings.dailyLimit) {
      callbacks.onError("BOT_LIMITED", CHAT_BOT_MESSAGES.dailyLimit);
      return;
    }
    const principalKey = `${input.senderKind}:${input.senderKey}`;
    const limitInput = { room, principalKey, ip: input.ip };
    const rejection = this.limiter.check(limitInput, now);
    if (rejection) {
      callbacks.onError(rejection.code, rejection.message);
      return;
    }
    const lockKey = `${room}:${principalKey}`;
    if (this.inFlight.has(lockKey)) {
      callbacks.onError("BOT_BUSY", CHAT_BOT_MESSAGES.busy);
      return;
    }
    // 校验全部通过：同步占锁 + 记录限流额度（其间无 await，单线程下原子）。
    this.inFlight.add(lockKey);
    this.limiter.record(limitInput, now);
    try {
      await this.reply(input, query, principalKey, callbacks);
    } finally {
      this.inFlight.delete(lockKey);
    }
  }

  private async reply(
    input: ChatBotTriggerInput,
    query: string,
    principalKey: string,
    callbacks: ChatBotReplyCallbacks,
  ): Promise<void> {
    const room = input.room;
    const inputs: Record<string, string> = { nickname: input.senderName };
    if (input.senderKind === "user" && input.username) {
      inputs.username = input.username;
    }
    const baseRequest: DifyChatSendInput = {
      query,
      user: principalKey,
      inputs,
    };

    const mapping = await this.prisma.chatBotConversation.findUnique({
      where: { room_principalKey: { room, principalKey } },
    });
    let outcome: DifyChatOutcome = await this.callDify(room, {
      ...baseRequest,
      ...(mapping ? { conversationId: mapping.conversationId } : {}),
    });
    if (
      !outcome.ok &&
      outcome.code === "CONVERSATION_COMPLETED" &&
      mapping !== null
    ) {
      // Dify 会话已结束/过期：清映射，不带 conversation_id 重试一次。
      await this.prisma.chatBotConversation.deleteMany({
        where: { room, principalKey },
      });
      outcome = await this.callDify(room, baseRequest);
    }
    if (!outcome.ok) {
      this.logger.warn(
        `客服调用 Dify 失败（${room}）：${describeOutcome(outcome)}`,
      );
      callbacks.onError("BOT_UNAVAILABLE", CHAT_BOT_MESSAGES.unavailable);
      return;
    }
    const answer = truncateAnswer(outcome.answer);
    if (answer.length === 0) {
      this.logger.warn(`客服 Dify 返回空回答（${room}）`);
      callbacks.onError("BOT_UNAVAILABLE", CHAT_BOT_MESSAGES.unavailable);
      return;
    }
    if (outcome.conversationId) {
      const conversationId = outcome.conversationId;
      await this.prisma.chatBotConversation
        .upsert({
          where: { room_principalKey: { room, principalKey } },
          update: { conversationId },
          create: { room, principalKey, conversationId },
        })
        .catch((error: unknown) => {
          this.logger.warn(
            `客服会话映射写入失败（${room}）：${error instanceof Error ? error.message : String(error)}`,
          );
        });
    }
    const saved = await this.chat.createMessage({
      room,
      senderKind: "bot",
      guestId: null,
      userId: null,
      senderName: CHAT_BOT_NAME,
      content: answer,
    });
    callbacks.onReply(saved);
  }

  /** 调 Dify（受保护方法，单测可覆盖注入假客户端）。 */
  protected callDify(
    room: ChatRoom,
    input: DifyChatSendInput,
  ): Promise<DifyChatOutcome> {
    const apiKey = this.apiKeyFor(room);
    if (!apiKey) {
      return Promise.resolve({
        ok: false,
        code: "HTTP_ERROR",
        detail: "missing api key",
      });
    }
    const client = new DifyChatClient({
      baseUrl: this.difyBaseUrl(),
      apiKey,
    });
    return client.sendChat(input);
  }

  private difyBaseUrl(): string {
    const configured = this.config.get<string>("DIFY_SERVICE_API_BASE")?.trim();
    return configured && configured.length > 0
      ? configured
      : DEFAULT_DIFY_SERVICE_API_BASE;
  }

  private apiKeyFor(room: ChatRoom): string | undefined {
    const raw = this.config.get<string>(API_KEY_ENV_NAMES[room])?.trim();
    return raw && raw.length > 0 ? raw : undefined;
  }

  private warnMissingKey(room: ChatRoom): void {
    if (this.warnedRooms.has(room)) {
      return;
    }
    this.warnedRooms.add(room);
    this.logger.warn(
      `聊天室客服未配置 ${API_KEY_ENV_NAMES[room]}，${room} 房间客服已禁用`,
    );
  }
}

/** 本地时区当日 0 点（每日上限按「当日」统计）。 */
function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** 规范化 + 去首尾空白 + 按 Unicode 码点截断到 ≤ CHAT_BOT_ANSWER_MAX_LENGTH。 */
export function truncateAnswer(raw: string): string {
  const normalized = normalizeChatContent(raw);
  const codePoints = [...normalized];
  if (codePoints.length <= CHAT_BOT_ANSWER_MAX_LENGTH) {
    return normalized;
  }
  return codePoints.slice(0, CHAT_BOT_ANSWER_MAX_LENGTH).join("").trimEnd();
}

function describeOutcome(outcome: DifyChatOutcome): string {
  if (outcome.ok) {
    return "ok";
  }
  if (outcome.code === "CONVERSATION_COMPLETED") {
    return outcome.code;
  }
  const parts: string[] = [outcome.code];
  if (outcome.status !== undefined) {
    parts.push(`status=${outcome.status}`);
  }
  if (outcome.detail) {
    parts.push(outcome.detail);
  }
  return parts.join(" ");
}
