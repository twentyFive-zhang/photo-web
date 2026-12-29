import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from "@nestjs/common";
import type { AuthUser } from "@photo/shared";
import type { Request } from "express";

/** 已鉴权请求上的用户视图（AuthUser + 当前 sessionId）。 */
export type RequestUser = AuthUser & { sessionId: string };

export interface AuthedRequest extends Request {
  authUser?: RequestUser;
}

/** 免登录端点（ADR 0008 白名单仅 4 个）。 */
export const IS_PUBLIC_KEY = "auth:public";
/** mustChangePassword=true 时仍放行的端点（auth/me、change-password、logout）。 */
export const ALLOW_PENDING_PASSWORD_CHANGE_KEY = "auth:allow-pending-password";
/** 仅超管可访问的控制器/端点。 */
export const SUPER_ADMIN_KEY = "auth:super-admin";

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const AllowPendingPasswordChange = () =>
  SetMetadata(ALLOW_PENDING_PASSWORD_CHANGE_KEY, true);

export const SuperAdmin = () => SetMetadata(SUPER_ADMIN_KEY, true);

/** 取当前登录用户（AuthGuard 已挂到 request.authUser）。 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): RequestUser => {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    if (!request.authUser) {
      throw new Error("CurrentUser 只能用于已鉴权的路由");
    }
    return request.authUser;
  },
);

/** 解析 Cookie 头里的指定 cookie 值（无 cookie-parser 依赖）。 */
export function readCookie(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }
  for (const part of cookieHeader.split(";")) {
    const [rawKey, ...rest] = part.split("=");
    if (rawKey?.trim() === name) {
      const value = rest.join("=").trim();
      return value.length > 0 ? decodeURIComponent(value) : undefined;
    }
  }
  return undefined;
}
