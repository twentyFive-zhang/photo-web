import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ConfigService } from "@nestjs/config";
import {
  CHAT_CATCHUP_MAX_MESSAGES,
  CHAT_HISTORY_PAGE_SIZE,
  CHAT_RETENTION_DAYS,
  type ChatAdminMessage,
  type ChatAdminMessagePage,
  type ChatBan,
  type ChatMessageView,
  type ChatRoom,
  type ChatSenderKind,
  containsBannedWord,
  normalizeBannedWord,
} from "@photo/shared";
import type { ChatMessage, Prisma } from "@prisma/client";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_SWEEP_INTERVAL_MS = DAY_MS;

export interface ChatMessageCreateInput {
  room: ChatRoom;
  senderKind: ChatSenderKind;
  guestId: string | null;
  userId: string | null;
  senderName: string;
  content: string;
}

export interface ChatHistoryPage {
  /** 按时间升序（最早在前）。 */
  messages: ChatMessageView[];
  hasMore: boolean;
  nextBefore: string | null;
}

interface CursorRow {
  id: string;
  room: string;
  createdAt: Date;
}

/** 消息行 → 客户端视图：已删除消息不下发正文（前端渲染「已撤回」Marker）。 */
export function toChatMessageView(row: ChatMessage): ChatMessageView {
  const deleted = row.deletedAt !== null;
  return {
    id: row.id,
    room: row.room as ChatRoom,
    senderKind: row.senderKind,
    senderKey:
      row.senderKind === "guest"
        ? (row.guestId ?? "")
        : row.senderKind === "user"
          ? (row.userId ?? "")
          : "bot",
    senderName: row.senderName,
    content: deleted ? "" : row.content,
    createdAt: row.createdAt.toISOString(),
    deleted,
  };
}

function toChatAdminMessage(row: ChatMessage): ChatAdminMessage {
  return {
    ...toChatMessageView(row),
    guestId: row.guestId,
    userId: row.userId,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    deletedBy: row.deletedBy,
  };
}

/**
 * 聊天数据层（JIANGLIUER-567）：
 * 消息读写与分页/断线补拉、软删/撤回/清空、封禁名单、敏感词表、保留期每日清理。
 * 在线态与实时广播由 ChatGateway 负责。
 */
@Injectable()
export class ChatService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ChatService.name);
  private retentionTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    this.startRetentionTimer();
    void this.cleanupExpired().catch((error: unknown) => {
      this.logger.warn(`聊天消息保留期清理失败：${errorMessage(error)}`);
    });
  }

  onModuleDestroy(): void {
    if (this.retentionTimer !== undefined) {
      clearInterval(this.retentionTimer);
      this.retentionTimer = undefined;
    }
  }

  private startRetentionTimer(): void {
    if (this.retentionTimer !== undefined) {
      return;
    }
    const timer = setInterval(() => {
      void this.cleanupExpired().catch((error: unknown) => {
        this.logger.warn(`聊天消息保留期清理失败：${errorMessage(error)}`);
      });
    }, RETENTION_SWEEP_INTERVAL_MS);
    timer.unref?.();
    this.retentionTimer = timer;
  }

  /** 保留期天数（CHAT_RETENTION_DAYS，默认 30）。 */
  retentionDays(): number {
    const configured = this.config.get<number>("CHAT_RETENTION_DAYS");
    return typeof configured === "number" && configured > 0
      ? configured
      : CHAT_RETENTION_DAYS;
  }

  /** 硬删超过保留期的消息（含已软删行）；返回删除条数。 */
  async cleanupExpired(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - this.retentionDays() * DAY_MS);
    const result = await this.prisma.chatMessage.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    return result.count;
  }

  async createMessage(input: ChatMessageCreateInput): Promise<ChatMessageView> {
    const row = await this.prisma.chatMessage.create({
      data: {
        room: input.room,
        senderKind: input.senderKind,
        guestId: input.guestId,
        userId: input.userId,
        senderName: input.senderName,
        content: input.content,
      },
    });
    return toChatMessageView(row);
  }

  /** 统计某时间点之后落库的 bot 消息数（客服全站每日上限用，跨房间合计，JIANGLIUER-570）。 */
  async countBotMessagesSince(since: Date): Promise<number> {
    return this.prisma.chatMessage.count({
      where: { senderKind: "bot", createdAt: { gte: since } },
    });
  }

  /** 按 (createdAt, id) 倒序取一页，再升序返回；before 为已加载的最早消息 id。 */
  private async fetchPage(
    room: ChatRoom,
    before: string | undefined,
    limit: number,
  ): Promise<{
    rows: ChatMessage[];
    hasMore: boolean;
    nextBefore: string | null;
  }> {
    let cursor: CursorRow | null = null;
    if (before) {
      cursor = await this.prisma.chatMessage.findUnique({
        where: { id: before },
        select: { id: true, room: true, createdAt: true },
      });
      if (cursor && cursor.room !== room) {
        cursor = null;
      }
    }
    const where: Prisma.ChatMessageWhereInput = {
      room,
      ...(cursor
        ? {
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { lt: cursor.id } },
            ],
          }
        : {}),
    };
    const rows = await this.prisma.chatMessage.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    return { rows: page, hasMore, nextBefore: page[0]?.id ?? null };
  }

  /** 最近一页 / before 之前的更早一页（上滚分页）。 */
  async getHistory(
    room: ChatRoom,
    options: { before?: string; limit?: number } = {},
  ): Promise<ChatHistoryPage> {
    const limit = options.limit ?? CHAT_HISTORY_PAGE_SIZE;
    const page = await this.fetchPage(room, options.before, limit);
    return {
      messages: page.rows.map(toChatMessageView),
      hasMore: page.hasMore,
      nextBefore: page.nextBefore,
    };
  }

  /**
   * 断线补拉：返回 lastMessageId 之后（按 createdAt, id 升序）的增量消息。
   * 锚点不存在/不在本房间/遗漏超过上限时返回 null（调用方退回拉最新一页）。
   */
  async catchup(
    room: ChatRoom,
    lastMessageId: string,
  ): Promise<ChatMessageView[] | null> {
    const anchor = await this.prisma.chatMessage.findUnique({
      where: { id: lastMessageId },
      select: { id: true, room: true, createdAt: true },
    });
    if (!anchor || anchor.room !== room) {
      return null;
    }
    const rows = await this.prisma.chatMessage.findMany({
      where: {
        room,
        OR: [
          { createdAt: { gt: anchor.createdAt } },
          { createdAt: anchor.createdAt, id: { gt: anchor.id } },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: CHAT_CATCHUP_MAX_MESSAGES + 1,
    });
    if (rows.length > CHAT_CATCHUP_MAX_MESSAGES) {
      return null;
    }
    return rows.map(toChatMessageView);
  }

  /** 后台管理消息列表（含已删除状态与发送者标识）。 */
  async listAdminMessages(
    room: ChatRoom,
    before: string | undefined,
    limit: number,
  ): Promise<ChatAdminMessagePage> {
    const page = await this.fetchPage(room, before, limit);
    return {
      messages: page.rows.map(toChatAdminMessage),
      hasMore: page.hasMore,
      nextBefore: page.nextBefore,
    };
  }

  /** 超管删除任意消息（软删）；已删除幂等返回 changed=false。 */
  async deleteMessage(
    id: string,
    deletedBy: string,
  ): Promise<{ message: ChatMessage; changed: boolean }> {
    const row = await this.prisma.chatMessage.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException("消息不存在");
    }
    if (row.deletedAt) {
      return { message: row, changed: false };
    }
    const updated = await this.prisma.chatMessage.update({
      where: { id },
      data: { deletedAt: new Date(), deletedBy },
    });
    return { message: updated, changed: true };
  }

  /** 后台房间：用户撤回自己的消息（软删）；只能撤回 admin 房间中自己发送的消息。 */
  async recallMessage(
    id: string,
    userId: string,
  ): Promise<{ message: ChatMessage; changed: boolean }> {
    const row = await this.prisma.chatMessage.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException("消息不存在");
    }
    if (
      row.room !== "admin" ||
      row.senderKind !== "user" ||
      row.userId !== userId
    ) {
      throw new ForbiddenException("只能撤回自己的消息");
    }
    if (row.deletedAt) {
      return { message: row, changed: false };
    }
    const updated = await this.prisma.chatMessage.update({
      where: { id },
      data: { deletedAt: new Date(), deletedBy: userId },
    });
    return { message: updated, changed: true };
  }

  /** 清空房间：把房间内未删除消息全部软删；返回影响条数。 */
  async clearRoom(room: ChatRoom, actorId: string): Promise<number> {
    const result = await this.prisma.chatMessage.updateMany({
      where: { room, deletedAt: null },
      data: { deletedAt: new Date(), deletedBy: actorId },
    });
    return result.count;
  }

  // ---------- 封禁名单 ----------

  async listBans(): Promise<ChatBan[]> {
    const rows = await this.prisma.chatBan.findMany({
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) => ({
      guestId: row.guestId,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async banGuest(guestId: string): Promise<ChatBan> {
    const row = await this.prisma.chatBan.upsert({
      where: { guestId },
      update: {},
      create: { guestId },
    });
    return { guestId: row.guestId, createdAt: row.createdAt.toISOString() };
  }

  async unbanGuest(guestId: string): Promise<void> {
    await this.prisma.chatBan.deleteMany({ where: { guestId } });
  }

  async isGuestBanned(guestId: string): Promise<boolean> {
    const row = await this.prisma.chatBan.findUnique({
      where: { guestId },
      select: { id: true },
    });
    return row !== null;
  }

  // ---------- 敏感词表 ----------

  async getBannedWords(): Promise<string[]> {
    const rows = await this.prisma.chatBannedWord.findMany({
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => row.word);
  }

  /** 全量替换敏感词表：规范化（NFC+trim+小写）、去重后按差异增删；返回落库列表。 */
  async setBannedWords(words: readonly string[]): Promise<string[]> {
    const normalized: string[] = [];
    const wanted = new Set<string>();
    for (const raw of words) {
      const word = normalizeBannedWord(raw);
      if (word.length > 0 && !wanted.has(word)) {
        wanted.add(word);
        normalized.push(word);
      }
    }
    const existing = await this.prisma.chatBannedWord.findMany();
    const existingWords = new Set(existing.map((row) => row.word));
    const removeIds = existing
      .filter((row) => !wanted.has(row.word))
      .map((row) => row.id);
    const toAdd = normalized.filter((word) => !existingWords.has(word));
    if (removeIds.length > 0) {
      await this.prisma.chatBannedWord.deleteMany({
        where: { id: { in: removeIds } },
      });
    }
    if (toAdd.length > 0) {
      await this.prisma.chatBannedWord.createMany({
        data: toAdd.map((word) => ({ word })),
        skipDuplicates: true,
      });
    }
    return normalized;
  }

  /** 正文是否命中当前敏感词表。 */
  async hasBannedWord(content: string): Promise<boolean> {
    const words = await this.getBannedWords();
    return containsBannedWord(content, words);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
