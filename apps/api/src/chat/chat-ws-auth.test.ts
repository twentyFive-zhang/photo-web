import { describe, expect, test } from "bun:test";
import type { SessionService } from "../auth/session.service.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import {
  authenticateChatWsUser,
  buildAllowedChatWsOrigins,
  isAllowedChatWsOrigin,
  resolveClientIp,
} from "./chat-ws-auth.js";

interface FakeUserRow {
  id: string;
  username: string;
  role: "super_admin" | "user";
  mustChangePassword: boolean;
  disabled: boolean;
  tenantId: string;
  tenant: { name: string; nickname: string | null; deletedAt: Date | null };
}

const BOB: FakeUserRow = {
  id: "user-1",
  username: "bob",
  role: "user",
  mustChangePassword: false,
  disabled: false,
  tenantId: "tenant-1",
  tenant: { name: "bob", nickname: "小明", deletedAt: null },
};

function makeDeps(
  options: {
    session?: { userId: string } | null;
    user?: FakeUserRow | null;
  } = {},
) {
  const destroyed: string[] = [];
  const sessions = {
    get: async () => options.session ?? null,
    destroy: async (sid: string) => {
      destroyed.push(sid);
    },
  } as unknown as Pick<SessionService, "get" | "destroy">;
  const prisma = {
    user: {
      findUnique: async () => ("user" in options ? options.user : BOB),
    },
  } as unknown as Pick<PrismaService, "user">;
  return { sessions, prisma, destroyed };
}

describe("WS 版 session 鉴权（后台房间）", () => {
  test("无 cookie / 会话不存在 → UNAUTHORIZED", async () => {
    const deps = makeDeps({ session: null, user: BOB });
    expect(
      (
        await authenticateChatWsUser(
          { headers: {} },
          deps.sessions,
          deps.prisma,
        )
      ).ok,
    ).toBe(false);
    const noSession = await authenticateChatWsUser(
      { headers: { cookie: "photo_sid=missing; other=1" } },
      deps.sessions,
      deps.prisma,
    );
    expect(noSession).toEqual({
      ok: false,
      code: "UNAUTHORIZED",
      message: "未登录或会话已过期",
    });
  });

  test("有效会话 → 返回用户与展示名（nickname || username）", async () => {
    const deps = makeDeps({ session: { userId: BOB.id }, user: BOB });
    const result = await authenticateChatWsUser(
      { headers: { cookie: "foo=bar; photo_sid=sid-1" } },
      deps.sessions,
      deps.prisma,
    );
    expect(result).toEqual({
      ok: true,
      user: {
        id: "user-1",
        username: "bob",
        nickname: "小明",
        role: "user",
        displayName: "小明",
      },
    });
  });

  test("昵称为空回落用户名；超管角色保留", async () => {
    const admin: FakeUserRow = {
      ...BOB,
      id: "user-admin",
      username: "admin",
      role: "super_admin",
      tenant: { name: "admin", nickname: null, deletedAt: null },
    };
    const deps = makeDeps({ session: { userId: admin.id }, user: admin });
    const result = await authenticateChatWsUser(
      { headers: { cookie: "photo_sid=sid-admin" } },
      deps.sessions,
      deps.prisma,
    );
    expect(result.ok && result.user.displayName).toBe("admin");
    expect(result.ok && result.user.role).toBe("super_admin");
  });

  test("用户不存在/租户已删 → 踢 session 并 UNAUTHORIZED", async () => {
    const deps = makeDeps({ session: { userId: "ghost" }, user: null });
    const result = await authenticateChatWsUser(
      { headers: { cookie: "photo_sid=sid-ghost" } },
      deps.sessions,
      deps.prisma,
    );
    expect(result.ok).toBe(false);
    expect(deps.destroyed).toEqual(["sid-ghost"]);
  });

  test("账号被禁用 → 踢 session 并 FORBIDDEN", async () => {
    const deps = makeDeps({
      session: { userId: BOB.id },
      user: { ...BOB, disabled: true },
    });
    const result = await authenticateChatWsUser(
      { headers: { cookie: "photo_sid=sid-bob" } },
      deps.sessions,
      deps.prisma,
    );
    expect(result).toEqual({
      ok: false,
      code: "FORBIDDEN",
      message: "账号已被禁用",
    });
    expect(deps.destroyed).toEqual(["sid-bob"]);
  });

  test("首次改密前 → FORBIDDEN（与 AuthGuard 语义一致）", async () => {
    const deps = makeDeps({
      session: { userId: BOB.id },
      user: { ...BOB, mustChangePassword: true },
    });
    const result = await authenticateChatWsUser(
      { headers: { cookie: "photo_sid=sid-bob" } },
      deps.sessions,
      deps.prisma,
    );
    expect(result).toEqual({
      ok: false,
      code: "FORBIDDEN",
      message: "请先修改初始密码",
    });
  });
});

describe("WS 握手 Origin 白名单", () => {
  const allowed = buildAllowedChatWsOrigins({
    siteUrl: "https://jiangliuer.com",
    adminUrl: "https://photo.jiangliuer.online/admin",
    nodeEnv: "production",
  });

  test("生产只放行站点与后台 origin；无 Origin 放行", () => {
    expect(allowed.has("https://jiangliuer.com")).toBe(true);
    expect(allowed.has("https://photo.jiangliuer.online")).toBe(true);
    expect(allowed.has("http://localhost:3000")).toBe(false);
    expect(isAllowedChatWsOrigin(undefined, allowed)).toBe(true);
    expect(isAllowedChatWsOrigin("https://jiangliuer.com", allowed)).toBe(true);
    expect(
      isAllowedChatWsOrigin("https://photo.jiangliuer.online", allowed),
    ).toBe(true);
    expect(isAllowedChatWsOrigin("https://evil.com", allowed)).toBe(false);
    expect(isAllowedChatWsOrigin("null", allowed)).toBe(false);
    expect(isAllowedChatWsOrigin("not a url", allowed)).toBe(false);
  });

  test("非生产补充本地 dev 端口", () => {
    const devAllowed = buildAllowedChatWsOrigins({
      siteUrl: "http://localhost:3000",
      adminUrl: "http://localhost:5173/admin",
      nodeEnv: "development",
    });
    expect(isAllowedChatWsOrigin("http://localhost:3000", devAllowed)).toBe(
      true,
    );
    expect(isAllowedChatWsOrigin("http://127.0.0.1:5173", devAllowed)).toBe(
      true,
    );
    expect(isAllowedChatWsOrigin("http://192.168.1.10:5173", devAllowed)).toBe(
      false,
    );
  });
});

describe("客户端 IP 解析", () => {
  test("生产优先 X-Forwarded-For 首个地址；非生产只用 socket 地址", () => {
    const request = {
      headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" },
      remoteAddress: "10.0.0.2",
    };
    expect(resolveClientIp(request, true)).toBe("1.2.3.4");
    expect(resolveClientIp(request, false)).toBe("10.0.0.2");
    expect(
      resolveClientIp({ headers: {}, remoteAddress: undefined }, true),
    ).toBe("unknown");
  });
});
