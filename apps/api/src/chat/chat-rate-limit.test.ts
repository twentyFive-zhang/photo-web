import { describe, expect, test } from "bun:test";
import { ChatRateLimiter } from "./chat-rate-limit.js";

/** 发送限速器单测：单身份 1 条/秒 + 20 条/分，单 IP 60 条/分，重复内容拦截。 */
describe("ChatRateLimiter", () => {
  test("单身份 1 条/秒：间隔内再发拒绝，过 1 秒放行", () => {
    const limiter = new ChatRateLimiter();
    const input = { identityKey: "guest:g1", ip: "1.1.1.1", content: "你好" };
    expect(limiter.check(input, 10_000)).toBeNull();
    const tooFast = limiter.check({ ...input, content: "第二条" }, 10_500);
    expect(tooFast?.code).toBe("RATE_LIMITED");
    expect(limiter.check({ ...input, content: "第二条" }, 11_000)).toBeNull();
  });

  test("单身份 20 条/分：第 21 条拒绝，窗口滑过后放行", () => {
    const limiter = new ChatRateLimiter();
    let now = 100_000;
    for (let index = 0; index < 20; index += 1) {
      expect(
        limiter.check(
          { identityKey: "guest:g1", ip: "1.1.1.1", content: `msg-${index}` },
          now,
        ),
      ).toBeNull();
      now += 1_000;
    }
    // 20 条均落在 [100000, 119000] 一分钟窗口内（now=120000 时首条仍在窗口边缘）
    const limited = limiter.check(
      { identityKey: "guest:g1", ip: "1.1.1.1", content: "msg-21" },
      120_000,
    );
    expect(limited?.code).toBe("RATE_LIMITED");
    // 第一条在 now - 100000 >= 60s 时滑出窗口（now=160000）
    expect(
      limiter.check(
        { identityKey: "guest:g1", ip: "1.1.1.1", content: "msg-21" },
        160_000,
      ),
    ).toBeNull();
  });

  test("单 IP 60 条/分：跨 60 个身份合计到 60 后，第 61 个身份也被拒", () => {
    const limiter = new ChatRateLimiter();
    const now = 200_000;
    for (let index = 0; index < 60; index += 1) {
      expect(
        limiter.check(
          {
            identityKey: `guest:g${index}`,
            ip: "9.9.9.9",
            content: `msg-${index}`,
          },
          now,
        ),
      ).toBeNull();
    }
    const limited = limiter.check(
      { identityKey: "guest:g60", ip: "9.9.9.9", content: "msg-60" },
      now + 10,
    );
    expect(limited?.code).toBe("RATE_LIMITED");
    // 另一 IP 不受影响
    expect(
      limiter.check(
        { identityKey: "guest:g60", ip: "8.8.8.8", content: "msg-60" },
        now + 20,
      ),
    ).toBeNull();
  });

  test("重复内容拦截：同身份窗口内相同正文拒绝，不同身份/窗口外放行", () => {
    const limiter = new ChatRateLimiter();
    expect(
      limiter.check(
        { identityKey: "guest:g1", ip: "1.1.1.1", content: "你好" },
        0,
      ),
    ).toBeNull();
    const dup = limiter.check(
      { identityKey: "guest:g1", ip: "1.1.1.1", content: "你好" },
      2_000,
    );
    expect(dup?.code).toBe("DUPLICATE");
    // 不同身份发相同内容放行
    expect(
      limiter.check(
        { identityKey: "guest:g2", ip: "1.1.1.1", content: "你好" },
        2_000,
      ),
    ).toBeNull();
    // 窗口外（5 分钟）同身份可再发
    expect(
      limiter.check(
        { identityKey: "guest:g1", ip: "1.1.1.1", content: "你好" },
        2_000 + 5 * 60 * 1000,
      ),
    ).toBeNull();
  });

  test("被拒请求不占额度：重复被拒后改内容可立即发送（不受 1 秒间隔影响）", () => {
    const limiter = new ChatRateLimiter();
    const base = { identityKey: "guest:g1", ip: "1.1.1.1" };
    expect(limiter.check({ ...base, content: "A" }, 0)).toBeNull();
    expect(limiter.check({ ...base, content: "A" }, 1_100)?.code).toBe(
      "DUPLICATE",
    );
    expect(limiter.check({ ...base, content: "B" }, 1_200)).toBeNull();
  });
});
