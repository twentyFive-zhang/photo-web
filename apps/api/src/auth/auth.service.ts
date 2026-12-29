import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  type OnApplicationBootstrap,
  UnauthorizedException,
} from "@nestjs/common";
import {
  type AuthUser,
  BOOTSTRAP_ADMIN_PASSWORD,
  BOOTSTRAP_ADMIN_USERNAME,
  type ChangePasswordInput,
  type LoginInput,
  MAIN_TENANT_NAME,
  normalizeInviteCode,
  normalizeLoginUsername,
  normalizeNickname,
  type RegisterInput,
  type UpdateProfileInput,
  type UserRole,
} from "@photo/shared";
import { Prisma } from "@prisma/client";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
import type { RequestUser } from "./current-user.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { InviteService, inviteFailureMessage } from "./invite.service.js";
import { hashPassword, verifyPassword } from "./password.util.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { SessionService } from "./session.service.js";

const isUniqueViolation = (
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === "P2002";

interface UserWithTenant {
  id: string;
  username: string;
  role: UserRole;
  mustChangePassword: boolean;
  tenantId: string;
  tenant: { name: string; nickname: string | null };
}

function toAuthUser(user: UserWithTenant): AuthUser {
  return {
    id: user.id,
    username: user.username,
    nickname: user.tenant.nickname,
    role: user.role,
    mustChangePassword: user.mustChangePassword,
    tenantId: user.tenantId,
    tenantName: user.tenant.name,
  };
}

/** 昵称入库值：规范化后空串视为未设置（null）。 */
function storedNickname(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  return normalizeNickname(raw) || null;
}

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly invites: InviteService,
  ) {}

  /** 启动时执行主租户 admin 引导（空表才建，不覆盖已有账号）。 */
  async onApplicationBootstrap(): Promise<void> {
    await this.bootstrapAdmin();
  }

  /**
   * 启动 bootstrap：User 表为空时创建主租户 admin 用户（admin/123456、
   * scrypt、mustChangePassword=true）；非空时绝不覆盖、不重置已有账号。
   */
  async bootstrapAdmin(): Promise<void> {
    const userCount = await this.prisma.user.count();
    if (userCount > 0) {
      return;
    }
    const tenant = await this.prisma.tenant.upsert({
      where: { name: MAIN_TENANT_NAME },
      update: {},
      create: { name: MAIN_TENANT_NAME },
    });
    const existing = await this.prisma.user.findUnique({
      where: { username: BOOTSTRAP_ADMIN_USERNAME },
      select: { id: true },
    });
    if (existing) {
      return;
    }
    const passwordHash = await hashPassword(BOOTSTRAP_ADMIN_PASSWORD);
    try {
      await this.prisma.user.create({
        data: {
          username: BOOTSTRAP_ADMIN_USERNAME,
          passwordHash,
          role: "super_admin",
          mustChangePassword: true,
          tenantId: tenant.id,
        },
      });
    } catch (error) {
      // 并发启动竞态：另一进程已创建同名账号 → 视为已初始化
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }
  }

  /** 账号密码登录（用户名大小写不敏感）；成功返回用户 + 新 sessionId。 */
  async login(
    input: LoginInput,
  ): Promise<{ user: AuthUser; sessionId: string }> {
    const username = normalizeLoginUsername(input.username);
    const user = await this.prisma.user.findUnique({
      where: { username },
      include: {
        tenant: { select: { name: true, nickname: true, deletedAt: true } },
      },
    });
    // 用户不存在时也做一次 scrypt 校验，避免时间差暴露用户名是否存在
    const passwordValid = user
      ? await verifyPassword(input.password, user.passwordHash)
      : await verifyPassword(input.password, "scrypt$00$00");
    if (!user || user.tenant.deletedAt || !passwordValid) {
      throw new UnauthorizedException("用户名或密码错误");
    }
    if (user.disabled) {
      throw new ForbiddenException("账号已被禁用");
    }
    const sessionId = await this.sessions.create(user.id);
    return { user: toAuthUser(user), sessionId };
  }

  /** 登出：清 session（cookie 由 controller 清）。 */
  async logout(sessionId: string): Promise<void> {
    await this.sessions.destroy(sessionId);
  }

  /**
   * 修改密码：需旧密码 + 新密码；清除 mustChangePassword，
   * 并踢掉该账号其他 session（保留当前 session）。
   */
  async changePassword(
    user: RequestUser,
    input: ChangePasswordInput,
  ): Promise<AuthUser> {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      include: { tenant: { select: { name: true, nickname: true } } },
    });
    if (!dbUser) {
      throw new UnauthorizedException("未登录");
    }
    if (!(await verifyPassword(input.oldPassword, dbUser.passwordHash))) {
      throw new BadRequestException("当前密码不正确");
    }
    const passwordHash = await hashPassword(input.newPassword);
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false },
      include: { tenant: { select: { name: true, nickname: true } } },
    });
    await this.sessions.destroyUserSessions(user.id, user.sessionId);
    return toAuthUser(updated);
  }

  /**
   * 修改本人昵称（ADR 0008 修订）：只改当前用户所属租户的 nickname；
   * 空串 = 清除（存 null，展示回落用户名）。返回更新后的 AuthUser。
   * 权限由路由层保证：仅登录本人、非 @SuperAdmin、首次改密前不可用。
   */
  async updateProfile(
    user: RequestUser,
    input: UpdateProfileInput,
  ): Promise<AuthUser> {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      include: { tenant: { select: { name: true, nickname: true } } },
    });
    if (!dbUser) {
      throw new UnauthorizedException("未登录");
    }
    const nickname = storedNickname(input.nickname);
    if (nickname !== dbUser.tenant.nickname) {
      await this.prisma.tenant.update({
        where: { id: dbUser.tenantId },
        data: { nickname },
      });
    }
    return toAuthUser({
      ...dbUser,
      tenant: { ...dbUser.tenant, nickname },
    });
  }

  /**
   * 邀请码注册（两步第二步）：创建独立租户 + 账号（tenant name = username），
   * 一次性消费邀请码，自动登录（返回新 sessionId）。
   */
  async register(
    input: RegisterInput,
  ): Promise<{ user: AuthUser; sessionId: string }> {
    // 先做一次前置校验给出具体原因（无效/过期/已用/已撤销）
    await this.invites.assertUsable(input.code);
    const code = normalizeInviteCode(input.code);
    const username = input.username;
    const passwordHash = await hashPassword(input.password);
    const now = new Date();

    let created: UserWithTenant;
    try {
      created = await this.prisma.$transaction(
        async (tx) => {
          // 租户名 = 用户名，永久占位（含已删除租户）→ 占用即拒绝
          const occupied = await tx.tenant.findUnique({
            where: { name: username },
            select: { id: true },
          });
          if (occupied) {
            throw new ConflictException("用户名已被占用");
          }
          const invite = await tx.inviteCode.findUnique({
            where: { code },
            select: {
              id: true,
              expiresAt: true,
              usedAt: true,
              revokedAt: true,
            },
          });
          const message = inviteFailureMessage(invite, now);
          if (!invite || message) {
            throw new BadRequestException(message ?? "邀请码无效");
          }
          const tenant = await tx.tenant.create({
            data: { name: username, nickname: storedNickname(input.nickname) },
          });
          const user = await tx.user.create({
            data: {
              username,
              passwordHash,
              role: "user",
              tenantId: tenant.id,
            },
            include: { tenant: { select: { name: true, nickname: true } } },
          });
          // 条件消费：并发注册同一邀请码只有一个成功
          const claimed = await tx.inviteCode.updateMany({
            where: {
              id: invite.id,
              usedAt: null,
              revokedAt: null,
              expiresAt: { gt: now },
            },
            data: { usedAt: now, usedById: user.id },
          });
          if (claimed.count !== 1) {
            throw new BadRequestException("邀请码已失效");
          }
          return user;
        },
        { timeout: 15000 },
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException("用户名已被占用");
      }
      throw error;
    }

    const sessionId = await this.sessions.create(created.id);
    return { user: toAuthUser(created), sessionId };
  }
}
