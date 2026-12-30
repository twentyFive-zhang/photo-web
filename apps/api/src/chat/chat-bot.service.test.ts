import { describe, expect, test } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import {
  CHAT_BOT_ANSWER_MAX_LENGTH,
  CHAT_BOT_DEFAULT_DAILY_LIMIT,
  type ChatMessageView,
  type ChatRoom,
} from "@photo/shared";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { ChatMessageCreateInput, ChatService } from "./chat.service.js";
import {
  CHAT_BOT_MESSAGES,
  type ChatBotReplyCallbacks,
  ChatBotService,
  type ChatBotTriggerInput,
} from "./chat-bot.service.js";
import type { DifyChatOutcome, DifyChatSendInput } from "./dify-chat.client.js";

interface FakeConversationRow {
  id: string;
  room: string;
  principalKey: string;
  conversationId: string;
}

class FakePrisma {
  setting: { chatBotEnabled: boolean; chatBotDailyLimit: number } | null = null;
  conversations: FakeConversationRow[] = [];
  private seq = 0;

  siteSetting = {
    findUnique: async (args: { where: { id: string } }) => {
      if (args.where.id !== "singleton" || this.setting === null) {
        return null;
      }
      return {
        chatBotEnabled: this.setting.chatBotEnabled,
        chatBotDailyLimit: this.setting.chatBotDailyLimit,
      };
    },
    upsert: async (args: {
      where: { id: string };
      update: { chatBotEnabled: boolean; chatBotDailyLimit: number };
      create: {
        id: string;
        chatBotEnabled: boolean;
        chatBotDailyLimit: number;
      };
    }) => {
      const next =
        this.setting === null
          ? {
              chatBotEnabled: args.create.chatBotEnabled,
              chatBotDailyLimit: args.create.chatBotDailyLimit,
            }
          : {
              chatBotEnabled: args.update.chatBotEnabled,
              chatBotDailyLimit: args.update.chatBotDailyLimit,
            };
      this.setting = next;
      return { ...next };
    },
  };

  chatBotConversation = {
    findUnique: async (args: {
      where: { room_principalKey: { room: string; principalKey: string } };
    }) => {
      const key = args.where.room_principalKey;
      const row = this.conversations.find(
        (item) =>
          item.room === key.room && item.principalKey === key.principalKey,
      );
      return row ? { ...row } : null;
    },
    upsert: async (args: {
      where: { room_principalKey: { room: string; principalKey: string } };
      update: { conversationId: string };
      create: { room: string; principalKey: string; conversationId: string };
    }) => {
      const key = args.where.room_principalKey;
      const existing = this.conversations.find(
        (item) =>
          item.room === key.room && item.principalKey === key.principalKey,
      );
      if (existing) {
        existing.conversationId = args.update.conversationId;
        return { ...existing };
      }
      this.seq += 1;
      const row: FakeConversationRow = {
        id: `conv-row-${this.seq}`,
        room: args.create.room,
        principalKey: args.create.principalKey,
        conversationId: args.create.conversationId,
      };
      this.conversations.push(row);
      return { ...row };
    },
    deleteMany: async (args: {
      where: { room: string; principalKey: string };
    }) => {
      const before = this.conversations.length;
      this.conversations = this.conversations.filter(
        (item) =>
          !(
            item.room === args.where.room &&
            item.principalKey === args.where.principalKey
          ),
      );
      return { count: before - this.conversations.length };
    },
  };
}

class FakeChat {
  botMessageCount = 0;
  countCalls: Date[] = [];
  createCalls: ChatMessageCreateInput[] = [];
  failCount = false;
  failCreate = false;
  private seq = 0;

  async countBotMessagesSince(since: Date): Promise<number> {
    this.countCalls.push(since);
    if (this.failCount) {
      throw new Error("count boom");
    }
    return this.botMessageCount;
  }

  async createMessage(input: ChatMessageCreateInput): Promise<ChatMessageView> {
    this.createCalls.push(input);
    if (this.failCreate) {
      throw new Error("create boom");
    }
    this.seq += 1;
    return {
      id: `bot-${this.seq}`,
      room: input.room,
      senderKind: input.senderKind,
      senderKey: "bot",
      senderName: input.senderName,
      content: input.content,
      createdAt: new Date(1_700_000_000_000 + this.seq).toISOString(),
      deleted: false,
    };
  }
}

function makeConfig(
  overrides: Record<string, string | undefined> = {},
): ConfigService {
  const values: Record<string, string | undefined> = {
    DIFY_SERVICE_API_BASE: "https://dify.example/v1",
    DIFY_FRONT_CHAT_API_KEY: "app-front",
    DIFY_ADMIN_CHAT_API_KEY: "app-admin",
    ...overrides,
  };
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

class TestableBotService extends ChatBotService {
  difyCalls: Array<{ room: ChatRoom; input: DifyChatSendInput }> = [];
  difyHandler: (
    room: ChatRoom,
    input: DifyChatSendInput,
  ) => Promise<DifyChatOutcome> = async () => ({
    ok: true,
    answer: "默认回复",
    conversationId: "conv-1",
  });

  protected override callDify(
    room: ChatRoom,
    input: DifyChatSendInput,
  ): Promise<DifyChatOutcome> {
    this.difyCalls.push({ room, input });
    return this.difyHandler(room, input);
  }
}

function setup(options: { config?: ConfigService } = {}) {
  const prisma = new FakePrisma();
  const chat = new FakeChat();
  const service = new TestableBotService(
    prisma as unknown as PrismaService,
    options.config ?? makeConfig(),
    chat as unknown as ChatService,
  );
  return { prisma, chat, service };
}

function collector() {
  const replies: ChatMessageView[] = [];
  const errors: Array<{ code: string; message: string }> = [];
  const callbacks: ChatBotReplyCallbacks = {
    onReply: (message) => replies.push(message),
    onError: (code, message) => errors.push({ code, message }),
  };
  return { replies, errors, callbacks };
}

const GUEST_ID = "3f8a1c2d-4b5e-4f6a-8b9c-0d1e2f3a4b5c";

function guestInput(
  content: string,
  overrides: Partial<ChatBotTriggerInput> = {},
): ChatBotTriggerInput {
  return {
    room: "public",
    senderKind: "guest",
    senderKey: GUEST_ID,
    senderName: "甲",
    ip: "1.1.1.1",
    content,
    ...overrides,
  };
}

function adminInput(
  content: string,
  overrides: Partial<ChatBotTriggerInput> = {},
): ChatBotTriggerInput {
  return {
    room: "admin",
    senderKind: "user",
    senderKey: "u1",
    senderName: "小明",
    username: "bob",
    ip: "2.2.2.2",
    content,
    ...overrides,
  };
}

/** 聊天室「常在客服」服务单测（JIANGLIUER-570）：触发/检查链/限流/并发/会话映射/Dify 重试。 */
describe("ChatBotService 触发解析与基础", () => {
  test("普通消息不触发；bot 消息不触发（双保险）；均不调 Dify", async () => {
    const { service, chat } = setup();
    const c1 = collector();
    await service.handleTrigger(guestInput("普通消息 @ 客服"), c1.callbacks);
    const c2 = collector();
    await service.handleTrigger(
      guestInput("@客服 你好", { senderKind: "bot" }),
      c2.callbacks,
    );
    expect(service.difyCalls).toHaveLength(0);
    expect(chat.createCalls).toHaveLength(0);
    expect(c1.replies).toHaveLength(0);
    expect(c1.errors).toHaveLength(0);
    expect(c2.replies).toHaveLength(0);
    expect(c2.errors).toHaveLength(0);
  });

  test("@客服 后无文本：只对触发者报 BOT_BAD_TRIGGER，不调 Dify", async () => {
    const { service } = setup();
    for (const content of ["@客服", "@客服   ", "请问 @客服"]) {
      const c = collector();
      await service.handleTrigger(guestInput(content), c.callbacks);
      expect(c.errors).toEqual([
        { code: "BOT_BAD_TRIGGER", message: CHAT_BOT_MESSAGES.badTrigger },
      ]);
      expect(c.replies).toHaveLength(0);
    }
    expect(service.difyCalls).toHaveLength(0);
  });

  test("成功路径：前置文本忽略、取 @客服 后文本作 query；bot 落库并回调广播；映射 upsert", async () => {
    const { service, chat, prisma } = setup();
    const c = collector();
    const now = new Date(2026, 11, 31, 15, 30, 0).getTime();
    await service.handleTrigger(
      guestInput("你好 @客服 怎么联系站长"),
      c.callbacks,
      now,
    );
    expect(service.difyCalls).toHaveLength(1);
    expect(service.difyCalls[0]).toEqual({
      room: "public",
      input: {
        query: "怎么联系站长",
        user: `guest:${GUEST_ID}`,
        inputs: { nickname: "甲" },
      },
    });
    expect(chat.countCalls[0]).toEqual(new Date(2026, 11, 31, 0, 0, 0));
    expect(chat.createCalls).toEqual([
      {
        room: "public",
        senderKind: "bot",
        guestId: null,
        userId: null,
        senderName: "客服",
        content: "默认回复",
      },
    ]);
    expect(c.replies).toHaveLength(1);
    expect(c.replies[0]).toMatchObject({
      senderKind: "bot",
      senderName: "客服",
      content: "默认回复",
    });
    expect(c.errors).toHaveLength(0);
    expect(prisma.conversations).toEqual([
      {
        id: "conv-row-1",
        room: "public",
        principalKey: `guest:${GUEST_ID}`,
        conversationId: "conv-1",
      },
    ]);
  });

  test("后台用户：principalKey=user:<id>，inputs 带 nickname + username，走后台 key", async () => {
    const { service, prisma } = setup();
    prisma.setting = { chatBotEnabled: true, chatBotDailyLimit: 200 };
    const c = collector();
    await service.handleTrigger(adminInput("@客服 怎么建专辑"), c.callbacks);
    expect(service.difyCalls[0]).toEqual({
      room: "admin",
      input: {
        query: "怎么建专辑",
        user: "user:u1",
        inputs: { nickname: "小明", username: "bob" },
      },
    });
    expect(c.replies).toHaveLength(1);
  });

  test("回答规范化并截断到 ≤4000 码点", async () => {
    const { service, chat } = setup();
    service.difyHandler = async () => ({
      ok: true,
      answer: `  开头\r\n${"字".repeat(5000)}`,
      conversationId: "conv-1",
    });
    const c = collector();
    await service.handleTrigger(guestInput("@客服 长回答"), c.callbacks);
    const content = chat.createCalls[0]?.content ?? "";
    expect([...content]).toHaveLength(CHAT_BOT_ANSWER_MAX_LENGTH);
    expect(content.startsWith("开头\n字")).toBe(true);
    expect(content).not.toContain("\r");
  });

  test("Dify 返回空回答：BOT_UNAVAILABLE，不落库不广播", async () => {
    const { service, chat } = setup();
    service.difyHandler = async () => ({
      ok: true,
      answer: "  \n ",
      conversationId: "conv-1",
    });
    const c = collector();
    await service.handleTrigger(guestInput("@客服 空回答"), c.callbacks);
    expect(c.errors).toEqual([
      { code: "BOT_UNAVAILABLE", message: CHAT_BOT_MESSAGES.unavailable },
    ]);
    expect(chat.createCalls).toHaveLength(0);
  });
});

describe("ChatBotService 检查链：开关/Key/每日上限/限流/并发", () => {
  test("开关关闭：BOT_DISABLED，不调 Dify", async () => {
    const { prisma, service } = setup();
    prisma.setting = { chatBotEnabled: false, chatBotDailyLimit: 200 };
    const c = collector();
    await service.handleTrigger(guestInput("@客服 你好"), c.callbacks);
    expect(c.errors).toEqual([
      { code: "BOT_DISABLED", message: CHAT_BOT_MESSAGES.disabled },
    ]);
    expect(service.difyCalls).toHaveLength(0);
  });

  test("对应房间 API key 缺失：该房间 BOT_DISABLED，另一房间不受影响", async () => {
    const { service } = setup({
      config: makeConfig({ DIFY_FRONT_CHAT_API_KEY: "  " }),
    });
    const front = collector();
    await service.handleTrigger(guestInput("@客服 你好"), front.callbacks);
    expect(front.errors).toEqual([
      { code: "BOT_DISABLED", message: CHAT_BOT_MESSAGES.disabled },
    ]);
    const admin = collector();
    await service.handleTrigger(adminInput("@客服 你好"), admin.callbacks);
    expect(admin.replies).toHaveLength(1);
    expect(service.difyCalls).toHaveLength(1);
  });

  test("每日上限：当日 bot 消息数达到上限后 BOT_LIMITED（跨房间计数由 countBotMessagesSince 提供）", async () => {
    const { prisma, chat, service } = setup();
    prisma.setting = { chatBotEnabled: true, chatBotDailyLimit: 2 };
    chat.botMessageCount = 2;
    const c = collector();
    await service.handleTrigger(guestInput("@客服 你好"), c.callbacks);
    expect(c.errors).toEqual([
      { code: "BOT_LIMITED", message: CHAT_BOT_MESSAGES.dailyLimit },
    ]);
    expect(service.difyCalls).toHaveLength(0);
    // 未达上限则放行
    chat.botMessageCount = 1;
    const c2 = collector();
    await service.handleTrigger(guestInput("@客服 你好"), c2.callbacks);
    expect(c2.replies).toHaveLength(1);
  });

  test("前台单访客 3 次/分：第 4 次 BOT_LIMITED；被拒不占额度", async () => {
    const { service } = setup();
    const now = 100_000;
    for (let index = 0; index < 3; index += 1) {
      const c = collector();
      await service.handleTrigger(
        guestInput(`@客服 问题${index}`),
        c.callbacks,
        now,
      );
      expect(c.replies).toHaveLength(1);
    }
    const limited = collector();
    await service.handleTrigger(
      guestInput("@客服 问题4"),
      limited.callbacks,
      now + 1_000,
    );
    expect(limited.errors[0]?.code).toBe("BOT_LIMITED");
    expect(service.difyCalls).toHaveLength(3);
  });

  test("前台 per-IP 6 次/分：同 IP 第 7 个访客被拒，换 IP 放行", async () => {
    const { service } = setup();
    const now = 200_000;
    for (let index = 0; index < 6; index += 1) {
      const c = collector();
      await service.handleTrigger(
        guestInput("@客服 你好", {
          senderKey: `guest-${index}`,
          ip: "9.9.9.9",
        }),
        c.callbacks,
        now,
      );
      expect(c.replies).toHaveLength(1);
    }
    const blocked = collector();
    await service.handleTrigger(
      guestInput("@客服 你好", { senderKey: "guest-6", ip: "9.9.9.9" }),
      blocked.callbacks,
      now + 100,
    );
    expect(blocked.errors[0]?.code).toBe("BOT_LIMITED");
    const otherIp = collector();
    await service.handleTrigger(
      guestInput("@客服 你好", { senderKey: "guest-6", ip: "8.8.8.8" }),
      otherIp.callbacks,
      now + 200,
    );
    expect(otherIp.replies).toHaveLength(1);
  });

  test("后台单用户 10 次/分；后台不计 per-IP", async () => {
    const { service } = setup();
    const now = 300_000;
    for (let index = 0; index < 10; index += 1) {
      const c = collector();
      await service.handleTrigger(
        adminInput(`@客服 问题${index}`, { ip: "7.7.7.7" }),
        c.callbacks,
        now,
      );
      expect(c.replies).toHaveLength(1);
    }
    const limited = collector();
    await service.handleTrigger(
      adminInput("@客服 问题11", { ip: "7.7.7.7" }),
      limited.callbacks,
      now + 100,
    );
    expect(limited.errors[0]?.code).toBe("BOT_LIMITED");
    // 同 IP 另一后台用户不受影响
    const other = collector();
    await service.handleTrigger(
      adminInput("@客服 你好", { senderKey: "u2", ip: "7.7.7.7" }),
      other.callbacks,
      now + 200,
    );
    expect(other.replies).toHaveLength(1);
  });

  test("同主体并发锁：在飞时第二问立刻 BOT_BUSY 且不占额度；结束后放行", async () => {
    const { service } = setup();
    let resolveFirst: (outcome: DifyChatOutcome) => void = () => undefined;
    const firstPending = new Promise<DifyChatOutcome>((resolve) => {
      resolveFirst = resolve;
    });
    let calls = 0;
    service.difyHandler = () => {
      calls += 1;
      if (calls === 1) {
        return firstPending;
      }
      return Promise.resolve({
        ok: true,
        answer: "再次回复",
        conversationId: "conv-2",
      });
    };
    const c1 = collector();
    const c2 = collector();
    const p1 = service.handleTrigger(
      guestInput("@客服 第一问"),
      c1.callbacks,
      1_000,
    );
    const p2 = service.handleTrigger(
      guestInput("@客服 第二问"),
      c2.callbacks,
      1_000,
    );
    await p2;
    expect(c2.errors).toEqual([
      { code: "BOT_BUSY", message: CHAT_BOT_MESSAGES.busy },
    ]);
    resolveFirst({ ok: true, answer: "第一答", conversationId: "conv-1" });
    await p1;
    expect(c1.replies).toHaveLength(1);

    // 不同主体不被锁
    const otherGuest = collector();
    const pOther = service.handleTrigger(
      guestInput("@客服 同时问", { senderKey: "guest-other", ip: "3.3.3.3" }),
      otherGuest.callbacks,
      1_000,
    );
    await pOther;
    expect(otherGuest.replies).toHaveLength(1);

    // BOT_BUSY 未占额度：同一主体仍可再发 2 次（前台 3 次/分共 3 次）
    const c3 = collector();
    await service.handleTrigger(
      guestInput("@客服 第三问"),
      c3.callbacks,
      1_100,
    );
    expect(c3.replies).toHaveLength(1);
    const c4 = collector();
    await service.handleTrigger(
      guestInput("@客服 第四问"),
      c4.callbacks,
      1_200,
    );
    expect(c4.replies).toHaveLength(1);
    const c5 = collector();
    await service.handleTrigger(
      guestInput("@客服 第五问"),
      c5.callbacks,
      1_300,
    );
    expect(c5.errors[0]?.code).toBe("BOT_LIMITED");
  });
});

describe("ChatBotService 会话映射与 Dify 失败处理", () => {
  test("已有会话映射：带 conversation_id 调 Dify，成功后更新为最新 conversation_id", async () => {
    const { service, prisma } = setup();
    prisma.conversations.push({
      id: "row-1",
      room: "public",
      principalKey: `guest:${GUEST_ID}`,
      conversationId: "conv-old",
    });
    service.difyHandler = async (_room, input) => {
      expect(input.conversationId).toBe("conv-old");
      return { ok: true, answer: "续聊回复", conversationId: "conv-new" };
    };
    const c = collector();
    await service.handleTrigger(guestInput("@客服 上次问过"), c.callbacks);
    expect(c.replies).toHaveLength(1);
    expect(prisma.conversations).toHaveLength(1);
    expect(prisma.conversations[0]?.conversationId).toBe("conv-new");
  });

  test("不同主体独立会话：另一个访客不带 conversation_id", async () => {
    const { service, prisma } = setup();
    prisma.conversations.push({
      id: "row-1",
      room: "public",
      principalKey: `guest:${GUEST_ID}`,
      conversationId: "conv-old",
    });
    const c = collector();
    await service.handleTrigger(
      guestInput("@客服 你好", { senderKey: "guest-other", ip: "3.3.3.3" }),
      c.callbacks,
    );
    expect(service.difyCalls[0]?.input.conversationId).toBeUndefined();
  });

  test("conversation_completed 400：清映射、不带 conversation_id 重试一次并保存新会话", async () => {
    const { service, prisma } = setup();
    prisma.conversations.push({
      id: "row-1",
      room: "public",
      principalKey: `guest:${GUEST_ID}`,
      conversationId: "conv-old",
    });
    let calls = 0;
    service.difyHandler = async (_room, input) => {
      calls += 1;
      if (calls === 1) {
        expect(input.conversationId).toBe("conv-old");
        return { ok: false, code: "CONVERSATION_COMPLETED" };
      }
      expect(input.conversationId).toBeUndefined();
      return { ok: true, answer: "新会话回答", conversationId: "conv-new" };
    };
    const c = collector();
    await service.handleTrigger(guestInput("@客服 续聊"), c.callbacks, 1_000);
    expect(service.difyCalls).toHaveLength(2);
    expect(c.replies[0]?.content).toBe("新会话回答");
    expect(prisma.conversations).toEqual([
      {
        id: "conv-row-1",
        room: "public",
        principalKey: `guest:${GUEST_ID}`,
        conversationId: "conv-new",
      },
    ]);
  });

  test("重试仍失败（conversation_completed 或无映射）：BOT_UNAVAILABLE，不落库", async () => {
    const { service, prisma, chat } = setup();
    prisma.conversations.push({
      id: "row-1",
      room: "public",
      principalKey: `guest:${GUEST_ID}`,
      conversationId: "conv-old",
    });
    service.difyHandler = async () => ({
      ok: false,
      code: "CONVERSATION_COMPLETED",
    });
    const c = collector();
    await service.handleTrigger(guestInput("@客服 续聊"), c.callbacks, 1_000);
    expect(service.difyCalls).toHaveLength(2);
    expect(c.errors).toEqual([
      { code: "BOT_UNAVAILABLE", message: CHAT_BOT_MESSAGES.unavailable },
    ]);
    expect(chat.createCalls).toHaveLength(0);
    expect(prisma.conversations).toHaveLength(0);
  });

  test("无映射时收到 conversation_completed：不重试，直接 BOT_UNAVAILABLE", async () => {
    const { service } = setup();
    service.difyHandler = async () => ({
      ok: false,
      code: "CONVERSATION_COMPLETED",
    });
    const c = collector();
    await service.handleTrigger(guestInput("@客服 你好"), c.callbacks, 1_000);
    expect(service.difyCalls).toHaveLength(1);
    expect(c.errors[0]?.code).toBe("BOT_UNAVAILABLE");
  });

  test("Dify 超时/非 2xx：BOT_UNAVAILABLE，不落库不广播", async () => {
    const { service, chat } = setup();
    for (const outcome of [
      { ok: false, code: "TIMEOUT" },
      { ok: false, code: "HTTP_ERROR", status: 502, detail: "bad gateway" },
    ] as const) {
      service.difyHandler = async () => outcome;
      const c = collector();
      await service.handleTrigger(
        guestInput(`@客服 ${outcome.code}`),
        c.callbacks,
        1_000,
      );
      expect(c.errors).toEqual([
        { code: "BOT_UNAVAILABLE", message: CHAT_BOT_MESSAGES.unavailable },
      ]);
      expect(c.replies).toHaveLength(0);
    }
    expect(chat.createCalls).toHaveLength(0);
  });

  test("会话映射写入失败不影响回复送达", async () => {
    const { service, prisma, chat } = setup();
    prisma.chatBotConversation.upsert = async () => {
      throw new Error("db down");
    };
    const c = collector();
    await service.handleTrigger(guestInput("@客服 你好"), c.callbacks, 1_000);
    expect(c.replies).toHaveLength(1);
    expect(chat.createCalls).toHaveLength(1);
  });

  test("未预期异常（如计数查询失败/落库失败）：BOT_UNAVAILABLE", async () => {
    const { service, chat } = setup();
    chat.failCount = true;
    const c1 = collector();
    await service.handleTrigger(guestInput("@客服 你好"), c1.callbacks, 1_000);
    expect(c1.errors).toEqual([
      { code: "BOT_UNAVAILABLE", message: CHAT_BOT_MESSAGES.unavailable },
    ]);

    const { service: service2, chat: chat2 } = setup();
    chat2.failCreate = true;
    const c2 = collector();
    await service2.handleTrigger(guestInput("@客服 你好"), c2.callbacks, 1_000);
    expect(c2.errors).toEqual([
      { code: "BOT_UNAVAILABLE", message: CHAT_BOT_MESSAGES.unavailable },
    ]);
  });
});

describe("ChatBotService 设置读写", () => {
  test("SiteSetting 缺省返回默认（开启 / 200）；updateSettings 落库并返回", async () => {
    const { service, prisma } = setup();
    expect(await service.getSettings()).toEqual({
      enabled: true,
      dailyLimit: CHAT_BOT_DEFAULT_DAILY_LIMIT,
    });
    expect(
      await service.updateSettings({ enabled: false, dailyLimit: 50 }),
    ).toEqual({ enabled: false, dailyLimit: 50 });
    expect(prisma.setting).toEqual({
      chatBotEnabled: false,
      chatBotDailyLimit: 50,
    });
    expect(await service.getSettings()).toEqual({
      enabled: false,
      dailyLimit: 50,
    });
  });
});
