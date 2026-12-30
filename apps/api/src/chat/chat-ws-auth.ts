import {
  displayNameOf,
  SESSION_COOKIE_NAME,
  type UserRole,
} from "@photo/shared";
import { readCookie } from "../auth/current-user.js";
import type { SessionService } from "../auth/session.service.js";
import type { PrismaService } from "../prisma/prisma.service.js";

/** WS 握手时从 photo_sid cookie 解析出的已登录用户（后台房间身份）。 */
export interface ChatWsUser {
  id: string;
  username: string;
  nickname: string | null;
  role: UserRole;
  displayName: string;
}

export type ChatWsAuthResult =
  | { ok: true; user: ChatWsUser }
  | { ok: false; code: "UNAUTHORIZED" | "FORBIDDEN"; message: string };

/**
 * WS 版 session 鉴权（现有 AuthGuard 只认 HTTP）：读握手请求的 photo_sid cookie，
 * 复用 SessionService（Redis 会话）与 User/Tenant 校验；被禁用/租户已删踢 session，
 * 首次改密前拒绝（与 AuthGuard 语义一致，后台聊天仅对完成改密的登录态开放）。
 */
export async function authenticateChatWsUser(
  request: { headers: { cookie?: string } },
  sessions: Pick<SessionService, "get" | "destroy">,
  prisma: Pick<PrismaService, "user">,
): Promise<ChatWsAuthResult> {
  const sessionId = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
  if (!sessionId) {
    return { ok: false, code: "UNAUTHORIZED", message: "未登录" };
  }
  const session = await sessions.get(sessionId);
  if (!session) {
    return { ok: false, code: "UNAUTHORIZED", message: "未登录或会话已过期" };
  }
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    include: {
      tenant: { select: { name: true, nickname: true, deletedAt: true } },
    },
  });
  if (!user || user.tenant.deletedAt) {
    await sessions.destroy(sessionId);
    return { ok: false, code: "UNAUTHORIZED", message: "未登录或会话已过期" };
  }
  if (user.disabled) {
    await sessions.destroy(sessionId);
    return { ok: false, code: "FORBIDDEN", message: "账号已被禁用" };
  }
  if (user.mustChangePassword) {
    return { ok: false, code: "FORBIDDEN", message: "请先修改初始密码" };
  }
  return {
    ok: true,
    user: {
      id: user.id,
      username: user.username,
      nickname: user.tenant.nickname,
      role: user.role,
      displayName: displayNameOf(user.tenant.nickname, user.username),
    },
  };
}

/** 允许发起 WS 连接的 Origin 集合（与 HTTP CORS/CSRF 同口径；非生产补充本地 dev 端口）。 */
export function buildAllowedChatWsOrigins(options: {
  siteUrl: string;
  adminUrl: string;
  nodeEnv: string;
}): Set<string> {
  const origins = new Set<string>();
  origins.add(new URL(options.siteUrl).origin);
  origins.add(new URL(options.adminUrl).origin);
  if (options.nodeEnv !== "production") {
    for (const origin of [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://localhost:5173",
      "http://127.0.0.1:5173",
    ]) {
      origins.add(origin);
    }
  }
  return origins;
}

/** 校验 WS 握手 Origin：无 Origin（非浏览器/测试）放行；有 Origin 必须在白名单内。 */
export function isAllowedChatWsOrigin(
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  if (!origin) {
    return true;
  }
  try {
    const url = new URL(origin);
    if (url.origin === "null") {
      return false;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return false;
    }
    return allowedOrigins.has(url.origin);
  } catch {
    return false;
  }
}

/** 取客户端 IP：生产在 Caddy 反代后，优先 X-Forwarded-For 首个地址；其余用 socket 地址。 */
export function resolveClientIp(
  input: {
    headers: Record<string, string | string[] | undefined>;
    remoteAddress?: string;
  },
  isProduction: boolean,
): string {
  if (isProduction) {
    const raw = input.headers["x-forwarded-for"];
    const first = (Array.isArray(raw) ? raw[0] : raw)?.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  return input.remoteAddress ?? "unknown";
}
