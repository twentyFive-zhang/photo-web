import { describe, expect, test } from "bun:test";
import type { ChatMessageView, ChatServerMessage } from "@photo/shared";
import {
  ChatClient,
  type ChatClientStatus,
  type ChatSocketLike,
  resolveChatWsUrl,
} from "./chat-client";
import { buildChatItems, isOwnMessage, mergeChatMessages } from "./chat-items";

class FakeSocket implements ChatSocketLike {
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    if (this.readyState !== 1) {
      throw new Error("socket not open");
    }
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }

  serverOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  serverMessage(data: unknown): void {
    this.onmessage?.({ data });
  }

  serverClose(code?: number, reason?: string): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  sentJson(): Record<string, unknown>[] {
    return this.sent.map((item) => JSON.parse(item) as Record<string, unknown>);
  }
}

class FakeTimers {
  now = 0;
  private nextId = 1;
  private timers = new Map<number, { at: number; handler: () => void }>();

  setTimeout = (handler: () => void, timeout: number): unknown => {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { at: this.now + timeout, handler });
    return id;
  };

  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) {
        break;
      }
      const [id, timer] = due;
      this.timers.delete(id);
      this.now = timer.at;
      timer.handler();
    }
    this.now = target;
  }

  pendingDelays(): number[] {
    return [...this.timers.values()]
      .map((timer) => timer.at - this.now)
      .sort((a, b) => a - b);
  }
}

interface Harness {
  sockets: FakeSocket[];
  statuses: ChatClientStatus[];
  events: ChatServerMessage[];
  timers: FakeTimers;
  client: ChatClient;
}

function createHarness(
  options: {
    lastMessageId?: string | null;
    join?: { room: "public" | "admin"; guestId?: string; nickname?: string };
    maxReconnectDelayMs?: number;
    heartbeatIntervalMs?: number;
  } = {},
): Harness {
  const sockets: FakeSocket[] = [];
  const statuses: ChatClientStatus[] = [];
  const events: ChatServerMessage[] = [];
  const timers = new FakeTimers();
  const client = new ChatClient({
    url: "ws://localhost:3001/api/chat/ws",
    join: options.join ?? {
      room: "public",
      guestId: "guest-1",
      nickname: "游客",
    },
    onEvent: (message) => events.push(message),
    onStatus: (status) => statuses.push(status),
    getLastMessageId: () => options.lastMessageId ?? null,
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    setTimeoutFn: timers.setTimeout,
    clearTimeoutFn: timers.clearTimeout,
    ...(options.maxReconnectDelayMs !== undefined
      ? { maxReconnectDelayMs: options.maxReconnectDelayMs }
      : {}),
    ...(options.heartbeatIntervalMs !== undefined
      ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
      : {}),
  });
  return { sockets, statuses, events, timers, client };
}

describe("ChatClient", () => {
  test("连接后发送 join（公开房间带 guestId + 昵称，无 lastMessageId）", () => {
    const harness = createHarness();
    const { client, sockets, statuses } = harness;
    expect(client.getStatus()).toBe("idle");

    client.connect();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe("ws://localhost:3001/api/chat/ws");
    expect(statuses).toEqual(["connecting"]);

    // 未 OPEN 时不能发消息
    expect(client.send("hi")).toBe(false);
    expect(client.requestHistory()).toBe(false);

    sockets[0]?.serverOpen();
    expect(client.getStatus()).toBe("connected");
    expect(statuses).toEqual(["connecting", "connected"]);
    expect(client.isOpen()).toBe(true);
    expect(sockets[0]?.sentJson()).toEqual([
      { type: "join", room: "public", guestId: "guest-1", nickname: "游客" },
    ]);

    // 重复 connect 幂等
    client.connect();
    expect(sockets).toHaveLength(1);
  });

  test("重连 join 携带 lastMessageId 用于断线补拉", () => {
    const harness = createHarness({ lastMessageId: "msg-42" });
    harness.client.connect();
    harness.sockets[0]?.serverOpen();
    expect(harness.sockets[0]?.sentJson()[0]).toEqual({
      type: "join",
      room: "public",
      guestId: "guest-1",
      nickname: "游客",
      lastMessageId: "msg-42",
    });
  });

  test("send 生成 clientId；requestHistory 透传 before/limit", () => {
    const harness = createHarness();
    harness.client.connect();
    const socket = harness.sockets[0];
    socket?.serverOpen();

    expect(harness.client.send("你好")).toBe(true);
    const sendPayload = socket?.sentJson()[1];
    expect(sendPayload?.type).toBe("send");
    expect(sendPayload?.content).toBe("你好");
    expect(typeof sendPayload?.clientId).toBe("string");

    expect(harness.client.requestHistory("msg-1", 20)).toBe(true);
    expect(socket?.sentJson()[2]).toEqual({
      type: "history",
      before: "msg-1",
      limit: 20,
    });
    expect(harness.client.requestHistory()).toBe(true);
    expect(socket?.sentJson()[3]).toEqual({ type: "history" });
  });

  test("服务端 ping 自动回 pong；事件转发、非法消息忽略", () => {
    const harness = createHarness();
    harness.client.connect();
    const socket = harness.sockets[0];
    socket?.serverOpen();

    socket?.serverMessage(JSON.stringify({ type: "ping", t: 123 }));
    expect(socket?.sentJson().at(-1)).toEqual({ type: "pong", t: 123 });
    expect(harness.events).toHaveLength(0);

    socket?.serverMessage("not json");
    socket?.serverMessage(JSON.stringify({ type: "unknown" }));
    socket?.serverMessage(JSON.stringify({ nope: true }));
    expect(harness.events).toHaveLength(0);

    const presence = { type: "presence", room: "public", online: 3 };
    socket?.serverMessage(JSON.stringify(presence));
    expect(harness.events).toEqual([presence as ChatServerMessage]);
  });

  test("心跳每 30s 发送 ping，关闭后停止", () => {
    const harness = createHarness();
    harness.client.connect();
    const socket = harness.sockets[0];
    socket?.serverOpen();
    const before = socket?.sentJson().length ?? 0;

    harness.timers.advance(29_999);
    expect(socket?.sentJson().length).toBe(before);
    harness.timers.advance(1);
    const firstPing = socket?.sentJson().at(-1);
    expect(firstPing?.type).toBe("ping");
    expect(typeof firstPing?.t).toBe("number");

    harness.timers.advance(30_000);
    expect(socket?.sentJson().at(-1)?.type).toBe("ping");
    expect(harness.timers.pendingDelays()).toEqual([30_000]);

    harness.client.close();
    expect(harness.timers.pendingDelays()).toEqual([]);
    const sentAfterClose = socket?.sentJson().length;
    harness.timers.advance(120_000);
    expect(socket?.sentJson().length).toBe(sentAfterClose);
    expect(harness.sockets).toHaveLength(1);
  });

  test("断线指数退避重连（1s → 2s → 4s → 封顶），连接成功重置计数", () => {
    const harness = createHarness({ maxReconnectDelayMs: 3_000 });
    const { client, sockets, statuses, timers } = harness;
    client.connect();
    sockets[0]?.serverOpen();

    sockets[0]?.serverClose(1006);
    expect(client.getStatus()).toBe("reconnecting");
    expect(timers.pendingDelays()).toEqual([1_000]);

    timers.advance(1_000);
    expect(sockets).toHaveLength(2);
    expect(statuses.at(-1)).toBe("reconnecting");

    sockets[1]?.serverClose(1006);
    expect(timers.pendingDelays()).toEqual([2_000]);
    timers.advance(2_000);
    expect(sockets).toHaveLength(3);

    sockets[2]?.serverClose(1006);
    expect(timers.pendingDelays()).toEqual([3_000]);
    timers.advance(3_000);
    expect(sockets).toHaveLength(4);

    sockets[3]?.serverClose(1006);
    expect(timers.pendingDelays()).toEqual([3_000]);
    timers.advance(3_000);
    expect(sockets).toHaveLength(5);

    // 连上后重置退避
    sockets[4]?.serverOpen();
    expect(client.getStatus()).toBe("connected");
    sockets[4]?.serverClose(1006);
    expect(timers.pendingDelays()).toEqual([1_000]);
  });

  test("4401/4403 致命关闭码不再重连", () => {
    for (const code of [4401, 4403]) {
      const harness = createHarness();
      harness.client.connect();
      harness.sockets[0]?.serverOpen();
      harness.sockets[0]?.serverClose(code);
      expect(harness.client.getStatus()).toBe("closed");
      expect(harness.timers.pendingDelays()).toEqual([]);
      harness.timers.advance(60_000);
      expect(harness.sockets).toHaveLength(1);
    }
  });

  test("close 取消重连并关闭连接；重连等待中也不留定时器", () => {
    const harness = createHarness();
    harness.client.connect();
    harness.sockets[0]?.serverOpen();
    harness.sockets[0]?.serverClose(1006);
    expect(harness.timers.pendingDelays()).toEqual([1_000]);

    harness.client.close();
    expect(harness.client.getStatus()).toBe("closed");
    expect(harness.timers.pendingDelays()).toEqual([]);
    harness.timers.advance(60_000);
    expect(harness.sockets).toHaveLength(1);

    // 重连等待中手动 close
    const second = createHarness();
    second.client.connect();
    second.sockets[0]?.serverOpen();
    second.sockets[0]?.serverClose(1006);
    second.client.close();
    expect(second.timers.pendingDelays()).toEqual([]);
    second.timers.advance(60_000);
    expect(second.sockets).toHaveLength(1);
  });

  test("reconnectWith 更新 join 参数并立即重连（重置退避）", () => {
    const harness = createHarness();
    harness.client.connect();
    harness.sockets[0]?.serverOpen();
    harness.client.send("before");
    // 制造一次失败让 attempt 非零
    harness.sockets[0]?.serverClose(1006);
    harness.timers.advance(1_000);
    expect(harness.sockets).toHaveLength(2);

    harness.client.reconnectWith({ nickname: "新昵称" });
    expect(harness.sockets).toHaveLength(3);
    expect(harness.sockets[1]?.closed).toEqual({
      code: 1000,
      reason: "rejoin",
    });
    expect(harness.sockets[2]?.closed).toBeNull();
    harness.sockets[2]?.serverOpen();
    expect(harness.sockets[2]?.sentJson()[0]).toEqual({
      type: "join",
      room: "public",
      guestId: "guest-1",
      nickname: "新昵称",
    });
  });

  test("访客改昵称 reconnectWith 携带 lastMessageId 与新昵称（同一 guestId 增量重连）", () => {
    const harness = createHarness({ lastMessageId: "msg-42" });
    harness.client.connect();
    harness.sockets[0]?.serverOpen();

    harness.client.reconnectWith({ nickname: "新昵称" });
    expect(harness.sockets).toHaveLength(2);
    expect(harness.sockets[0]?.closed).toEqual({
      code: 1000,
      reason: "rejoin",
    });
    // 旧连接的迟到事件已解绑，不会再进入 onEvent
    harness.sockets[0]?.serverMessage(
      JSON.stringify({ type: "presence", room: "public", online: 9 }),
    );
    expect(harness.events).toHaveLength(0);

    harness.sockets[1]?.serverOpen();
    expect(harness.sockets[1]?.sentJson()[0]).toEqual({
      type: "join",
      room: "public",
      guestId: "guest-1",
      nickname: "新昵称",
      lastMessageId: "msg-42",
    });
  });

  test("createSocket 抛错时进入退避重连而不是崩溃", () => {
    const timers = new FakeTimers();
    let calls = 0;
    const created: FakeSocket[] = [];
    const client = new ChatClient({
      url: "ws://localhost:3001/api/chat/ws",
      join: { room: "admin" },
      onEvent: () => undefined,
      createSocket: (url) => {
        calls += 1;
        if (calls === 1) {
          throw new Error("boom");
        }
        const socket = new FakeSocket(url);
        created.push(socket);
        return socket;
      },
      setTimeoutFn: timers.setTimeout,
      clearTimeoutFn: timers.clearTimeout,
    });
    client.connect();
    expect(calls).toBe(1);
    expect(client.getStatus()).toBe("reconnecting");
    expect(timers.pendingDelays()).toEqual([1_000]);
    timers.advance(1_000);
    expect(calls).toBe(2);
    expect(created).toHaveLength(1);
    created[0]?.serverOpen();
    expect(created[0]?.sentJson()[0]).toEqual({ type: "join", room: "admin" });
  });

  test("后台房间 join 不携带访客字段", () => {
    const harness = createHarness({ join: { room: "admin" } });
    harness.client.connect();
    harness.sockets[0]?.serverOpen();
    expect(harness.sockets[0]?.sentJson()[0]).toEqual({
      type: "join",
      room: "admin",
    });
  });
});

describe("resolveChatWsUrl", () => {
  test("wsUrlOverride 优先", () => {
    expect(resolveChatWsUrl("http://localhost:3001", "ws://custom/ws")).toBe(
      "ws://custom/ws",
    );
  });

  test("由 apiBase 推导同路径 WS 地址", () => {
    expect(resolveChatWsUrl("http://localhost:3001")).toBe(
      "ws://localhost:3001/api/chat/ws",
    );
    expect(resolveChatWsUrl("http://localhost:3001/")).toBe(
      "ws://localhost:3001/api/chat/ws",
    );
    expect(resolveChatWsUrl("https://photo.example.com")).toBe(
      "wss://photo.example.com/api/chat/ws",
    );
    expect(resolveChatWsUrl("https://photo.example.com/prefix/")).toBe(
      "wss://photo.example.com/prefix/api/chat/ws",
    );
    expect(resolveChatWsUrl("  http://localhost:3001  ")).toBe(
      "ws://localhost:3001/api/chat/ws",
    );
  });

  test("空 apiBase 回退同源（SSR 下为路径）", () => {
    const url = resolveChatWsUrl("");
    if (typeof window === "undefined") {
      expect(url).toBe("/api/chat/ws");
    } else {
      expect(url.endsWith("/api/chat/ws")).toBe(true);
    }
  });
});

describe("访客改昵称（WS 客户端 + 渲染判定）", () => {
  test("改昵称后旧消息保留旧 senderName 且在右侧，后续消息用新昵称且不触发未读", () => {
    const guestId = "11111111-1111-4111-8111-111111111111";
    const sockets: FakeSocket[] = [];
    const events: ChatServerMessage[] = [];
    let lastMessageId: string | null = null;
    const client = new ChatClient({
      url: "ws://localhost:3001/api/chat/ws",
      join: { room: "public", guestId, nickname: "旧昵称" },
      onEvent: (event) => events.push(event),
      getLastMessageId: () => lastMessageId,
      createSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
    });
    const oldOwn: ChatMessageView = {
      id: "m1",
      room: "public",
      senderKind: "guest",
      senderKey: guestId,
      senderName: "旧昵称",
      content: "改名前",
      createdAt: "2026-12-30T10:00:00.000Z",
      deleted: false,
    };

    // 改名前的会话：welcome 返回自己旧昵称的消息
    client.connect();
    sockets[0]?.serverOpen();
    sockets[0]?.serverMessage(
      JSON.stringify({
        type: "welcome",
        room: "public",
        senderKind: "guest",
        senderKey: guestId,
        senderName: "旧昵称",
        canModerate: false,
        online: 1,
        messages: [oldOwn],
        hasMore: false,
        catchup: false,
      } satisfies ChatServerMessage),
    );
    lastMessageId = oldOwn.id;

    // 改昵称：同一客户端增量重连，服务端按 lastMessageId 补拉
    client.reconnectWith({ nickname: "新昵称" });
    sockets[1]?.serverOpen();
    expect(sockets[1]?.sentJson()[0]).toEqual({
      type: "join",
      room: "public",
      guestId,
      nickname: "新昵称",
      lastMessageId: "m1",
    });
    const otherWhileAway: ChatMessageView = {
      ...oldOwn,
      id: "m2",
      senderKey: "22222222-2222-4222-8222-222222222222",
      senderName: "路人",
      content: "断线期间别人发的",
      createdAt: "2026-12-30T10:01:00.000Z",
    };
    sockets[1]?.serverMessage(
      JSON.stringify({
        type: "welcome",
        room: "public",
        senderKind: "guest",
        senderKey: guestId,
        senderName: "新昵称",
        canModerate: false,
        online: 2,
        messages: [otherWhileAway],
        hasMore: false,
        catchup: true,
      } satisfies ChatServerMessage),
    );
    lastMessageId = otherWhileAway.id;
    const newOwn: ChatMessageView = {
      ...oldOwn,
      id: "m3",
      senderName: "新昵称",
      content: "改名后",
      createdAt: "2026-12-30T10:02:00.000Z",
    };
    sockets[1]?.serverMessage(
      JSON.stringify({
        type: "msg",
        message: newOwn,
      } satisfies ChatServerMessage),
    );

    // 身份由 welcome 的 senderKey 决定（guestId），不随昵称变化
    const welcome = events.filter((event) => event.type === "welcome").at(-1);
    expect(welcome?.type).toBe("welcome");
    if (welcome?.type !== "welcome") {
      return;
    }
    const self = {
      senderKind: welcome.senderKind,
      senderKey: welcome.senderKey,
    };
    expect(self).toEqual({ senderKind: "guest", senderKey: guestId });
    expect(welcome.senderName).toBe("新昵称");

    const msgEvent = events.at(-1);
    expect(msgEvent?.type).toBe("msg");
    if (msgEvent?.type !== "msg") {
      return;
    }

    // catchup 增量与已有旧消息合并：旧消息保留发送时 senderName 快照且仍为本人
    const merged = mergeChatMessages([oldOwn], welcome.messages);
    const all = mergeChatMessages(merged, [msgEvent.message]);
    const items = buildChatItems(all, self);
    const ownFlags = items.flatMap((item) =>
      item.kind === "message" ? [item.own] : [],
    );
    expect(ownFlags).toEqual([true, false, true]);
    const senderNames = items.flatMap((item) =>
      item.kind === "message" ? [item.message.senderName] : [],
    );
    expect(senderNames).toEqual(["旧昵称", "路人", "新昵称"]);

    // 自己的后续消息（广播 msg）仍按 guestId 识别为本人 → 收起面板不累加未读
    expect(isOwnMessage(msgEvent.message, self)).toBe(true);
    // 昵称允许重名：同名但不同 guestId 不是本人
    const sameNameOther: ChatMessageView = {
      ...newOwn,
      id: "m4",
      senderKey: "22222222-2222-4222-8222-222222222222",
    };
    expect(isOwnMessage(sameNameOther, self)).toBe(false);
  });
});
