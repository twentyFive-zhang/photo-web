import { describe, expect, test } from "bun:test";
import { formatInviteTenant } from "./invite-tenant";

describe("formatInviteTenant：已对应租户展示文案", () => {
  test("同时有租户名与昵称 → `租户名（昵称）`", () => {
    expect(formatInviteTenant({ name: "alice", nickname: "小明" })).toBe(
      "alice（小明）",
    );
  });

  test("未设置昵称（null）→ 只显示租户名，不出现空括号", () => {
    expect(formatInviteTenant({ name: "alice", nickname: null })).toBe("alice");
  });
});
