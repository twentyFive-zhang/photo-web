import { describe, expect, test } from "bun:test";
import {
  CHAT_BOT_ERROR_CODES,
  CHAT_BOT_MENTION,
  CHAT_BOT_NAME,
  CHAT_MESSAGE_MAX_LENGTH,
  chatBotSettingsInputSchema,
  chatBotSettingsSchema,
  chatClientMessageSchema,
  chatErrorCodeSchema,
  chatGuestIdSchema,
  chatMessageSchema,
  chatNicknameSchema,
  chatSenderKindSchema,
  chatServerMessageSchema,
  containsBannedWord,
  isChatBotErrorCode,
  normalizeBannedWord,
  normalizeChatContent,
  parseBotTrigger,
  validateChatContent,
  validateChatContentInput,
  validateChatNickname,
} from "@photo/shared";

const GUEST_ID = "3f8a1c2d-4b5e-4f6a-8b9c-0d1e2f3a4b5c";

/** 聊天协议与校验（shared/chat.ts，JIANGLIUER-567）单测。 */
describe("聊天访客标识与昵称校验", () => {
  test("guestId 必须是 UUID 格式", () => {
    expect(chatGuestIdSchema.safeParse(GUEST_ID).success).toBe(true);
    for (const bad of ["", "abc", "not-a-uuid", "12345678-1234-1234-1234"]) {
      expect(chatGuestIdSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("访客昵称：NFC + trim，1–20 码点，允许中文/emoji/保留名 admin（聊天非登录身份）", () => {
    expect(chatNicknameSchema.parse("  小明 ")).toBe("小明");
    expect(chatNicknameSchema.parse("cafe\u0301")).toBe("café");
    expect(chatNicknameSchema.parse("😀".repeat(20))).toBe("😀".repeat(20));
    expect(chatNicknameSchema.safeParse("字".repeat(21)).success).toBe(false);
    expect(chatNicknameSchema.safeParse("admin").success).toBe(true);
    expect(chatNicknameSchema.safeParse("小明·摄影").success).toBe(true);
  });

  test("访客昵称必填且拒绝控制/零宽/双向/不可见填充字符与纯组合符号", () => {
    expect(chatNicknameSchema.safeParse("").success).toBe(false);
    expect(chatNicknameSchema.safeParse("   ").success).toBe(false);
    for (const bad of [
      "小\u200B明",
      "\u202Eab",
      "a\nb",
      "a\tb",
      "\u3164",
      "\u2800",
      "\u0301",
      "👨\u200D👩\u200D👧",
    ]) {
      expect(chatNicknameSchema.safeParse(bad).success).toBe(false);
      expect(validateChatNickname(bad.trim())).not.toBeNull();
    }
    expect(validateChatNickname("小明")).toBeNull();
  });
});

describe("聊天消息正文校验", () => {
  test("规范化：NFC、\\r\\n / \\r → \\n、去首尾空白，保留内部换行与 emoji", () => {
    expect(normalizeChatContent("  a\r\nb\rc  ")).toBe("a\nb\nc");
    expect(normalizeChatContent("cafe\u0301")).toBe("café");
    expect(normalizeChatContent(" 第一行\n😀 ")).toBe("第一行\n😀");
  });

  test("长度按 Unicode 码点计：500 允许、501 拒绝", () => {
    expect(
      validateChatContent("字".repeat(CHAT_MESSAGE_MAX_LENGTH)),
    ).toBeNull();
    expect(validateChatContent("字".repeat(501))).not.toBeNull();
    expect(validateChatContent("😀".repeat(500))).toBeNull();
    expect(validateChatContent("😀".repeat(501))).not.toBeNull();
  });

  test("拒绝空/全空白/控制字符/零宽字符；允许换行与制表符；HTML 不剥除（前端转义渲染）", () => {
    expect(validateChatContent("")).not.toBeNull();
    expect(validateChatContent("   ")).not.toBeNull();
    expect(validateChatContent("\n\t")).not.toBeNull();
    expect(validateChatContent("a\nb\tc")).toBeNull();
    expect(validateChatContent("a\u0000b")).not.toBeNull();
    expect(validateChatContent("小\u200B明")).not.toBeNull();
    expect(validateChatContent("<script>alert(1)</script>")).toBeNull();
    expect(validateChatContentInput("  <b>hi</b>\r\n第二行 ")).toEqual({
      content: "<b>hi</b>\n第二行",
      error: null,
    });
  });
});

describe("敏感词匹配", () => {
  test("规范化：NFC + trim + 小写", () => {
    expect(normalizeBannedWord("  BadWord ")).toBe("badword");
  });

  test("忽略大小写子串匹配；空词表不命中", () => {
    expect(containsBannedWord("hello", [])).toBe(false);
    expect(containsBannedWord("这是 BadWord 测试", ["badword"])).toBe(true);
    expect(containsBannedWord("普通内容", ["坏词"])).toBe(false);
    expect(containsBannedWord("有坏词出现", [" 坏词 "])).toBe(true);
  });
});

describe("聊天协议 schema", () => {
  test("客户端消息：join/send/history/ping/pong 校验", () => {
    expect(
      chatClientMessageSchema.safeParse({
        type: "join",
        room: "public",
        guestId: GUEST_ID,
        nickname: " 小明 ",
      }).success,
    ).toBe(true);
    const join = chatClientMessageSchema.parse({
      type: "join",
      room: "public",
      guestId: GUEST_ID,
      nickname: " 小明 ",
    });
    expect(join.type === "join" && join.nickname).toBe("小明");
    expect(
      chatClientMessageSchema.safeParse({
        type: "join",
        room: "public",
        guestId: "bad",
        nickname: "小明",
      }).success,
    ).toBe(false);
    expect(
      chatClientMessageSchema.safeParse({
        type: "join",
        room: "admin",
      }).success,
    ).toBe(true);
    expect(
      chatClientMessageSchema.safeParse({ type: "send", content: "hi" })
        .success,
    ).toBe(true);
    expect(
      chatClientMessageSchema.safeParse({
        type: "history",
        before: "msg_1",
        limit: 30,
      }).success,
    ).toBe(true);
    expect(
      chatClientMessageSchema.safeParse({ type: "history", limit: 0 }).success,
    ).toBe(false);
    expect(
      chatClientMessageSchema.safeParse({ type: "ping", t: 1 }).success,
    ).toBe(true);
    expect(chatClientMessageSchema.safeParse({ type: "unknown" }).success).toBe(
      false,
    );
  });

  test("服务端消息：welcome/msg/deleted/history/presence/error 校验", () => {
    const message = {
      id: "m1",
      room: "public",
      senderKind: "guest",
      senderKey: GUEST_ID,
      senderName: "小明",
      content: "你好",
      createdAt: "2026-12-30T00:00:00.000Z",
      deleted: false,
    };
    expect(chatMessageSchema.safeParse(message).success).toBe(true);
    expect(
      chatServerMessageSchema.safeParse({
        type: "welcome",
        room: "public",
        senderKind: "guest",
        senderKey: GUEST_ID,
        senderName: "小明",
        canModerate: false,
        online: 1,
        messages: [message],
        hasMore: false,
        catchup: false,
      }).success,
    ).toBe(true);
    expect(
      chatServerMessageSchema.safeParse({ type: "msg", message }).success,
    ).toBe(true);
    expect(
      chatServerMessageSchema.safeParse({ type: "deleted", id: "m1" }).success,
    ).toBe(true);
    expect(
      chatServerMessageSchema.safeParse({
        type: "history",
        messages: [],
        hasMore: false,
        nextBefore: null,
      }).success,
    ).toBe(true);
    expect(
      chatServerMessageSchema.safeParse({
        type: "error",
        code: "RATE_LIMITED",
        message: "太快了",
      }).success,
    ).toBe(true);
    expect(
      chatServerMessageSchema.safeParse({
        type: "error",
        code: "NOPE",
        message: "x",
      }).success,
    ).toBe(false);
  });
});

describe("聊天室客服（JIANGLIUER-570）：触发解析 / 错误码 / 设置 schema", () => {
  test("含 @客服 才触发，取第一个 @客服 之后的文本作 query（去首尾空白）", () => {
    expect(CHAT_BOT_MENTION).toBe("@客服");
    expect(CHAT_BOT_NAME).toBe("客服");
    expect(parseBotTrigger("普通消息")).toEqual({
      triggered: false,
      query: "",
    });
    expect(parseBotTrigger("@客服 怎么联系站长")).toEqual({
      triggered: true,
      query: "怎么联系站长",
    });
    expect(parseBotTrigger("你好 @客服   怎么联系站长 ")).toEqual({
      triggered: true,
      query: "怎么联系站长",
    });
    expect(parseBotTrigger("@客服")).toEqual({ triggered: true, query: "" });
    expect(parseBotTrigger("  @客服   ")).toEqual({
      triggered: true,
      query: "",
    });
    expect(parseBotTrigger("@客服 第一问 @客服 第二问")).toEqual({
      triggered: true,
      query: "第一问 @客服 第二问",
    });
    expect(parseBotTrigger("找客服聊天")).toEqual({
      triggered: false,
      query: "",
    });
  });

  test("senderKind 支持 bot；BOT_* 错误码进入协议且可判别", () => {
    expect(chatSenderKindSchema.parse("bot")).toBe("bot");
    expect(
      chatMessageSchema.safeParse({
        id: "m1",
        room: "public",
        senderKind: "bot",
        senderKey: "bot",
        senderName: "客服",
        content: "回答",
        createdAt: "2026-12-31T00:00:00.000Z",
        deleted: false,
      }).success,
    ).toBe(true);
    for (const code of [
      "BOT_DISABLED",
      "BOT_LIMITED",
      "BOT_UNAVAILABLE",
      "BOT_BAD_TRIGGER",
      "BOT_BUSY",
    ] as const) {
      expect(CHAT_BOT_ERROR_CODES).toContain(code);
      expect(chatErrorCodeSchema.safeParse(code).success).toBe(true);
      expect(isChatBotErrorCode(code)).toBe(true);
      expect(
        chatServerMessageSchema.safeParse({
          type: "error",
          code,
          message: "x",
        }).success,
      ).toBe(true);
    }
    expect(isChatBotErrorCode("RATE_LIMITED")).toBe(false);
    expect(isChatBotErrorCode("BOT_OTHER")).toBe(false);
  });

  test("客服设置 schema：enabled 布尔 + dailyLimit 正整数（1..上限）", () => {
    expect(
      chatBotSettingsInputSchema.parse({ enabled: true, dailyLimit: 200 }),
    ).toEqual({ enabled: true, dailyLimit: 200 });
    expect(
      chatBotSettingsSchema.safeParse({ enabled: false, dailyLimit: 1 })
        .success,
    ).toBe(true);
    for (const bad of [
      { enabled: true, dailyLimit: 0 },
      { enabled: true, dailyLimit: -1 },
      { enabled: true, dailyLimit: 1.5 },
      { enabled: true, dailyLimit: 100_001 },
      { enabled: "yes", dailyLimit: 10 },
      { enabled: true },
      { dailyLimit: 10 },
    ]) {
      expect(chatBotSettingsInputSchema.safeParse(bad).success).toBe(false);
    }
  });
});
