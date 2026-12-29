import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { Reflector } from "@nestjs/core";
import { SESSION_COOKIE_NAME } from "@photo/shared";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
import {
  ALLOW_PENDING_PASSWORD_CHANGE_KEY,
  type AuthedRequest,
  IS_PUBLIC_KEY,
  type RequestUser,
  readCookie,
  SUPER_ADMIN_KEY,
} from "./current-user.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { SessionService } from "./session.service.js";

/** 后台 API 前缀：只有 /api/admin/* 受登录保护（公开接口与 /media 维持公开）。 */
const ADMIN_API_PREFIX = "/api/admin";

/**
 * 全局鉴权守卫（ADR 0008）：
 * - 仅拦截 /api/admin/*（公开站接口与 /media 直接放行）；
 * - 免登录白名单由 @Public() 标记（登录/邀请码校验/注册/百度回调）；
 * - 无 cookie 或 session 失效 → 401；用户被禁用/租户已删 → 踢 session 并拒绝；
 * - mustChangePassword 未改密前只放行 @AllowPendingPasswordChange（me/change-password/logout），
 *   其余 403；@SuperAdmin() 路由普通用户 403。
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const path = (request.originalUrl ?? request.url ?? "").split("?")[0] ?? "";
    if (!path.startsWith(ADMIN_API_PREFIX)) {
      return true;
    }

    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      targets,
    );
    if (isPublic) {
      return true;
    }

    const sessionId = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    if (!sessionId) {
      throw new UnauthorizedException("未登录");
    }
    const session = await this.sessions.get(sessionId);
    if (!session) {
      throw new UnauthorizedException("未登录或会话已过期");
    }

    const user = await this.prisma.user.findUnique({
      where: { id: session.userId },
      include: {
        tenant: { select: { name: true, nickname: true, deletedAt: true } },
      },
    });
    if (!user || user.tenant.deletedAt) {
      await this.sessions.destroy(sessionId);
      throw new UnauthorizedException("未登录或会话已过期");
    }
    if (user.disabled) {
      await this.sessions.destroy(sessionId);
      throw new ForbiddenException("账号已被禁用");
    }

    const authUser: RequestUser = {
      id: user.id,
      username: user.username,
      nickname: user.tenant.nickname,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
      tenantId: user.tenantId,
      tenantName: user.tenant.name,
      sessionId,
    };
    request.authUser = authUser;

    const allowPending = this.reflector.getAllAndOverride<boolean>(
      ALLOW_PENDING_PASSWORD_CHANGE_KEY,
      targets,
    );
    if (user.mustChangePassword && !allowPending) {
      throw new ForbiddenException("请先修改初始密码");
    }

    const requireSuperAdmin = this.reflector.getAllAndOverride<boolean>(
      SUPER_ADMIN_KEY,
      targets,
    );
    if (requireSuperAdmin && user.role !== "super_admin") {
      throw new ForbiddenException("仅超级管理员可操作");
    }

    return true;
  }
}
