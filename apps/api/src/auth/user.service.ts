import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  DeleteUserInput,
  ResetPasswordInput,
  SetUserDisabledInput,
  UserSummary,
} from "@photo/shared";
import { depthKey } from "../parallax/parallax.constants.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { StorageService } from "../storage/storage.service.js";
import type { RequestUser } from "./current-user.js";
import { hashPassword } from "./password.util.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { SessionService } from "./session.service.js";

/**
 * 超管用户/租户管理（ADR 0008）：列表、禁用/启用、重置密码、删除租户。
 * 每个用户 = 一个独立租户（1:1）；删除租户 = 硬删 DB 数据 + 本地变体，
 * 租户行保留占位（deletedAt），用户名永久不可复用；网盘文件保留。
 */
@Injectable()
export class UserService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly sessions: SessionService,
  ) {}

  async list(): Promise<UserSummary[]> {
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: "asc" },
      include: { tenant: { select: { name: true, nickname: true } } },
    });
    const [photoCounts, albumCounts] = await Promise.all([
      this.prisma.photo.groupBy({
        by: ["tenantId"],
        _count: { _all: true },
      }),
      this.prisma.album.groupBy({
        by: ["tenantId"],
        _count: { _all: true },
      }),
    ]);
    const photoByTenant = new Map(
      photoCounts.map((row) => [row.tenantId, row._count._all]),
    );
    const albumByTenant = new Map(
      albumCounts.map((row) => [row.tenantId, row._count._all]),
    );
    return users.map((user) => ({
      id: user.id,
      username: user.username,
      nickname: user.tenant.nickname,
      role: user.role,
      disabled: user.disabled,
      mustChangePassword: user.mustChangePassword,
      tenantId: user.tenantId,
      tenantName: user.tenant.name,
      photoCount: photoByTenant.get(user.tenantId) ?? 0,
      albumCount: albumByTenant.get(user.tenantId) ?? 0,
      createdAt: user.createdAt.toISOString(),
    }));
  }

  /** 禁用/启用：禁用立即踢全部 session；不能禁用自己。 */
  async setDisabled(
    current: RequestUser,
    userId: string,
    input: SetUserDisabledInput,
  ): Promise<UserSummary> {
    const user = await this.requireUser(userId);
    if (input.disabled && user.id === current.id) {
      throw new BadRequestException("不能禁用当前登录的账号");
    }
    if (user.tenant.deletedAt) {
      throw new NotFoundException("用户不存在");
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { disabled: input.disabled },
    });
    if (input.disabled) {
      await this.sessions.destroyUserSessions(userId);
    }
    const [photoCount, albumCount] = await Promise.all([
      this.prisma.photo.count({ where: { tenantId: user.tenantId } }),
      this.prisma.album.count({ where: { tenantId: user.tenantId } }),
    ]);
    return {
      id: user.id,
      username: user.username,
      nickname: user.tenant.nickname,
      role: user.role,
      disabled: input.disabled,
      mustChangePassword: user.mustChangePassword,
      tenantId: user.tenantId,
      tenantName: user.tenant.name,
      photoCount,
      albumCount,
      createdAt: user.createdAt.toISOString(),
    };
  }

  /** 重置密码：超管设新密码（≥6），下次登录强制改密；踢全部 session。 */
  async resetPassword(
    userId: string,
    input: ResetPasswordInput,
  ): Promise<UserSummary> {
    const user = await this.requireUser(userId);
    if (user.tenant.deletedAt) {
      throw new NotFoundException("用户不存在");
    }
    const passwordHash = await hashPassword(input.password);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, mustChangePassword: true },
    });
    await this.sessions.destroyUserSessions(userId);
    const [photoCount, albumCount] = await Promise.all([
      this.prisma.photo.count({ where: { tenantId: user.tenantId } }),
      this.prisma.album.count({ where: { tenantId: user.tenantId } }),
    ]);
    return {
      id: user.id,
      username: user.username,
      nickname: user.tenant.nickname,
      role: user.role,
      disabled: user.disabled,
      mustChangePassword: true,
      tenantId: user.tenantId,
      tenantName: user.tenant.name,
      photoCount,
      albumCount,
      createdAt: user.createdAt.toISOString(),
    };
  }

  /**
   * 删除用户/租户（硬删，二次确认输入用户名）：
   * 删租户下照片/专辑/标签/用户（邀请码随用户级联），清本地原件/变体/深度图；
   * 租户行写 deletedAt 占位（用户名永久占用）；网盘文件保留。
   */
  async remove(
    current: RequestUser,
    userId: string,
    input: DeleteUserInput,
  ): Promise<void> {
    const user = await this.requireUser(userId);
    if (user.id === current.id) {
      throw new BadRequestException("不能删除当前登录的账号");
    }
    if (user.tenant.deletedAt) {
      throw new NotFoundException("用户不存在");
    }
    if (input.confirmUsername.trim().toLowerCase() !== user.username) {
      throw new BadRequestException("确认用户名不匹配");
    }
    const tenantId = user.tenantId;
    const photos = await this.prisma.photo.findMany({
      where: { tenantId },
      select: {
        originalKey: true,
        publicId: true,
        renditions: { select: { key: true } },
      },
    });

    await this.prisma.$transaction(
      async (tx) => {
        await tx.photo.deleteMany({ where: { tenantId } });
        await tx.album.deleteMany({ where: { tenantId } });
        await tx.tag.deleteMany({ where: { tenantId } });
        // 邀请码 createdBy 级联删除（其兑换记录随之级联删除）；
        // 该用户作为兑换人的记录 userId 置空（SetNull），租户行保留 → 列表仍展示租户名
        await tx.user.deleteMany({ where: { tenantId } });
        await tx.tenant.update({
          where: { id: tenantId },
          data: { deletedAt: new Date() },
        });
      },
      { timeout: 30000 },
    );

    // 本地变体/暂存原件/深度图尽力清理；网盘文件按删除不变量保留
    await this.storage.deleteMany(
      photos.flatMap((photo) => [
        photo.originalKey,
        ...photo.renditions.map((rendition) => rendition.key),
        depthKey(photo.publicId),
      ]),
    );
  }

  private async requireUser(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        tenant: { select: { name: true, nickname: true, deletedAt: true } },
      },
    });
    if (!user) {
      throw new NotFoundException("用户不存在");
    }
    return user;
  }
}
