import { describe, expect, test } from "bun:test";
import { CHAT_GUEST_ID_REGEX } from "@photo/shared";
import { generateGuestId, resolveGuestIdentity } from "./guest-identity";

const VALID_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const GENERATED_ID = "11111111-2222-4333-8444-555555555555";

function fixedGenerator(id = GENERATED_ID): () => string {
  return () => id;
}

describe("generateGuestId", () => {
  test("生成符合 CHAT_GUEST_ID_REGEX 的 uuid", () => {
    expect(CHAT_GUEST_ID_REGEX.test(generateGuestId())).toBe(true);
  });
});

describe("resolveGuestIdentity", () => {
  test("guestId 与昵称均有效：原样保留，不生成新 id", () => {
    expect(resolveGuestIdentity(VALID_ID, "Alice", fixedGenerator())).toEqual({
      guestId: VALID_ID,
      nickname: "Alice",
      clearStoredNickname: false,
      generatedGuestId: null,
    });
  });

  test("仅有合法昵称、guestId 缺失：自动生成并保留昵称", () => {
    const resolved = resolveGuestIdentity(null, "Alice", fixedGenerator());
    expect(resolved).toEqual({
      guestId: GENERATED_ID,
      nickname: "Alice",
      clearStoredNickname: false,
      generatedGuestId: GENERATED_ID,
    });
    expect(CHAT_GUEST_ID_REGEX.test(resolved.guestId ?? "")).toBe(true);
  });

  test("仅有合法昵称、guestId 非法：生成新 guestId 替换", () => {
    expect(
      resolveGuestIdentity("not-a-uuid", "Alice", fixedGenerator()),
    ).toEqual({
      guestId: GENERATED_ID,
      nickname: "Alice",
      clearStoredNickname: false,
      generatedGuestId: GENERATED_ID,
    });
  });

  test("仅有 guestId、昵称缺失：保留 guestId，待欢迎页补昵称", () => {
    expect(resolveGuestIdentity(VALID_ID, null, fixedGenerator())).toEqual({
      guestId: VALID_ID,
      nickname: null,
      clearStoredNickname: false,
      generatedGuestId: null,
    });
  });

  test("guestId 合法、昵称非法：标记清理昵称，不生成新 id", () => {
    expect(resolveGuestIdentity(VALID_ID, "   ", fixedGenerator())).toEqual({
      guestId: VALID_ID,
      nickname: null,
      clearStoredNickname: true,
      generatedGuestId: null,
    });
  });

  test("均为空：按首次访客处理", () => {
    expect(resolveGuestIdentity(null, null, fixedGenerator())).toEqual({
      guestId: null,
      nickname: null,
      clearStoredNickname: false,
      generatedGuestId: null,
    });
  });

  test("昵称经规范化（去首尾空白）", () => {
    const resolved = resolveGuestIdentity(null, "  Alice  ", fixedGenerator());
    expect(resolved.nickname).toBe("Alice");
    expect(resolved.guestId).toBe(GENERATED_ID);
  });
});
