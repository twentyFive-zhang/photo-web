import { describe, expect, test } from "bun:test";
import {
  buildInviteRegisterUrl,
  isValidInviteCode,
  parseInviteCodeFromSearch,
} from "./invite-link";

/**
 * 邀请码注册链接拼接与 `?code=` 解析单测（JIANGLIUER-551）：
 * 生产公网入口下链接必须精确为 https://photo.jiangliuer.online/admin/login?code=<邀请码>；
 * 解析宽容小写/空白，缺失或非法返回 null（登录页保持现状）。
 */

describe("buildInviteRegisterUrl", () => {
  test("生产公网入口拼出精确注册链接", () => {
    expect(
      buildInviteRegisterUrl("https://photo.jiangliuer.online", "K7M2QX9P"),
    ).toBe("https://photo.jiangliuer.online/admin/login?code=K7M2QX9P");
  });

  test("origin 末尾斜杠不产生双斜杠", () => {
    expect(buildInviteRegisterUrl("http://127.0.0.1:5173/", "K7M2QX9P")).toBe(
      "http://127.0.0.1:5173/admin/login?code=K7M2QX9P",
    );
  });

  test("小写/带空白的邀请码先规范化再拼接", () => {
    expect(
      buildInviteRegisterUrl("https://photo.jiangliuer.online", "  k7m2qx9p  "),
    ).toBe("https://photo.jiangliuer.online/admin/login?code=K7M2QX9P");
  });
});

describe("parseInviteCodeFromSearch", () => {
  test("合法 ?code= 解析并规范化", () => {
    expect(parseInviteCodeFromSearch("?code=K7M2QX9P")).toBe("K7M2QX9P");
    expect(parseInviteCodeFromSearch("?code=k7m2qx9p")).toBe("K7M2QX9P");
    expect(parseInviteCodeFromSearch("?code=%20k7m2qx9p%20")).toBe("K7M2QX9P");
  });

  test("与其他查询参数共存时仍能取出 code", () => {
    expect(parseInviteCodeFromSearch("?from=qr&code=K7M2QX9P&x=1")).toBe(
      "K7M2QX9P",
    );
  });

  test("缺失 code 返回 null", () => {
    expect(parseInviteCodeFromSearch("")).toBeNull();
    expect(parseInviteCodeFromSearch("?from=qr")).toBeNull();
  });

  test("非法 code 返回 null", () => {
    expect(parseInviteCodeFromSearch("?code=")).toBeNull();
    expect(parseInviteCodeFromSearch("?code=ABC")).toBeNull();
    expect(parseInviteCodeFromSearch("?code=K7M2QX9PX")).toBeNull();
    expect(parseInviteCodeFromSearch("?code=K7M2-QX9")).toBeNull();
    expect(parseInviteCodeFromSearch("?code=%3Cscript%3E")).toBeNull();
  });
});

describe("isValidInviteCode", () => {
  test("8 位字母数字（规范化后）合法", () => {
    expect(isValidInviteCode("K7M2QX9P")).toBe(true);
    expect(isValidInviteCode(" k7m2qx9p ")).toBe(true);
  });

  test("长度或字符不合法", () => {
    expect(isValidInviteCode("")).toBe(false);
    expect(isValidInviteCode("K7M2QX9")).toBe(false);
    expect(isValidInviteCode("K7M2_QX9")).toBe(false);
  });
});
