import { describe, expect, test } from "bun:test";
import {
  CHAT_DRAWER_HEIGHT,
  CHAT_MOBILE_MAX_WIDTH_PX,
  CHAT_MOBILE_MEDIA_QUERY,
  isMobileChatWidth,
  lockChatBackgroundScroll,
} from "./mobile-drawer";

describe("mobile-drawer", () => {
  test("移动端断点与 Dify embed 一致：640px 含边界", () => {
    expect(CHAT_MOBILE_MAX_WIDTH_PX).toBe(640);
    expect(CHAT_MOBILE_MEDIA_QUERY).toBe("(max-width: 640px)");
    expect(CHAT_DRAWER_HEIGHT).toBe("min(85dvh, 640px)");
    expect(isMobileChatWidth(390)).toBe(true);
    expect(isMobileChatWidth(640)).toBe(true);
    expect(isMobileChatWidth(641)).toBe(false);
    expect(isMobileChatWidth(1280)).toBe(false);
    expect(isMobileChatWidth(Number.NaN)).toBe(false);
  });

  test("lockChatBackgroundScroll 锁 html/body 滚动，清理时严格恢复原值", () => {
    const html = { style: { overflow: "" } };
    const body = { style: { overflow: "auto" } };

    const release = lockChatBackgroundScroll(html, body);
    expect(html.style.overflow).toBe("hidden");
    expect(body.style.overflow).toBe("hidden");

    release();
    expect(html.style.overflow).toBe("");
    expect(body.style.overflow).toBe("auto");
  });
});
