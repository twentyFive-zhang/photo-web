import { describe, expect, test } from "bun:test";
import { inviteFailureMessage, inviteStatusOf } from "./invite.service.js";

/**
 * 邀请码状态与失败原因（JIANGLIUER-557 一码多人）：
 * 优先级 REVOKED > EXPIRED > USED（已有 ≥1 条兑换记录，仍可用）> UNUSED；
 * 校验/注册只被「已撤销/已过期」阻断。
 */
describe("inviteStatusOf：状态优先级", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const future = new Date("2026-01-08T00:00:00.000Z");
  const past = new Date("2025-12-31T00:00:00.000Z");

  test("UNUSED：未撤销、未过期、0 条兑换记录", () => {
    expect(
      inviteStatusOf(
        { revokedAt: null, expiresAt: future, redemptions: [] },
        now,
      ),
    ).toBe("UNUSED");
  });

  test("USED：有 ≥1 条兑换记录但未撤销未过期（仍可继续使用）", () => {
    expect(
      inviteStatusOf(
        { revokedAt: null, expiresAt: future, redemptions: [{}] },
        now,
      ),
    ).toBe("USED");
  });

  test("EXPIRED 优先于 USED：已过期的已使用码为 EXPIRED", () => {
    expect(
      inviteStatusOf(
        { revokedAt: null, expiresAt: past, redemptions: [{}] },
        now,
      ),
    ).toBe("EXPIRED");
  });

  test("REVOKED 优先于 EXPIRED 与 USED", () => {
    expect(
      inviteStatusOf(
        { revokedAt: now, expiresAt: past, redemptions: [{}] },
        now,
      ),
    ).toBe("REVOKED");
    expect(
      inviteStatusOf(
        { revokedAt: now, expiresAt: future, redemptions: [] },
        now,
      ),
    ).toBe("REVOKED");
  });
});

describe("inviteFailureMessage：只被无效/撤销/过期阻断", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const future = new Date("2026-01-08T00:00:00.000Z");
  const past = new Date("2025-12-31T00:00:00.000Z");

  test("无效/已撤销/已过期分别给出文案", () => {
    expect(inviteFailureMessage(null, now)).toBe("邀请码无效");
    expect(
      inviteFailureMessage({ revokedAt: now, expiresAt: future }, now),
    ).toBe("邀请码已撤销");
    expect(
      inviteFailureMessage({ revokedAt: null, expiresAt: past }, now),
    ).toBe("邀请码已过期");
  });

  test("可用邀请码返回 null（已有人使用不再阻断）", () => {
    expect(
      inviteFailureMessage({ revokedAt: null, expiresAt: future }, now),
    ).toBeNull();
  });
});
