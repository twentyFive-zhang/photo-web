import { randomBytes } from "node:crypto";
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
  isTenantSocialQrKey,
  type LoginInput,
  MAIN_TENANT_NAME,
  normalizeInviteCode,
  normalizeLoginUsername,
  normalizeNickname,
  normalizeSocialLinks,
  type RegisterInput,
  type SocialLink,
  type SocialQrUploadResult,
  type TenantProfile,
  tenantSocialQrPrefix,
  type UpdateProfileInput,
  type UserRole,
} from "@photo/shared";
import { Prisma } from "@prisma/client";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { StorageService } from "../storage/storage.service.js";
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

const SOCIAL_QR_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** 孤儿平台二维码保护期：避免并发标签页刚上传未保存的文件被 GC 误删。 */
const SOCIAL_QR_ORPHAN_GRACE_MS = 60 * 60 * 1000;

function socialQrKeysOf(links: SocialLink[]): Set<string> {
  return new Set(
    links
      .map((link) => link.qrKey)
      .filter((key): key is string => key !== null),
  );
}

interface UserWithTenant {
  id: string;
  username: string;
  role: UserRole;
  mustChangePassword: boolean;
  tenantId: string;
  tenant: {
    name: string;
    nickname: string | null;
    socialLinks?: unknown;
  };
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

function toTenantProfile(
  user: UserWithTenant,
  socialLinks: SocialLink[],
): TenantProfile {
  return { ...toAuthUser(user), socialLinks };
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
    private readonly storage: StorageService,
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
   * 读取本人资料 + 本人租户的社交平台（JIANGLIUER-562）；
   * 权限由路由层保证：仅登录本人、非 @SuperAdmin、首次改密前不可用。
   */
  async getProfile(user: RequestUser): Promise<TenantProfile> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { name: true, nickname: true, socialLinks: true },
    });
    if (!tenant) {
      throw new UnauthorizedException("未登录");
    }
    return {
      id: user.id,
      username: user.username,
      nickname: tenant.nickname,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
      tenantId: user.tenantId,
      tenantName: tenant.name,
      socialLinks: normalizeSocialLinks(tenant.socialLinks),
    };
  }

  /**
   * 修改本人资料（ADR 0008 修订 + JIANGLIUER-562）：只改当前用户所属租户的
   * nickname 与/或 socialLinks；昵称空串 = 清除（存 null，展示回落用户名）。
   * 社交平台保存时校验二维码 key 必须属于本租户前缀，并清理被替换/删除的旧二维码。
   * 权限由路由层保证：仅登录本人、非 @SuperAdmin、首次改密前不可用。
   */
  async updateProfile(
    user: RequestUser,
    input: UpdateProfileInput,
  ): Promise<TenantProfile> {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      include: {
        tenant: { select: { name: true, nickname: true, socialLinks: true } },
      },
    });
    if (!dbUser) {
      throw new UnauthorizedException("未登录");
    }
    const currentLinks = normalizeSocialLinks(dbUser.tenant.socialLinks);
    const nickname =
      input.nickname !== undefined
        ? storedNickname(input.nickname)
        : dbUser.tenant.nickname;
    const nextLinks =
      input.socialLinks !== undefined
        ? normalizeSocialLinks(input.socialLinks)
        : currentLinks;

    if (input.socialLinks !== undefined) {
      for (const link of nextLinks) {
        if (
          link.qrKey !== null &&
          !isTenantSocialQrKey(link.qrKey, dbUser.tenantId)
        ) {
          throw new BadRequestException("二维码 key 不属于当前租户");
        }
      }
    }

    const tenantData: {
      nickname?: string | null;
      socialLinks?: SocialLink[];
    } = {};
    if (nickname !== dbUser.tenant.nickname) {
      tenantData.nickname = nickname;
    }
    if (input.socialLinks !== undefined) {
      tenantData.socialLinks = nextLinks;
    }
    if (Object.keys(tenantData).length > 0) {
      await this.prisma.tenant.update({
        where: { id: dbUser.tenantId },
        data: tenantData,
      });
    }

    if (input.socialLinks !== undefined) {
      const nextKeys = socialQrKeysOf(nextLinks);
      const staleKeys = currentLinks
        .map((link) => link.qrKey)
        .filter(
          (key): key is string =>
            key !== null &&
            !nextKeys.has(key) &&
            isTenantSocialQrKey(key, dbUser.tenantId),
        );
      if (staleKeys.length > 0) {
        // best effort：已替换/删除行的旧二维码清理失败不影响保存
        await this.storage.deleteMany(staleKeys).catch(() => undefined);
      }
      await this.cleanupOrphanTenantSocialQr(dbUser.tenantId, nextKeys);
    }

    return toTenantProfile(
      { ...dbUser, tenant: { ...dbUser.tenant, nickname } },
      nextLinks,
    );
  }

  /**
   * 上传本人租户的社交平台二维码（JIANGLIUER-562）：只写 storage（key 带租户前缀
   * `tenants/<tenantId>/social-qr-<hex>.<ext>`）并返回 key，前端保存资料时持久化。
   */
  async uploadSocialQr(
    user: RequestUser,
    file: Express.Multer.File,
  ): Promise<SocialQrUploadResult> {
    const ext = SOCIAL_QR_MIME_EXT[file.mimetype];
    if (!ext) {
      throw new BadRequestException("缺少文件字段 file 或类型不支持");
    }
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { socialLinks: true },
    });
    if (!tenant) {
      throw new UnauthorizedException("未登录");
    }
    const key = `${tenantSocialQrPrefix(user.tenantId)}${randomBytes(6).toString("hex")}.${ext}`;
    await this.storage.put(key, file.buffer);
    await this.cleanupOrphanTenantSocialQr(
      user.tenantId,
      socialQrKeysOf(normalizeSocialLinks(tenant.socialLinks)),
    );
    return { qrKey: key };
  }

  /**
   * 清理未保存引用的租户平台二维码（孤儿清理；仅限本人租户前缀，
   * 已被已保存 socialLinks 引用的 key 不删除）。
   */
  async deleteSocialQr(user: RequestUser, qrKey: string): Promise<void> {
    if (!isTenantSocialQrKey(qrKey, user.tenantId)) {
      throw new BadRequestException("二维码 key 不属于当前租户");
    }
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { socialLinks: true },
    });
    if (!tenant) {
      throw new UnauthorizedException("未登录");
    }
    if (socialQrKeysOf(normalizeSocialLinks(tenant.socialLinks)).has(qrKey)) {
      return;
    }
    await this.storage.deleteMany([qrKey]).catch(() => undefined);
  }

  /**
   * 兜底扫描本人租户前缀下 `tenants/<tenantId>/social-qr-*` 孤儿对象：
   * 不在已保存 socialLinks 引用中且超过保护期（1 小时）的删除，best effort。
   */
  private async cleanupOrphanTenantSocialQr(
    tenantId: string,
    persistedKeys: Set<string>,
  ): Promise<string[]> {
    let files: Array<{ key: string; lastModified: Date }>;
    try {
      files = await this.storage.list(tenantSocialQrPrefix(tenantId));
    } catch {
      return [];
    }
    const cutoff = Date.now() - SOCIAL_QR_ORPHAN_GRACE_MS;
    const orphans = files
      .filter(
        (file) =>
          !persistedKeys.has(file.key) &&
          file.lastModified.getTime() <= cutoff &&
          isTenantSocialQrKey(file.key, tenantId),
      )
      .map((file) => file.key);
    if (orphans.length > 0) {
      await this.storage.deleteMany(orphans).catch(() => undefined);
    }
    return orphans;
  }

  /**
   * 邀请码注册（两步第二步）：创建独立租户 + 账号（tenant name = username），
   * 在事务内新增一条邀请码兑换记录（一码多人：同一邀请码可被多个新用户使用），
   * 自动登录（返回新 sessionId）。
   */
  async register(
    input: RegisterInput,
  ): Promise<{ user: AuthUser; sessionId: string }> {
    // 先做一次前置校验给出具体原因（无效/过期/已撤销）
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
          // 一码多人：每次注册在事务内新增一条兑换记录。唯一约束
          // (inviteId, userId)/(inviteId, tenantId) 防重复；并发同名注册由
          // tenant.name / user.username 唯一约束拒绝（P2002 → 409）。
          await tx.inviteRedemption.create({
            data: {
              inviteId: invite.id,
              userId: user.id,
              tenantId: tenant.id,
              usedAt: now,
            },
          });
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
