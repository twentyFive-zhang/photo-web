import { describe, expect, test } from "bun:test";
import {
  displayNameOf,
  NICKNAME_MAX_LENGTH,
  nicknameSchema,
  normalizeNickname,
  registerInputSchema,
  updateProfileInputSchema,
  validateNickname,
} from "@photo/shared";

/** 昵称规范单测（shared schema，ADR 0008 修订）：注册与「个人资料」修改共用。 */
describe("昵称规范（ADR 0008 修订）", () => {
  test("规范化：NFC + trim；空串/全空白合法（= 清除）", () => {
    expect(normalizeNickname("  cafe\u0301  ")).toBe("café");
    expect(nicknameSchema.parse("  小明 ")).toBe("小明");
    expect(nicknameSchema.parse("")).toBe("");
    expect(nicknameSchema.parse("   ")).toBe("");
  });

  test("长度按 Unicode 码点计：20 允许、21 拒绝", () => {
    expect(NICKNAME_MAX_LENGTH).toBe(20);
    expect(nicknameSchema.safeParse("字".repeat(20)).success).toBe(true);
    expect(nicknameSchema.safeParse("字".repeat(21)).success).toBe(false);
    expect(nicknameSchema.safeParse("😀".repeat(20)).success).toBe(true);
    expect(nicknameSchema.safeParse("😀".repeat(21)).success).toBe(false);
  });

  test("允许中文/英文/数字/空格/标点/单码点 emoji", () => {
    for (const ok of [
      "小明",
      "Alice 123",
      "小明·摄影",
      "😀",
      "A-B_C!",
      "café",
    ]) {
      expect(nicknameSchema.safeParse(ok).success).toBe(true);
    }
  });

  test("拒绝控制/零宽/双向/代理/私用字符；ZWJ 组合 emoji 也被拒", () => {
    for (const bad of [
      "小\u200B明",
      "a\u200Db",
      "a\uFEFFb",
      "\u202Eab",
      "a\u2066b",
      "\u061Cab",
      "a\nb",
      "a\tb",
      "a\rb",
      "\uD800",
      "\uE000",
      "👨\u200D👩\u200D👧",
    ]) {
      expect(nicknameSchema.safeParse(bad).success).toBe(false);
      expect(validateNickname(bad)).not.toBeNull();
    }
  });

  test("拒绝不可见填充/空白符号与纯组合符号；含可见基础字符的组合 emoji 仍允许", () => {
    for (const bad of [
      "\u3164",
      "\u2800",
      "\uFFA0",
      "\u115F",
      "\u1160",
      "\u0301",
      "\u034F",
      "\uFE0F",
      " \u0301 ",
    ]) {
      expect(nicknameSchema.safeParse(bad).success).toBe(false);
      expect(validateNickname(bad.trim())).not.toBeNull();
    }
    for (const ok of ["❤️", "a\u0301", "e\u0301", "小明\uFE0F"]) {
      expect(nicknameSchema.safeParse(ok).success).toBe(true);
    }
  });

  test("拒绝保留名 admin（忽略大小写/首尾空白/全半角兼容形式）", () => {
    for (const bad of ["admin", "ADMIN", " Admin ", "ａｄｍｉｎ", "ᵃᵈᵐⁱⁿ"]) {
      expect(nicknameSchema.safeParse(bad).success).toBe(false);
    }
    expect(nicknameSchema.safeParse("admin1").success).toBe(true);
    expect(nicknameSchema.safeParse("管理员").success).toBe(true);
  });

  test("displayNameOf：昵称优先，空/null/undefined 回落用户名", () => {
    expect(displayNameOf("小明", "bob_01")).toBe("小明");
    expect(displayNameOf(null, "bob_01")).toBe("bob_01");
    expect(displayNameOf(undefined, "bob_01")).toBe("bob_01");
    expect(displayNameOf("", "bob_01")).toBe("bob_01");
  });

  test("输入 schema：注册昵称可选；改资料昵称必填且空串可清除；非法昵称拒绝", () => {
    expect(
      registerInputSchema.safeParse({
        code: "ABCD1234",
        username: "bob",
        password: "123456",
      }).success,
    ).toBe(true);
    expect(
      registerInputSchema.parse({
        code: "ABCD1234",
        username: "bob",
        nickname: " 小明 ",
        password: "123456",
      }).nickname,
    ).toBe("小明");
    expect(
      registerInputSchema.safeParse({
        code: "ABCD1234",
        username: "bob",
        nickname: "admin",
        password: "123456",
      }).success,
    ).toBe(false);
    expect(updateProfileInputSchema.parse({ nickname: "  " }).nickname).toBe(
      "",
    );
    expect(updateProfileInputSchema.safeParse({}).success).toBe(false);
    expect(
      updateProfileInputSchema.safeParse({ nickname: "小明" }).success,
    ).toBe(true);
  });
});
