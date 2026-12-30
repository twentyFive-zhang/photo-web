import { describe, expect, test } from "bun:test";
import type { ChatMessageView } from "@photo/shared";
import {
  buildChatItems,
  dateKeyOf,
  formatChatDate,
  formatChatTime,
  isOwnMessage,
  mergeChatMessages,
} from "./chat-items";

function localDate(
  year: number,
  month: number,
  day: number,
  hour = 10,
  minute = 0,
): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

function message(
  id: string,
  overrides: Partial<ChatMessageView> = {},
): ChatMessageView {
  return {
    id,
    room: "public",
    senderKind: "guest",
    senderKey: "guest-1",
    senderName: "游客",
    content: `内容 ${id}`,
    createdAt: localDate(2026, 12, 30, 10, 0),
    deleted: false,
    ...overrides,
  };
}

describe("isOwnMessage", () => {
  test("身份为空或不同不算自己", () => {
    const own = message("m1");
    expect(isOwnMessage(own, null)).toBe(false);
    expect(
      isOwnMessage(own, { senderKind: "guest", senderKey: "guest-1" }),
    ).toBe(true);
    expect(
      isOwnMessage(own, { senderKind: "guest", senderKey: "guest-2" }),
    ).toBe(false);
    expect(
      isOwnMessage(own, { senderKind: "user", senderKey: "guest-1" }),
    ).toBe(false);
    expect(
      isOwnMessage(
        message("m2", { room: "admin", senderKind: "user", senderKey: "u1" }),
        { senderKind: "user", senderKey: "u1" },
      ),
    ).toBe(true);
  });
});

describe("日期时间格式化", () => {
  test("dateKeyOf / formatChatDate / formatChatTime", () => {
    const date = new Date(2026, 0, 5, 9, 7);
    expect(dateKeyOf(date)).toBe("2026-01-05");
    expect(formatChatDate(date)).toBe("2026年1月5日");
    expect(formatChatTime(date)).toBe("09:07");

    const late = new Date(2026, 11, 30, 23, 59);
    expect(formatChatDate(late)).toBe("2026年12月30日");
    expect(formatChatTime(late)).toBe("23:59");
  });
});

describe("buildChatItems", () => {
  const self = { senderKind: "guest" as const, senderKey: "guest-1" };

  test("空列表返回空", () => {
    expect(buildChatItems([], self)).toEqual([]);
  });

  test("跨天插入日期 Marker，同一天只插一次", () => {
    const items = buildChatItems(
      [
        message("m1", { createdAt: localDate(2026, 12, 29, 23, 50) }),
        message("m2", { createdAt: localDate(2026, 12, 29, 23, 55) }),
        message("m3", {
          createdAt: localDate(2026, 12, 30, 0, 5),
          senderKey: "guest-2",
          senderName: "路人",
        }),
      ],
      self,
    );
    expect(items.map((item) => item.kind)).toEqual([
      "date",
      "message",
      "message",
      "date",
      "message",
    ]);
    expect(items[0]).toEqual({
      kind: "date",
      key: "date-2026-12-29",
      dateKey: "2026-12-29",
      label: "2026年12月29日",
    });
    expect(items[3]).toEqual({
      kind: "date",
      key: "date-2026-12-30",
      dateKey: "2026-12-30",
      label: "2026年12月30日",
    });
    const first = items[1];
    const other = items[4];
    expect(first?.kind).toBe("message");
    if (first?.kind === "message") {
      expect(first.own).toBe(true);
    }
    if (other?.kind === "message") {
      expect(other.own).toBe(false);
    }
  });

  test("已撤回消息渲染为 Marker 项，不显示内容", () => {
    const items = buildChatItems(
      [
        message("m1"),
        message("m2", { deleted: true, content: "" }),
        message("m3", { senderKey: "guest-2" }),
      ],
      self,
    );
    expect(items.map((item) => item.kind)).toEqual([
      "date",
      "message",
      "recalled",
      "message",
    ]);
    expect(items[2]).toEqual({
      kind: "recalled",
      key: "recalled-m2",
      id: "m2",
    });
  });

  test("非法 createdAt 不插日期但消息照常渲染", () => {
    const items = buildChatItems(
      [message("m1", { createdAt: "not-a-date" })],
      self,
    );
    expect(items.map((item) => item.kind)).toEqual(["message"]);
  });
});

describe("访客改昵称后的本人识别", () => {
  test("历史与后续消息都按同一 guestId 识别为本人，旧消息保留发送时 senderName 快照", () => {
    const self = { senderKind: "guest" as const, senderKey: "guest-1" };
    const oldOwn = message("m1", {
      senderKey: "guest-1",
      senderName: "旧昵称",
    });
    const newOwn = message("m2", {
      senderKey: "guest-1",
      senderName: "新昵称",
    });
    // 昵称允许重名：同名但不同 guestId 的消息不是本人
    const sameNameOther = message("m3", {
      senderKey: "guest-2",
      senderName: "新昵称",
    });

    expect(isOwnMessage(oldOwn, self)).toBe(true);
    expect(isOwnMessage(newOwn, self)).toBe(true);
    expect(isOwnMessage(sameNameOther, self)).toBe(false);

    const items = buildChatItems([oldOwn, newOwn, sameNameOther], self);
    const flags = items.flatMap((item) =>
      item.kind === "message" ? [item.own] : [],
    );
    expect(flags).toEqual([true, true, false]);
    const names = items.flatMap((item) =>
      item.kind === "message" ? [item.message.senderName] : [],
    );
    expect(names).toEqual(["旧昵称", "新昵称", "新昵称"]);
  });
});

describe("mergeChatMessages", () => {
  test("按 id 去重（后到覆盖先到）并按时间升序", () => {
    const existing = [
      message("m2", { createdAt: localDate(2026, 12, 30, 10, 2) }),
      message("m1", { createdAt: localDate(2026, 12, 30, 10, 1) }),
    ];
    const incoming = [
      message("m2", {
        createdAt: localDate(2026, 12, 30, 10, 2),
        deleted: true,
        content: "",
      }),
      message("m3", { createdAt: localDate(2026, 12, 30, 10, 3) }),
    ];
    const merged = mergeChatMessages(existing, incoming);
    expect(merged.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
    expect(merged[1]?.deleted).toBe(true);
    expect(merged[1]?.content).toBe("");
    // 不修改入参
    expect(existing[0]?.deleted).toBe(false);
    expect(incoming).toHaveLength(2);
  });

  test("同一时间戳按 id 稳定排序", () => {
    const same = localDate(2026, 12, 30, 10, 0);
    const merged = mergeChatMessages(
      [
        message("b", { createdAt: same }),
        message("a", { createdAt: same }),
        message("c", { createdAt: same }),
      ],
      [message("a", { createdAt: same })],
    );
    expect(merged.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  test("空入参", () => {
    expect(mergeChatMessages([], [])).toEqual([]);
    const only = [message("m1")];
    expect(mergeChatMessages([], only).map((item) => item.id)).toEqual(["m1"]);
  });
});
