import { describe, expect, test } from "bun:test";
import { lockPageScroll } from "./scroll-lock";

describe("lockPageScroll", () => {
  test("进入时锁 html/body 滚动，清理时严格恢复原值", () => {
    const html = { style: { overflow: "" } };
    const body = { style: { overflow: "auto" } };

    const release = lockPageScroll(html, body);
    expect(html.style.overflow).toBe("hidden");
    expect(body.style.overflow).toBe("hidden");

    release();
    expect(html.style.overflow).toBe("");
    expect(body.style.overflow).toBe("auto");
  });
});
