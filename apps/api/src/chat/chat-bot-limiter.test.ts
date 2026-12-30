import { describe, expect, test } from "bun:test";
import { ChatBotLimiter } from "./chat-bot-limiter.js";

/** 客服触发限流单测（JIANGLIUER-570）：前台 3/分 + IP 6/分，后台 10/分，check 不占额度。 */
describe("ChatBotLimiter", () => {
  test("前台单访客 3 次/分：第 4 次拒绝，60s 滑窗后放行", () => {
    const limiter = new ChatBotLimiter();
    const input = {
      room: "public" as const,
      principalKey: "guest:g1",
      ip: "1.1.1.1",
    };
    const now = 100_000;
    for (let index = 0; index < 3; index += 1) {
      expect(limiter.check(input, now)).toBeNull();
      limiter.record(input, now);
    }
    const rejected = limiter.check(input, now + 1_000);
    expect(rejected?.code).toBe("BOT_LIMITED");
    // 窗口滑过后（首条已满 60s）放行
    expect(limiter.check(input, now + 60_000)).toBeNull();
    // 不同访客不受影响
    expect(
      limiter.check(
        { room: "public", principalKey: "guest:g2", ip: "2.2.2.2" },
        now + 1_000,
      ),
    ).toBeNull();
  });

  test("前台 per-IP 6 次/分：跨访客合计到 6 后第 7 个访客被拒，另一 IP 放行", () => {
    const limiter = new ChatBotLimiter();
    const now = 300_000;
    for (let index = 0; index < 6; index += 1) {
      const input = {
        room: "public" as const,
        principalKey: `guest:g${index}`,
        ip: "9.9.9.9",
      };
      expect(limiter.check(input, now)).toBeNull();
      limiter.record(input, now);
    }
    const rejected = limiter.check(
      { room: "public", principalKey: "guest:g6", ip: "9.9.9.9" },
      now + 10,
    );
    expect(rejected?.code).toBe("BOT_LIMITED");
    expect(
      limiter.check(
        { room: "public", principalKey: "guest:g6", ip: "8.8.8.8" },
        now + 20,
      ),
    ).toBeNull();
  });

  test("后台单用户 10 次/分：第 11 次拒绝；后台不设 per-IP 限流", () => {
    const limiter = new ChatBotLimiter();
    const now = 500_000;
    const user = {
      room: "admin" as const,
      principalKey: "user:u1",
      ip: "7.7.7.7",
    };
    for (let index = 0; index < 10; index += 1) {
      expect(limiter.check(user, now)).toBeNull();
      limiter.record(user, now);
    }
    expect(limiter.check(user, now + 100)?.code).toBe("BOT_LIMITED");
    // 同 IP 的另 10 个后台用户各 1 次均放行（后台不设 IP 限流）
    for (let index = 0; index < 10; index += 1) {
      const other = {
        room: "admin" as const,
        principalKey: `user:u${index + 2}`,
        ip: "7.7.7.7",
      };
      expect(limiter.check(other, now)).toBeNull();
      limiter.record(other, now);
    }
  });

  test("check 不占额度：只校验不 record 时始终放行", () => {
    const limiter = new ChatBotLimiter();
    const input = {
      room: "public" as const,
      principalKey: "guest:g1",
      ip: "1.1.1.1",
    };
    for (let index = 0; index < 10; index += 1) {
      expect(limiter.check(input, 1_000)).toBeNull();
    }
  });

  test("可自定义额度（选项覆盖默认）", () => {
    const limiter = new ChatBotLimiter({
      frontPerMinute: 1,
      adminPerMinute: 1,
      frontIpPerMinute: 1,
    });
    const input = {
      room: "public" as const,
      principalKey: "guest:g1",
      ip: "1.1.1.1",
    };
    expect(limiter.check(input, 0)).toBeNull();
    limiter.record(input, 0);
    expect(limiter.check(input, 1)?.code).toBe("BOT_LIMITED");
  });
});
