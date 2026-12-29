import { describe, expect, test } from "bun:test";
import { buildSrcSet } from "./photo";

describe("buildSrcSet", () => {
  test("THUMB + DISPLAY 按 width 升序生成 srcset", () => {
    expect(
      buildSrcSet([
        { url: "https://cdn/display.webp", width: 1600 },
        { url: "https://cdn/thumb.webp", width: 400 },
      ]),
    ).toBe("https://cdn/thumb.webp 400w, https://cdn/display.webp 1600w");
  });

  test("只含实际存在的变体；缺 THUMB 时仅 DISPLAY", () => {
    expect(
      buildSrcSet([{ url: "https://cdn/display.webp", width: 1600 }]),
    ).toBe("https://cdn/display.webp 1600w");
    expect(buildSrcSet([])).toBeUndefined();
  });

  test("相同 width 去重（保留先出现者），忽略无效 width/空 url", () => {
    expect(
      buildSrcSet([
        { url: "https://cdn/a.webp", width: 400 },
        { url: "https://cdn/a-dup.webp", width: 400 },
        { url: "https://cdn/bad.webp", width: 0 },
        { url: "", width: 800 },
        { url: "https://cdn/display.webp", width: 1600 },
      ]),
    ).toBe("https://cdn/a.webp 400w, https://cdn/display.webp 1600w");
  });
});
