import "reflect-metadata";
import { describe, expect, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import {
  CHAT_CLOSE_FORBIDDEN,
  CHAT_CLOSE_UNAUTHORIZED,
  CHAT_WS_PATH,
  type ChatServerMessage,
  chatServerMessageSchema,
} from "@photo/shared";
import { WebSocket } from "ws";
import { AuthGuard } from "../auth/auth.guard.js";
import { SessionService } from "../auth/session.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import {
  ChatModerationController,
  ChatUserController,
} from "./chat.controller.js";
import { ChatGateway } from "./chat.gateway.js";
import { ChatService } from "./chat.service.js";
import { ChatBotService } from "./chat-bot.service.js";

/**
 * 聊天室端到端测试（JIANGLIUER-567）：真 Nest 应用（真路由 + 真 AuthGuard + 真
 * ChatGateway 原生 ws 升级 + 真控制器/服务），只把 Prisma / Redis session 换成内存假体。
 * 覆盖：公开房间匿名互聊/在线人数/历史分页/断线补拉；限速/重复/敏感词/封禁；
 * 后台房间 WS 版 session 鉴权/双账号互聊/撤回/超管删除；超管聊天管理 HTTP；
 * Origin 白名单；保留期清理。
 */

interface FakeTenant {
  id: string;
  name: string;
  nickname: string | null;
  deletedAt: Date | null;
}

interface FakeUser {
  id: string;
  username: string;
  passwordHash: string;
  role: "super_admin" | "user";
  mustChangePassword: boolean;
  disabled: boolean;
  tenantId: string;
}

interface FakeChatMessage {
  id: string;
  room: string;
  senderKind: "guest" | "user" | "bot";
  guestId: string | null;
  userId: string | null;
  senderName: string;
  content: string;
  createdAt: Date;
  deletedAt: Date | null;
  deletedBy: string | null;
}

interface FakeChatBan {
  id: string;
  guestId: string;
  createdAt: Date;
}

interface FakeChatBannedWord {
  id: string;
  word: string;
  createdAt: Date;
}

interface FakeChatBotConversation {
  id: string;
  room: string;
  principalKey: string;
  conversationId: string;
}

type Where = Record<string, unknown>;

function idCondition(rowId: string, condition: unknown): boolean {
  if (condition === undefined) {
    return true;
  }
  if (typeof condition === "string") {
    return rowId === condition;
  }
  const cond = condition as { lt?: string; gt?: string; in?: string[] };
  if (cond.lt !== undefined && !(rowId < cond.lt)) return false;
  if (cond.gt !== undefined && !(rowId > cond.gt)) return false;
  if (cond.in !== undefined && !cond.in.includes(rowId)) return false;
  return true;
}

function dateCondition(rowDate: Date, condition: unknown): boolean {
  if (condition === undefined) return true;
  if (condition instanceof Date) {
    return rowDate.getTime() === condition.getTime();
  }
  const cond = condition as { lt?: Date; gt?: Date; gte?: Date; lte?: Date };
  if (cond.lt !== undefined && !(rowDate.getTime() < cond.lt.getTime())) {
    return false;
  }
  if (cond.gt !== undefined && !(rowDate.getTime() > cond.gt.getTime())) {
    return false;
  }
  if (cond.gte !== undefined && !(rowDate.getTime() >= cond.gte.getTime())) {
    return false;
  }
  if (cond.lte !== undefined && !(rowDate.getTime() <= cond.lte.getTime())) {
    return false;
  }
  return true;
}

/** 内存版 Prisma 子集：仅实现聊天/鉴权链路用到的查询。 */
class InMemoryChatPrisma {
  tenants: FakeTenant[] = [];
  users: FakeUser[] = [];
  chatMessages: FakeChatMessage[] = [];
  chatBans: FakeChatBan[] = [];
  chatBannedWords: FakeChatBannedWord[] = [];
  chatBotConversations: FakeChatBotConversation[] = [];
  siteSettingRow: {
    id: string;
    chatBotEnabled: boolean;
    chatBotDailyLimit: number;
  } | null = null;
  private seq = 0;
  private lastTimestamp = 0;

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${String(this.seq).padStart(5, "0")}`;
  }

  private nextDate(): Date {
    const now = Math.max(Date.now(), this.lastTimestamp + 1);
    this.lastTimestamp = now;
    return new Date(now);
  }

  seedTenant(
    name: string,
    opts: { nickname?: string | null } = {},
  ): FakeTenant {
    const tenant: FakeTenant = {
      id: this.nextId("tenant"),
      name,
      nickname: opts.nickname ?? null,
      deletedAt: null,
    };
    this.tenants.push(tenant);
    return tenant;
  }

  seedUser(input: {
    username: string;
    role?: "super_admin" | "user";
    mustChangePassword?: boolean;
    disabled?: boolean;
    tenantId: string;
  }): FakeUser {
    const user: FakeUser = {
      id: this.nextId("user"),
      username: input.username,
      passwordHash: "x",
      role: input.role ?? "user",
      mustChangePassword: input.mustChangePassword ?? false,
      disabled: input.disabled ?? false,
      tenantId: input.tenantId,
    };
    this.users.push(user);
    return user;
  }

  addMessage(
    input: Partial<FakeChatMessage> & {
      room: string;
      senderKind: "guest" | "user" | "bot";
      senderName: string;
      content: string;
    },
  ): FakeChatMessage {
    const row: FakeChatMessage = {
      id: input.id ?? this.nextId("msg"),
      room: input.room,
      senderKind: input.senderKind,
      guestId: input.guestId ?? null,
      userId: input.userId ?? null,
      senderName: input.senderName,
      content: input.content,
      createdAt: input.createdAt ?? this.nextDate(),
      deletedAt: input.deletedAt ?? null,
      deletedBy: input.deletedBy ?? null,
    };
    this.chatMessages.push(row);
    return row;
  }

  private matchMessageWhere(
    row: FakeChatMessage,
    where: Where | undefined,
  ): boolean {
    if (!where) return true;
    if (typeof where.room === "string" && row.room !== where.room) return false;
    if (
      typeof where.senderKind === "string" &&
      row.senderKind !== where.senderKind
    ) {
      return false;
    }
    if (where.deletedAt === null && row.deletedAt !== null) return false;
    if (where.id !== undefined && !idCondition(row.id, where.id)) return false;
    if (
      where.createdAt !== undefined &&
      !dateCondition(row.createdAt, where.createdAt)
    ) {
      return false;
    }
    if (Array.isArray(where.OR)) {
      const matched = (where.OR as Where[]).some((branch) =>
        this.matchMessageWhere(row, branch),
      );
      if (!matched) return false;
    }
    return true;
  }

  private sortMessages(
    rows: FakeChatMessage[],
    orderBy: unknown,
  ): FakeChatMessage[] {
    const orders = (Array.isArray(orderBy) ? orderBy : [orderBy]) as Array<
      Record<string, "asc" | "desc">
    >;
    return [...rows].sort((a, b) => {
      for (const order of orders) {
        for (const [field, direction] of Object.entries(order)) {
          const left =
            field === "createdAt"
              ? a.createdAt.getTime()
              : (a[field as keyof FakeChatMessage] as string);
          const right =
            field === "createdAt"
              ? b.createdAt.getTime()
              : (b[field as keyof FakeChatMessage] as string);
          if (left === right) continue;
          const cmp = left < right ? -1 : 1;
          return direction === "desc" ? -cmp : cmp;
        }
      }
      return 0;
    });
  }

  user = {
    findUnique: async (args: {
      where: { id?: string };
      include?: Record<string, unknown>;
    }) => {
      const user = this.users.find((item) => item.id === args.where.id);
      if (!user) return null;
      if (!args.include?.tenant) return { ...user };
      const tenant = this.tenants.find((item) => item.id === user.tenantId);
      return {
        ...user,
        tenant: {
          name: tenant?.name ?? "",
          nickname: tenant?.nickname ?? null,
          deletedAt: tenant?.deletedAt ?? null,
        },
      };
    },
  };

  chatMessage = {
    findUnique: async (args: {
      where: { id?: string };
      select?: Record<string, boolean>;
    }) => {
      const row = this.chatMessages.find((item) => item.id === args.where.id);
      if (!row) return null;
      if (args.select) {
        const picked: Record<string, unknown> = {};
        for (const key of Object.keys(args.select)) {
          if (args.select[key]) {
            picked[key] = row[key as keyof FakeChatMessage];
          }
        }
        return picked;
      }
      return { ...row };
    },
    findMany: async (args: {
      where?: Where;
      orderBy?: unknown;
      take?: number;
    }) => {
      const matched = this.chatMessages.filter((row) =>
        this.matchMessageWhere(row, args.where),
      );
      const sorted = this.sortMessages(
        matched,
        args.orderBy ?? [{ createdAt: "asc" }],
      );
      const sliced = args.take ? sorted.slice(0, args.take) : sorted;
      return sliced.map((row) => ({ ...row }));
    },
    create: async (args: { data: Partial<FakeChatMessage> }) => {
      const data = args.data;
      return {
        ...this.addMessage({
          room: data.room ?? "public",
          senderKind: data.senderKind ?? "guest",
          guestId: data.guestId ?? null,
          userId: data.userId ?? null,
          senderName: data.senderName ?? "",
          content: data.content ?? "",
        }),
      };
    },
    update: async (args: {
      where: { id?: string };
      data: Partial<FakeChatMessage>;
    }) => {
      const row = this.chatMessages.find((item) => item.id === args.where.id);
      if (!row) throw new Error("chat message not found");
      Object.assign(row, args.data);
      return { ...row };
    },
    updateMany: async (args: {
      where?: Where;
      data: Partial<FakeChatMessage>;
    }) => {
      const matched = this.chatMessages.filter((row) =>
        this.matchMessageWhere(row, args.where),
      );
      for (const row of matched) {
        Object.assign(row, args.data);
      }
      return { count: matched.length };
    },
    deleteMany: async (args: { where?: Where }) => {
      const before = this.chatMessages.length;
      this.chatMessages = this.chatMessages.filter(
        (row) => !this.matchMessageWhere(row, args.where),
      );
      return { count: before - this.chatMessages.length };
    },
    count: async (args: { where?: Where }) =>
      this.chatMessages.filter((row) => this.matchMessageWhere(row, args.where))
        .length,
  };

  chatBan = {
    findMany: async () =>
      [...this.chatBans]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row })),
    findUnique: async (args: {
      where: { guestId?: string };
      select?: Record<string, boolean>;
    }) => {
      const row = this.chatBans.find(
        (item) => item.guestId === args.where.guestId,
      );
      if (!row) return null;
      return args.select ? { id: row.id } : { ...row };
    },
    upsert: async (args: {
      where: { guestId?: string };
      create: { guestId?: string };
    }) => {
      const existing = this.chatBans.find(
        (item) => item.guestId === args.where.guestId,
      );
      if (existing) return { ...existing };
      const row: FakeChatBan = {
        id: this.nextId("ban"),
        guestId: args.create.guestId ?? "",
        createdAt: this.nextDate(),
      };
      this.chatBans.push(row);
      return { ...row };
    },
    deleteMany: async (args: { where?: Where }) => {
      const before = this.chatBans.length;
      this.chatBans = this.chatBans.filter((row) => {
        if (typeof args.where?.guestId === "string") {
          return row.guestId !== args.where.guestId;
        }
        return true;
      });
      return { count: before - this.chatBans.length };
    },
  };

  chatBannedWord = {
    findMany: async () =>
      [...this.chatBannedWords]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((row) => ({ ...row })),
    deleteMany: async (args: { where?: Where }) => {
      const idCond = args.where?.id as { in?: string[] } | undefined;
      const ids = idCond?.in ?? [];
      const before = this.chatBannedWords.length;
      this.chatBannedWords = this.chatBannedWords.filter(
        (row) => !ids.includes(row.id),
      );
      return { count: before - this.chatBannedWords.length };
    },
    createMany: async (args: { data: Array<{ word: string }> }) => {
      let count = 0;
      for (const item of args.data) {
        if (this.chatBannedWords.some((row) => row.word === item.word))
          continue;
        this.chatBannedWords.push({
          id: this.nextId("word"),
          word: item.word,
          createdAt: this.nextDate(),
        });
        count += 1;
      }
      return { count };
    },
  };

  siteSetting = {
    findUnique: async (args: { where: { id: string } }) => {
      if (args.where.id !== "singleton" || this.siteSettingRow === null) {
        return null;
      }
      return {
        chatBotEnabled: this.siteSettingRow.chatBotEnabled,
        chatBotDailyLimit: this.siteSettingRow.chatBotDailyLimit,
      };
    },
    upsert: async (args: {
      where: { id: string };
      update?: { chatBotEnabled?: boolean; chatBotDailyLimit?: number };
      create?: Record<string, unknown>;
    }) => {
      if (this.siteSettingRow === null) {
        this.siteSettingRow = {
          id: "singleton",
          chatBotEnabled:
            (args.create?.chatBotEnabled as boolean | undefined) ?? true,
          chatBotDailyLimit:
            (args.create?.chatBotDailyLimit as number | undefined) ?? 200,
        };
      } else {
        if (args.update?.chatBotEnabled !== undefined) {
          this.siteSettingRow.chatBotEnabled = args.update.chatBotEnabled;
        }
        if (args.update?.chatBotDailyLimit !== undefined) {
          this.siteSettingRow.chatBotDailyLimit = args.update.chatBotDailyLimit;
        }
      }
      return {
        chatBotEnabled: this.siteSettingRow.chatBotEnabled,
        chatBotDailyLimit: this.siteSettingRow.chatBotDailyLimit,
      };
    },
  };

  chatBotConversation = {
    findUnique: async (args: {
      where: { room_principalKey: { room: string; principalKey: string } };
    }) => {
      const key = args.where.room_principalKey;
      const row = this.chatBotConversations.find(
        (item) =>
          item.room === key.room && item.principalKey === key.principalKey,
      );
      return row ? { ...row } : null;
    },
    upsert: async (args: {
      where: { room_principalKey: { room: string; principalKey: string } };
      update: { conversationId?: string };
      create: { room?: string; principalKey?: string; conversationId?: string };
    }) => {
      const key = args.where.room_principalKey;
      const existing = this.chatBotConversations.find(
        (item) =>
          item.room === key.room && item.principalKey === key.principalKey,
      );
      if (existing) {
        if (args.update.conversationId !== undefined) {
          existing.conversationId = args.update.conversationId;
        }
        return { ...existing };
      }
      const row: FakeChatBotConversation = {
        id: this.nextId("conv"),
        room: args.create.room ?? key.room,
        principalKey: args.create.principalKey ?? key.principalKey,
        conversationId: args.create.conversationId ?? "",
      };
      this.chatBotConversations.push(row);
      return { ...row };
    },
    deleteMany: async (args: {
      where?: { room?: string; principalKey?: string };
    }) => {
      const before = this.chatBotConversations.length;
      this.chatBotConversations = this.chatBotConversations.filter((item) => {
        if (
          typeof args.where?.room === "string" &&
          item.room !== args.where.room
        ) {
          return true;
        }
        if (
          typeof args.where?.principalKey === "string" &&
          item.principalKey !== args.where.principalKey
        ) {
          return true;
        }
        return false;
      });
      return { count: before - this.chatBotConversations.length };
    },
  };
}

class MemorySessionService {
  sessions = new Map<string, { userId: string; createdAt: string }>();
  private seq = 0;

  async create(userId: string): Promise<string> {
    this.seq += 1;
    const sid = `sid-${this.seq}`;
    this.sessions.set(sid, { userId, createdAt: new Date().toISOString() });
    return sid;
  }

  async get(sid: string) {
    return this.sessions.get(sid) ?? null;
  }

  async destroy(sid: string) {
    this.sessions.delete(sid);
  }
}

type Waiter = {
  predicate: (message: ChatServerMessage) => boolean;
  resolve: (message: ChatServerMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

class TestClient {
  readonly ws: WebSocket;
  readonly inbox: ChatServerMessage[] = [];
  closedInfo: { code: number; reason: string } | null = null;
  private readonly waiters: Waiter[] = [];
  private readonly closeWaiters: Array<
    (info: { code: number; reason: string }) => void
  > = [];

  constructor(url: string, options: { cookie?: string; origin?: string } = {}) {
    this.ws = new WebSocket(url, {
      ...(options.cookie ? { headers: { cookie: options.cookie } } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
    });
    this.ws.on("message", (raw) => {
      let json: unknown;
      try {
        json = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const parsed = chatServerMessageSchema.safeParse(json);
      if (!parsed.success) return;
      this.dispatch(parsed.data);
    });
    this.ws.on("close", (code, reason) => {
      this.closedInfo = { code, reason: reason.toString() };
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`连接已关闭（${code}）`));
      }
      for (const resolve of this.closeWaiters.splice(0)) {
        resolve(this.closedInfo);
      }
    });
    this.ws.on("error", () => undefined);
  }

  opened(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        this.ws.off("open", onOpen);
        this.ws.off("error", onError);
      };
      this.ws.on("open", onOpen);
      this.ws.on("error", onError);
    });
  }

  private dispatch(message: ChatServerMessage): void {
    const index = this.waiters.findIndex((waiter) => waiter.predicate(message));
    if (index !== -1) {
      const [waiter] = this.waiters.splice(index, 1);
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(message);
        return;
      }
    }
    this.inbox.push(message);
  }

  waitFor(
    predicate: (message: ChatServerMessage) => boolean,
    timeoutMs = 4000,
  ): Promise<ChatServerMessage> {
    const existingIndex = this.inbox.findIndex(predicate);
    if (existingIndex !== -1) {
      const [message] = this.inbox.splice(existingIndex, 1);
      if (message) return Promise.resolve(message);
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index !== -1) this.waiters.splice(index, 1);
          reject(
            new Error(
              `等待消息超时；未消费消息: ${this.inbox.map((item) => item.type).join(",") || "无"}`,
            ),
          );
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  waitForType<T extends ChatServerMessage["type"]>(
    type: T,
    timeoutMs = 4000,
  ): Promise<Extract<ChatServerMessage, { type: T }>> {
    return this.waitFor(
      (message) => message.type === type,
      timeoutMs,
    ) as Promise<Extract<ChatServerMessage, { type: T }>>;
  }

  send(payload: unknown): void {
    this.ws.send(JSON.stringify(payload));
  }

  waitClosed(timeoutMs = 4000): Promise<{ code: number; reason: string }> {
    if (this.closedInfo) return Promise.resolve(this.closedInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("等待连接关闭超时"));
      }, timeoutMs);
      this.closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }

  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    const closed = this.waitClosed().catch(() => undefined);
    this.ws.close();
    await closed;
  }
}

async function connect(
  url: string,
  options: { cookie?: string; origin?: string } = {},
): Promise<TestClient> {
  const client = new TestClient(url, options);
  await client.opened();
  return client;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createApp(
  fake: InMemoryChatPrisma,
  sessions: MemorySessionService,
  configOverrides: Record<string, unknown> = {},
) {
  const config = {
    get: (key: string, fallback?: unknown) =>
      key in configOverrides
        ? configOverrides[key]
        : key === "NODE_ENV"
          ? "test"
          : fallback,
  };

  @Module({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])],
    controllers: [ChatModerationController, ChatUserController],
    providers: [
      ChatService,
      ChatGateway,
      ChatBotService,
      { provide: PrismaService, useValue: fake },
      { provide: SessionService, useValue: sessions },
      { provide: ConfigService, useValue: config },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_GUARD, useClass: AuthGuard },
    ],
  })
  class TestChatModule {}

  const app = await NestFactory.create(TestChatModule, { logger: false });
  app.setGlobalPrefix("api");
  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}/api`;
  const wsUrl = `ws://127.0.0.1:${address.port}${CHAT_WS_PATH}`;

  async function call(
    path: string,
    options: { method?: string; body?: unknown; cookie?: string } = {},
  ): Promise<{ status: number; data: unknown }> {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (options.cookie) {
      headers.cookie = options.cookie;
    }
    const res = await fetch(`${base}${path}`, {
      method: options.method ?? "GET",
      headers,
      body:
        options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: res.status, data };
  }

  return { app, base, wsUrl, call, fake };
}

async function seedWorld(
  fake: InMemoryChatPrisma,
  sessions: MemorySessionService,
) {
  const adminTenant = fake.seedTenant("admin", { nickname: null });
  const adminUser = fake.seedUser({
    username: "admin",
    role: "super_admin",
    tenantId: adminTenant.id,
  });
  const bobTenant = fake.seedTenant("bob", { nickname: "小明" });
  const bobUser = fake.seedUser({
    username: "bob",
    role: "user",
    tenantId: bobTenant.id,
  });
  const adminSid = await sessions.create(adminUser.id);
  const bobSid = await sessions.create(bobUser.id);
  return {
    adminUser,
    bobUser,
    adminCookie: `photo_sid=${adminSid}`,
    bobCookie: `photo_sid=${bobSid}`,
  };
}

async function joinPublic(
  client: TestClient,
  guestId: string,
  nickname: string,
  lastMessageId?: string,
) {
  client.send({
    type: "join",
    room: "public",
    guestId,
    nickname,
    ...(lastMessageId ? { lastMessageId } : {}),
  });
  const welcome = await client.waitForType("welcome");
  const presence = await client.waitForType("presence");
  return { welcome, presence };
}

async function joinAdmin(client: TestClient) {
  client.send({ type: "join", room: "admin" });
  const welcome = await client.waitForType("welcome");
  const presence = await client.waitForType("presence");
  return { welcome, presence };
}

const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const G3 = "33333333-3333-4333-8333-333333333333";

describe("公开房间 WebSocket（匿名多用户互聊）", () => {
  test("加入/在线人数/互聊广播/历史分页/断线补拉/ping-pong/未加入拒绝", async () => {
    const fake = new InMemoryChatPrisma();
    const sessions = new MemorySessionService();
    const { app, wsUrl } = await createApp(fake, sessions);
    const a = await connect(wsUrl);
    const b = await connect(wsUrl);
    try {
      const aw = await joinPublic(a, G1, " 阿一 ");
      expect(aw.welcome).toMatchObject({
        type: "welcome",
        room: "public",
        senderKind: "guest",
        senderKey: G1,
        senderName: "阿一",
        canModerate: false,
        online: 1,
        catchup: false,
        hasMore: false,
        messages: [],
      });
      expect(aw.presence).toEqual({
        type: "presence",
        room: "public",
        online: 1,
      });

      const bw = await joinPublic(b, G2, "阿二");
      expect(bw.welcome.online).toBe(2);
      expect(bw.presence.online).toBe(2);
      expect(await a.waitForType("presence")).toMatchObject({ online: 2 });

      // 发消息：转义/换行规范化 + 双端广播
      a.send({ type: "send", content: "  你好\r\n世界  " });
      const msgA = await a.waitForType("msg");
      const msgB = await b.waitForType("msg");
      expect(msgA.message).toMatchObject({
        room: "public",
        senderKind: "guest",
        senderKey: G1,
        senderName: "阿一",
        content: "你好\n世界",
        deleted: false,
      });
      expect(msgB.message.id).toBe(msgA.message.id);

      b.send({ type: "send", content: "大家好" });
      const msgFromB = await b.waitForType("msg");
      await a.waitForType("msg");
      expect(msgFromB.message).toMatchObject({
        senderKey: G2,
        senderName: "阿二",
        content: "大家好",
      });

      // 上滚分页：limit=1 逐页向前
      a.send({ type: "history", limit: 1 });
      const page1 = await a.waitForType("history");
      expect(page1.messages.map((item) => item.id)).toEqual([
        msgFromB.message.id,
      ]);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextBefore).toBe(msgFromB.message.id);
      a.send({
        type: "history",
        before: page1.nextBefore ?? undefined,
        limit: 1,
      });
      const page2 = await a.waitForType("history");
      expect(page2.messages.map((item) => item.id)).toEqual([msgA.message.id]);
      expect(page2.hasMore).toBe(false);

      // 断线补拉：lastMessageId 之后只补增量
      const c = await connect(wsUrl);
      c.send({
        type: "join",
        room: "public",
        guestId: G1,
        nickname: "阿一（新）",
        lastMessageId: msgA.message.id,
      });
      const cw = await c.waitForType("welcome");
      expect(cw.catchup).toBe(true);
      expect(cw.messages.map((item) => item.id)).toEqual([msgFromB.message.id]);
      expect(cw.senderName).toBe("阿一（新）");
      expect(cw.online).toBe(3);
      await c.waitForType("presence");
      await a.waitForType("presence");
      await b.waitForType("presence");

      // 未知 lastMessageId → 退回最新一页初始历史
      const d = await connect(wsUrl);
      d.send({
        type: "join",
        room: "public",
        guestId: G3,
        nickname: "阿三",
        lastMessageId: "missing",
      });
      const dw = await d.waitForType("welcome");
      expect(dw.catchup).toBe(false);
      expect(dw.messages.map((item) => item.id)).toEqual([
        msgA.message.id,
        msgFromB.message.id,
      ]);
      expect(dw.hasMore).toBe(false);

      // 未加入就 send/history → NOT_JOINED；ping → pong
      const e = await connect(wsUrl);
      e.send({ type: "send", content: "hi" });
      expect((await e.waitForType("error")).code).toBe("NOT_JOINED");
      e.send({ type: "history" });
      expect((await e.waitForType("error")).code).toBe("NOT_JOINED");
      e.send({ type: "ping", t: 123 });
      expect(await e.waitForType("pong")).toMatchObject({ t: 123 });

      await e.close();
      await d.close();
      await c.close();
    } finally {
      await a.close();
      await b.close();
      await app.close();
    }
  });
});

describe("防滥用：限速/重复/敏感词/封禁", () => {
  test("1 条/秒、重复内容、敏感词、封禁踢线与拒绝加入、解封恢复", async () => {
    const fake = new InMemoryChatPrisma();
    const sessions = new MemorySessionService();
    const { adminCookie } = await seedWorld(fake, sessions);
    const { app, wsUrl, call } = await createApp(fake, sessions);

    // 超管配置敏感词（规范化 + 去重）
    const putWords = await call("/admin/chat/banned-words", {
      method: "PUT",
      cookie: adminCookie,
      body: { words: ["坏词", " 坏词 ", "BadWord"] },
    });
    expect(putWords.status).toBe(200);
    expect(putWords.data).toEqual({ words: ["坏词", "badword"] });

    const a = await connect(wsUrl);
    const b = await connect(wsUrl);
    let b2: TestClient | null = null;
    let b3: TestClient | null = null;
    try {
      await joinPublic(a, G1, "甲");

      a.send({ type: "send", content: "第一条" });
      await a.waitForType("msg");

      // 1 条/秒
      a.send({ type: "send", content: "第二条" });
      const tooFast = await a.waitForType("error");
      expect(tooFast.code).toBe("RATE_LIMITED");

      // 重复内容（等过 1 秒间隔后同正文 → DUPLICATE）
      await sleep(1100);
      a.send({ type: "send", content: "第一条" });
      const duplicate = await a.waitForType("error");
      expect(duplicate.code).toBe("DUPLICATE");

      // 被拒不占额度：换内容立即成功
      a.send({ type: "send", content: "第三条" });
      await a.waitForType("msg");

      // 再次 1 秒内被拒
      a.send({ type: "send", content: "第四条" });
      expect((await a.waitForType("error")).code).toBe("RATE_LIMITED");

      // B 加入并触发敏感词
      await joinPublic(b, G2, "乙");
      await a.waitForType("presence");
      b.send({ type: "send", content: "包含 badword 的句子" });
      const sensitive = await b.waitForType("error");
      expect(sensitive.code).toBe("SENSITIVE");
      b.send({ type: "send", content: "正常消息" });
      await b.waitForType("msg");
      await a.waitForType("msg");

      // 封禁：立即踢线 + 拒绝重连
      const ban = await call("/admin/chat/bans", {
        method: "POST",
        cookie: adminCookie,
        body: { guestId: G2 },
      });
      expect(ban.status).toBe(200);
      expect((await b.waitForType("error")).code).toBe("BANNED");
      const closed = await b.waitClosed();
      expect(closed.code).toBe(CHAT_CLOSE_FORBIDDEN);

      b2 = await connect(wsUrl);
      b2.send({ type: "join", room: "public", guestId: G2, nickname: "乙" });
      expect((await b2.waitForType("error")).code).toBe("BANNED");
      expect((await b2.waitClosed()).code).toBe(CHAT_CLOSE_FORBIDDEN);

      // 解封后可重新加入
      const unban = await call(`/admin/chat/bans/${G2}`, {
        method: "DELETE",
        cookie: adminCookie,
      });
      expect(unban.status).toBe(204);
      b3 = await connect(wsUrl);
      b3.send({ type: "join", room: "public", guestId: G2, nickname: "乙" });
      const welcome = await b3.waitForType("welcome");
      expect(welcome.online).toBe(2);
      await b3.waitForType("presence");
    } finally {
      await b2?.close();
      await b3?.close();
      await a.close();
      await b.close().catch(() => undefined);
      await app.close();
    }
  });
});

describe("后台房间（登录态 WS 鉴权 + 互聊 + 撤回/超管删除）", () => {
  test("无 cookie/首登未改密/禁用账号均拒绝；双账号互聊；撤回与删除广播", async () => {
    const fake = new InMemoryChatPrisma();
    const sessions = new MemorySessionService();
    const { adminUser, bobUser, adminCookie, bobCookie } = await seedWorld(
      fake,
      sessions,
    );
    const eveTenant = fake.seedTenant("eve");
    const eve = fake.seedUser({
      username: "eve",
      mustChangePassword: true,
      tenantId: eveTenant.id,
    });
    const danTenant = fake.seedTenant("dan");
    const dan = fake.seedUser({
      username: "dan",
      disabled: true,
      tenantId: danTenant.id,
    });
    const eveSid = await sessions.create(eve.id);
    const danSid = await sessions.create(dan.id);
    const { app, wsUrl, call } = await createApp(fake, sessions);

    const anonymous = await connect(wsUrl);
    const eveClient = await connect(wsUrl, { cookie: `photo_sid=${eveSid}` });
    const danClient = await connect(wsUrl, { cookie: `photo_sid=${danSid}` });
    const adminClient = await connect(wsUrl, { cookie: adminCookie });
    const bobClient = await connect(wsUrl, { cookie: bobCookie });
    try {
      // 未登录
      anonymous.send({ type: "join", room: "admin" });
      expect((await anonymous.waitForType("error")).code).toBe("UNAUTHORIZED");
      expect((await anonymous.waitClosed()).code).toBe(CHAT_CLOSE_UNAUTHORIZED);

      // 首次改密前
      eveClient.send({ type: "join", room: "admin" });
      const eveError = await eveClient.waitForType("error");
      expect(eveError).toMatchObject({
        code: "FORBIDDEN",
        message: "请先修改初始密码",
      });
      expect((await eveClient.waitClosed()).code).toBe(CHAT_CLOSE_FORBIDDEN);

      // 禁用账号：踢 session + 拒绝
      danClient.send({ type: "join", room: "admin" });
      const danError = await danClient.waitForType("error");
      expect(danError).toMatchObject({
        code: "FORBIDDEN",
        message: "账号已被禁用",
      });
      expect((await danClient.waitClosed()).code).toBe(CHAT_CLOSE_FORBIDDEN);
      expect(sessions.sessions.has(danSid)).toBe(false);

      // 超管加入
      const aw = await joinAdmin(adminClient);
      expect(aw.welcome).toMatchObject({
        type: "welcome",
        room: "admin",
        senderKind: "user",
        senderKey: adminUser.id,
        senderName: "admin",
        canModerate: true,
        online: 1,
        catchup: false,
        messages: [],
      });
      expect(aw.presence.online).toBe(1);

      // 普通用户加入：显示名 nickname || username
      const bw = await joinAdmin(bobClient);
      expect(bw.welcome).toMatchObject({
        senderKind: "user",
        senderKey: bobUser.id,
        senderName: "小明",
        canModerate: false,
        online: 2,
      });
      expect(await adminClient.waitForType("presence")).toMatchObject({
        online: 2,
      });

      // 互聊
      bobClient.send({ type: "send", content: "大家好" });
      const bobMsg = (await bobClient.waitForType("msg")).message;
      await adminClient.waitForType("msg");
      expect(bobMsg).toMatchObject({
        room: "admin",
        senderKind: "user",
        senderKey: bobUser.id,
        senderName: "小明",
        content: "大家好",
      });
      adminClient.send({ type: "send", content: "欢迎" });
      const adminMsg = (await adminClient.waitForType("msg")).message;
      await bobClient.waitForType("msg");

      // 撤回：只能撤回自己的消息
      const bobRecallAdmin = await call(
        `/admin/chat/messages/${adminMsg.id}/recall`,
        { method: "POST", cookie: bobCookie },
      );
      expect(bobRecallAdmin.status).toBe(403);
      const bobRecallOwn = await call(
        `/admin/chat/messages/${bobMsg.id}/recall`,
        { method: "POST", cookie: bobCookie },
      );
      expect(bobRecallOwn.status).toBe(204);
      expect(await bobClient.waitForType("deleted")).toEqual({
        type: "deleted",
        id: bobMsg.id,
      });
      expect(await adminClient.waitForType("deleted")).toEqual({
        type: "deleted",
        id: bobMsg.id,
      });

      // 普通用户不能调用超管删除/管理接口；未登录 401
      const bobDelete = await call(`/admin/chat/messages/${adminMsg.id}`, {
        method: "DELETE",
        cookie: bobCookie,
      });
      expect(bobDelete.status).toBe(403);
      const anonRecall = await call(
        `/admin/chat/messages/${bobMsg.id}/recall`,
        { method: "POST" },
      );
      expect(anonRecall.status).toBe(401);
      const bobList = await call("/admin/chat/messages?room=admin", {
        cookie: bobCookie,
      });
      expect(bobList.status).toBe(403);

      // 超管管理列表：已撤回消息隐藏正文
      const list = await call("/admin/chat/messages?room=admin&limit=50", {
        cookie: adminCookie,
      });
      expect(list.status).toBe(200);
      const page = list.data as {
        messages: Array<{
          id: string;
          deleted: boolean;
          content: string;
          deletedBy: string | null;
        }>;
      };
      const recalled = page.messages.find((item) => item.id === bobMsg.id);
      expect(recalled).toMatchObject({
        deleted: true,
        content: "",
        deletedBy: bobUser.id,
      });

      // 超管删除任意消息 → 广播 deleted
      const adminDelete = await call(`/admin/chat/messages/${adminMsg.id}`, {
        method: "DELETE",
        cookie: adminCookie,
      });
      expect(adminDelete.status).toBe(204);
      expect(await bobClient.waitForType("deleted")).toEqual({
        type: "deleted",
        id: adminMsg.id,
      });
      expect(await adminClient.waitForType("deleted")).toEqual({
        type: "deleted",
        id: adminMsg.id,
      });

      // 新加入者看到历史里已撤回消息为 deleted（不泄漏正文）
      const late = await connect(wsUrl, { cookie: adminCookie });
      const lateWelcome = await joinAdmin(late);
      expect(lateWelcome.welcome.messages).toHaveLength(2);
      expect(
        lateWelcome.welcome.messages.every(
          (item) => item.deleted && item.content === "",
        ),
      ).toBe(true);
      await late.close();
    } finally {
      await anonymous.close();
      await eveClient.close();
      await danClient.close();
      await adminClient.close();
      await bobClient.close();
      await app.close();
    }
  });
});

describe("超管聊天管理 HTTP 与保留期清理", () => {
  test("公开消息列表/删除/清空/封禁列表/敏感词表/权限校验/清理/Origin 白名单", async () => {
    const fake = new InMemoryChatPrisma();
    const sessions = new MemorySessionService();
    const { adminUser, adminCookie, bobCookie } = await seedWorld(
      fake,
      sessions,
    );
    const { app, wsUrl, call } = await createApp(fake, sessions);

    // 权限：未登录 401，普通用户 403
    expect((await call("/admin/chat/messages")).status).toBe(401);
    expect(
      (await call("/admin/chat/messages", { cookie: bobCookie })).status,
    ).toBe(403);
    expect(
      (
        await call("/admin/chat/bans", {
          method: "POST",
          cookie: bobCookie,
          body: { guestId: G1 },
        })
      ).status,
    ).toBe(403);

    const a = await connect(wsUrl);
    const b = await connect(wsUrl);
    try {
      await joinPublic(a, G1, "甲");
      a.send({ type: "send", content: "公开消息一" });
      const first = (await a.waitForType("msg")).message;

      const list1 = await call("/admin/chat/messages?room=public", {
        cookie: adminCookie,
      });
      expect(list1.status).toBe(200);
      expect(list1.data).toMatchObject({
        hasMore: false,
        messages: [
          {
            id: first.id,
            senderKind: "guest",
            guestId: G1,
            userId: null,
            senderName: "甲",
            content: "公开消息一",
            deleted: false,
          },
        ],
      });

      // 删除单条 → 广播 deleted；列表显示已删除且隐藏正文
      const del = await call(`/admin/chat/messages/${first.id}`, {
        method: "DELETE",
        cookie: adminCookie,
      });
      expect(del.status).toBe(204);
      expect(await a.waitForType("deleted")).toEqual({
        type: "deleted",
        id: first.id,
      });
      const list2 = await call("/admin/chat/messages?room=public", {
        cookie: adminCookie,
      });
      const deletedMsg = (
        list2.data as { messages: Array<Record<string, unknown>> }
      ).messages[0];
      expect(deletedMsg).toMatchObject({
        id: first.id,
        deleted: true,
        content: "",
        deletedBy: adminUser.id,
      });
      expect(deletedMsg?.deletedAt).not.toBeNull();

      // 新加入者初始历史包含「已撤回」占位
      await joinPublic(b, G2, "乙");
      await a.waitForType("presence");
      b.send({ type: "send", content: "公开消息二" });
      const second = (await b.waitForType("msg")).message;
      await a.waitForType("msg");

      // 清空公开房间 → 广播 cleared；列表全部为已删除
      const clear = await call("/admin/chat/rooms/public/messages", {
        method: "DELETE",
        cookie: adminCookie,
      });
      expect(clear.status).toBe(204);
      expect(await a.waitForType("cleared")).toEqual({
        type: "cleared",
        room: "public",
      });
      expect(await b.waitForType("cleared")).toEqual({
        type: "cleared",
        room: "public",
      });
      const list3 = await call("/admin/chat/messages?room=public", {
        cookie: adminCookie,
      });
      const cleared = list3.data as {
        messages: Array<{ deleted: boolean; content: string }>;
      };
      expect(cleared.messages).toHaveLength(2);
      expect(cleared.messages.every((item) => item.deleted)).toBe(true);
      expect(cleared.messages.every((item) => item.content === "")).toBe(true);

      // 封禁列表 CRUD
      expect(
        (await call("/admin/chat/bans", { cookie: adminCookie })).data,
      ).toEqual([]);
      const ban = await call("/admin/chat/bans", {
        method: "POST",
        cookie: adminCookie,
        body: { guestId: G3 },
      });
      expect(ban.status).toBe(200);
      const bans = await call("/admin/chat/bans", { cookie: adminCookie });
      expect(
        (bans.data as Array<{ guestId: string }>).map((item) => item.guestId),
      ).toEqual([G3]);
      expect(
        (
          await call(`/admin/chat/bans/${G3}`, {
            method: "DELETE",
            cookie: adminCookie,
          })
        ).status,
      ).toBe(204);
      expect(
        (await call("/admin/chat/bans", { cookie: adminCookie })).data,
      ).toEqual([]);
      expect(
        (
          await call("/admin/chat/bans", {
            method: "POST",
            cookie: adminCookie,
            body: { guestId: "bad" },
          })
        ).status,
      ).toBe(400);

      // 敏感词表：默认空 → 替换规范化去重 → 删除
      expect(
        (await call("/admin/chat/banned-words", { cookie: adminCookie })).data,
      ).toEqual({ words: [] });
      const put = await call("/admin/chat/banned-words", {
        method: "PUT",
        cookie: adminCookie,
        body: { words: ["坏词", " 坏词 ", "Bad"] },
      });
      expect(put.data).toEqual({ words: ["坏词", "bad"] });
      const put2 = await call("/admin/chat/banned-words", {
        method: "PUT",
        cookie: adminCookie,
        body: { words: ["bad"] },
      });
      expect(put2.data).toEqual({ words: ["bad"] });
      expect(
        (
          await call("/admin/chat/banned-words", {
            method: "PUT",
            cookie: adminCookie,
            body: { words: ["  "] },
          })
        ).status,
      ).toBe(400);

      // 保留期清理：超过 30 天的消息硬删
      const old = fake.addMessage({
        room: "public",
        senderKind: "guest",
        guestId: G1,
        senderName: "甲",
        content: "很久以前",
        createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      });
      const chatService = app.get(ChatService);
      const removed = await chatService.cleanupExpired();
      expect(removed).toBe(1);
      expect(fake.chatMessages.some((row) => row.id === old.id)).toBe(false);
      expect(fake.chatMessages.some((row) => row.id === second.id)).toBe(true);

      // Origin 白名单：非白名单 origin 握手被拒，本地 dev origin 放行
      await expect(
        connect(wsUrl, { origin: "https://evil.example" }),
      ).rejects.toThrow();
      const devOrigin = await connect(wsUrl, {
        origin: "http://localhost:3000",
      });
      await joinPublic(devOrigin, G3, "丙");
      await devOrigin.close();
    } finally {
      await a.close();
      await b.close();
      await app.close();
    }
  });
});

// ---------- 聊天室「常在客服」（JIANGLIUER-570）端到端 ----------

interface FakeDifyRequest {
  authorization: string | null;
  body: {
    inputs?: Record<string, string>;
    query?: string;
    user?: string;
    response_mode?: string;
    conversation_id?: string;
  };
}

/** 本机假 Dify Service API：记录 /v1/chat-messages 请求并按 handler 返回。 */
function startFakeDify(
  respond: (
    request: FakeDifyRequest,
    index: number,
  ) => Response | Promise<Response>,
) {
  const requests: FakeDifyRequest[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== "/v1/chat-messages" || req.method !== "POST") {
        return new Response("not found", { status: 404 });
      }
      const body = (await req.json()) as FakeDifyRequest["body"];
      const record: FakeDifyRequest = {
        authorization: req.headers.get("authorization"),
        body,
      };
      requests.push(record);
      return respond(record, requests.length - 1);
    },
  });
  return {
    requests,
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    stop: () => {
      server.stop(true);
    },
  };
}

const DIFY_CONFIG_KEYS = {
  DIFY_FRONT_CHAT_API_KEY: "app-front-key",
  DIFY_ADMIN_CHAT_API_KEY: "app-admin-key",
};

/** 发送并消费客户端自己的消息广播（含其他客户端），返回落库后的消息视图。 */
async function sendExpectOwn(
  sender: TestClient,
  others: TestClient[],
  content: string,
) {
  sender.send({ type: "send", content });
  const own = (await sender.waitForType("msg")).message;
  for (const other of others) {
    await other.waitForType("msg");
  }
  return own;
}

/** 发送 @客服 并等待客服回复广播到本人与房间其他客户端。 */
async function sendExpectBotReply(
  sender: TestClient,
  others: TestClient[],
  content: string,
) {
  const own = await sendExpectOwn(sender, others, content);
  const bot = (await sender.waitForType("msg")).message;
  for (const other of others) {
    const otherBot = (await other.waitForType("msg")).message;
    expect(otherBot.id).toBe(bot.id);
  }
  return { own, bot };
}

describe("聊天室客服：公开房间端到端（@客服 触发/续聊/新访客/不递归/历史/删除）", () => {
  test("@客服 触发回复并全员广播；续聊带 conversation_id；换访客新会话；空问题只报触发者；普通消息与 bot 回复不触发", async () => {
    const fake = new InMemoryChatPrisma();
    const sessions = new MemorySessionService();
    const { adminCookie } = await seedWorld(fake, sessions);
    const dify = startFakeDify((request) =>
      Response.json({
        answer: `回答:${request.body.query ?? ""}`,
        conversation_id:
          request.body.conversation_id ?? `conv-${request.body.user ?? ""}`,
      }),
    );
    const { app, wsUrl, call } = await createApp(fake, sessions, {
      ...DIFY_CONFIG_KEYS,
      DIFY_SERVICE_API_BASE: dify.baseUrl,
    });
    const a = await connect(wsUrl);
    const b = await connect(wsUrl);
    let late: TestClient | null = null;
    try {
      await joinPublic(a, G1, "甲");
      await joinPublic(b, G2, "乙");
      await a.waitForType("presence");

      // 首次 @客服：触发者与房间其他成员都收到 bot 消息
      const first = await sendExpectBotReply(a, [b], "  @客服 怎么联系站长 ");
      expect(first.own).toMatchObject({
        senderKind: "guest",
        senderName: "甲",
        content: "@客服 怎么联系站长",
      });
      expect(first.bot).toMatchObject({
        room: "public",
        senderKind: "bot",
        senderKey: "bot",
        senderName: "客服",
        content: "回答:怎么联系站长",
        deleted: false,
      });
      expect(dify.requests).toHaveLength(1);
      expect(dify.requests[0]).toMatchObject({
        authorization: "Bearer app-front-key",
        body: {
          query: "怎么联系站长",
          user: `guest:${G1}`,
          inputs: { nickname: "甲" },
          response_mode: "blocking",
        },
      });
      expect(dify.requests[0]?.body).not.toHaveProperty("conversation_id");

      // 同一访客再问：续同一 Dify 会话（带 conversation_id）
      await sleep(1100);
      const second = await sendExpectBotReply(a, [b], "@客服 那开放时间呢");
      expect(second.bot.content).toBe("回答:那开放时间呢");
      expect(dify.requests).toHaveLength(2);
      expect(dify.requests[1]?.body.conversation_id).toBe(`conv-guest:${G1}`);
      expect(dify.requests[1]?.body.user).toBe(`guest:${G1}`);
      expect(fake.chatBotConversations).toHaveLength(1);

      // 换访客：新 Dify 会话（不带 conversation_id）
      const third = await sendExpectBotReply(b, [a], "@客服 你好");
      expect(third.bot.content).toBe("回答:你好");
      expect(dify.requests).toHaveLength(3);
      expect(dify.requests[2]?.body.user).toBe(`guest:${G2}`);
      expect(dify.requests[2]?.body.inputs).toEqual({ nickname: "乙" });
      expect(dify.requests[2]?.body).not.toHaveProperty("conversation_id");

      // 普通消息不触发；bot 回复不触发（不产生新请求）
      await sleep(1100);
      await sendExpectOwn(a, [b], "普通消息");
      await sleep(150);
      expect(dify.requests).toHaveLength(3);

      // @客服 后无问题：只对触发者报 BOT_BAD_TRIGGER，不调 Dify，不广播 error
      await sleep(1100);
      await sendExpectOwn(a, [b], "@客服");
      const badTrigger = await a.waitForType("error");
      expect(badTrigger).toEqual({
        type: "error",
        code: "BOT_BAD_TRIGGER",
        message: "在 @客服 后面写下问题",
      });
      await sleep(150);
      expect(b.inbox.some((item) => item.type === "error")).toBe(false);
      expect(dify.requests).toHaveLength(3);

      // 新加入者初始历史包含 bot 消息（senderKind=bot、senderName=客服）
      late = await connect(wsUrl);
      const lateWelcome = await joinPublic(late, G3, "丙");
      const botInHistory = lateWelcome.welcome.messages.find(
        (item) => item.senderKind === "bot",
      );
      expect(botInHistory).toMatchObject({
        senderKind: "bot",
        senderKey: "bot",
        senderName: "客服",
        content: "回答:怎么联系站长",
      });

      // 超管管理列表可见 bot 消息；删除 bot 消息广播 deleted
      const list = await call("/admin/chat/messages?room=public&limit=100", {
        cookie: adminCookie,
      });
      expect(list.status).toBe(200);
      const listedBot = (
        list.data as {
          messages: Array<Record<string, unknown>>;
        }
      ).messages.find((item) => item.id === first.bot.id);
      expect(listedBot).toMatchObject({
        senderKind: "bot",
        senderName: "客服",
        guestId: null,
        userId: null,
        content: "回答:怎么联系站长",
      });

      const del = await call(`/admin/chat/messages/${first.bot.id}`, {
        method: "DELETE",
        cookie: adminCookie,
      });
      expect(del.status).toBe(204);
      expect(await a.waitForType("deleted")).toEqual({
        type: "deleted",
        id: first.bot.id,
      });
      expect(await b.waitForType("deleted")).toEqual({
        type: "deleted",
        id: first.bot.id,
      });
    } finally {
      await late?.close();
      await a.close();
      await b.close();
      await app.close();
      dify.stop();
    }
  });
});

describe("聊天室客服：后台房间与超管设置（开关/日上限/权限/不可撤回）", () => {
  test("bot-settings 读写权限与校验；关闭→BOT_DISABLED；开启→后台 chatflow 回复；bot 消息不可撤回可删除；每日上限跨房间合计", async () => {
    const fake = new InMemoryChatPrisma();
    const sessions = new MemorySessionService();
    const { adminUser, bobUser, adminCookie, bobCookie } = await seedWorld(
      fake,
      sessions,
    );
    const dify = startFakeDify((request) =>
      Response.json({
        answer: `后台回答:${request.body.query ?? ""}`,
        conversation_id:
          request.body.conversation_id ?? `conv-${request.body.user ?? ""}`,
      }),
    );
    const { app, wsUrl, call } = await createApp(fake, sessions, {
      ...DIFY_CONFIG_KEYS,
      DIFY_SERVICE_API_BASE: dify.baseUrl,
    });
    const adminClient = await connect(wsUrl, { cookie: adminCookie });
    const bobClient = await connect(wsUrl, { cookie: bobCookie });
    let guest: TestClient | null = null;
    try {
      await joinAdmin(adminClient);
      await joinAdmin(bobClient);
      await adminClient.waitForType("presence");

      // 权限：未登录 401、普通用户 403；超管可读默认设置
      expect((await call("/admin/chat/bot-settings")).status).toBe(401);
      expect(
        (await call("/admin/chat/bot-settings", { cookie: bobCookie })).status,
      ).toBe(403);
      const initial = await call("/admin/chat/bot-settings", {
        cookie: adminCookie,
      });
      expect(initial.status).toBe(200);
      expect(initial.data).toEqual({ enabled: true, dailyLimit: 200 });
      expect(
        (
          await call("/admin/chat/bot-settings", {
            method: "PUT",
            cookie: bobCookie,
            body: { enabled: true, dailyLimit: 10 },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await call("/admin/chat/bot-settings", {
            method: "PUT",
            cookie: adminCookie,
            body: { enabled: true, dailyLimit: 0 },
          })
        ).status,
      ).toBe(400);

      // 关闭开关：@客服 只对触发者报 BOT_DISABLED，不调 Dify
      const off = await call("/admin/chat/bot-settings", {
        method: "PUT",
        cookie: adminCookie,
        body: { enabled: false, dailyLimit: 5 },
      });
      expect(off.status).toBe(200);
      expect(off.data).toEqual({ enabled: false, dailyLimit: 5 });
      await sendExpectOwn(bobClient, [adminClient], "@客服 怎么用邀请码");
      expect(await bobClient.waitForType("error")).toEqual({
        type: "error",
        code: "BOT_DISABLED",
        message: "客服暂未开启",
      });
      await sleep(150);
      expect(adminClient.inbox.some((item) => item.type === "error")).toBe(
        false,
      );
      expect(dify.requests).toHaveLength(0);

      // 重新开启：后台房间走后台 chatflow（后台 key、user:<userId>、nickname+username）
      const on = await call("/admin/chat/bot-settings", {
        method: "PUT",
        cookie: adminCookie,
        body: { enabled: true, dailyLimit: 5 },
      });
      expect(on.status).toBe(200);
      await sleep(1100);
      const bobReply = await sendExpectBotReply(
        bobClient,
        [adminClient],
        "@客服 怎么建专辑",
      );
      expect(bobReply.bot).toMatchObject({
        room: "admin",
        senderKind: "bot",
        senderKey: "bot",
        senderName: "客服",
        content: "后台回答:怎么建专辑",
      });
      expect(dify.requests).toHaveLength(1);
      expect(dify.requests[0]).toMatchObject({
        authorization: "Bearer app-admin-key",
        body: {
          query: "怎么建专辑",
          user: `user:${bobUser.id}`,
          inputs: { nickname: "小明", username: "bob" },
          response_mode: "blocking",
        },
      });

      // 管理列表可见 bot 消息；bot 消息不可被用户撤回（403），超管可删除（广播 deleted）
      const list = await call("/admin/chat/messages?room=admin&limit=50", {
        cookie: adminCookie,
      });
      expect(list.status).toBe(200);
      const listedBot = (
        list.data as { messages: Array<Record<string, unknown>> }
      ).messages.find((item) => item.id === bobReply.bot.id);
      expect(listedBot).toMatchObject({
        senderKind: "bot",
        senderName: "客服",
        guestId: null,
        userId: null,
      });
      const recall = await call(
        `/admin/chat/messages/${bobReply.bot.id}/recall`,
        { method: "POST", cookie: bobCookie },
      );
      expect(recall.status).toBe(403);

      // 超管（另一主体）触发后台客服：正常回复
      const adminReply = await sendExpectBotReply(
        adminClient,
        [bobClient],
        "@客服 后台怎么同步网盘",
      );
      expect(adminReply.bot.content).toBe("后台回答:后台怎么同步网盘");
      expect(dify.requests).toHaveLength(2);
      expect(dify.requests[1]).toMatchObject({
        authorization: "Bearer app-admin-key",
        body: {
          user: `user:${adminUser.id}`,
          inputs: { nickname: "admin", username: "admin" },
        },
      });

      const adminDelete = await call(
        `/admin/chat/messages/${bobReply.bot.id}`,
        { method: "DELETE", cookie: adminCookie },
      );
      expect(adminDelete.status).toBe(204);
      expect(await bobClient.waitForType("deleted")).toEqual({
        type: "deleted",
        id: bobReply.bot.id,
      });
      expect(await adminClient.waitForType("deleted")).toEqual({
        type: "deleted",
        id: bobReply.bot.id,
      });

      // 每日上限跨房间合计：当日已 2 条 bot 消息（后台房间），上限调到 2 后公开房间也被拒
      const limit2 = await call("/admin/chat/bot-settings", {
        method: "PUT",
        cookie: adminCookie,
        body: { enabled: true, dailyLimit: 2 },
      });
      expect(limit2.data).toEqual({ enabled: true, dailyLimit: 2 });
      guest = await connect(wsUrl);
      const guestWelcome = await joinPublic(guest, G3, "丙");
      expect(guestWelcome.welcome.catchup).toBe(false);
      await sendExpectOwn(guest, [], "@客服 你好");
      expect(await guest.waitForType("error")).toEqual({
        type: "error",
        code: "BOT_LIMITED",
        message: "客服今日回复已达上限，请明天再试",
      });
      await sleep(150);
      expect(dify.requests).toHaveLength(2);
    } finally {
      await guest?.close();
      await adminClient.close();
      await bobClient.close();
      await app.close();
      dify.stop();
    }
  });
});
