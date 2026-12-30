import { randomInt } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Invite, InviteStatus, VerifyInviteResult } from "@photo/shared";
import {
  INVITE_CODE_LENGTH,
  INVITE_MAX_ACTIVE_PER_USER,
  INVITE_TTL_DAYS,
  normalizeInviteCode,
} from "@photo/shared";
import { Prisma } from "@prisma/client";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
import type { RequestUser } from "./current-user.js";

/** 8 位大写字母数字（排除易混淆字符不做，保持纯 A-Z0-9）。 */
const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;

const isUniqueViolation = (
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === "P2002";

const inviteInclude = {
  createdBy: {
    select: { username: true, tenant: { select: { nickname: true } } },
  },
  redemptions: {
    orderBy: { usedAt: "asc" },
    select: {
      usedAt: true,
      tenant: { select: { name: true, nickname: true } },
    },
  },
} satisfies Prisma.InviteCodeInclude;

type InviteWithRelations = Prisma.InviteCodeGetPayload<{
  include: typeof inviteInclude;
}>;

export function generateInviteCode(): string {
  let code = "";
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * 邀请码状态（优先级 REVOKED > EXPIRED > USED > UNUSED）：
 * 已撤销 / 已过期 / 已使用（已有 ≥1 条兑换记录，但仍可继续使用）/ 未使用。
 */
export function inviteStatusOf(
  invite: {
    revokedAt: Date | null;
    expiresAt: Date;
    redemptions: ReadonlyArray<unknown>;
  },
  now: Date = new Date(),
): InviteStatus {
  if (invite.revokedAt) {
    return "REVOKED";
  }
  if (invite.expiresAt.getTime() <= now.getTime()) {
    return "EXPIRED";
  }
  if (invite.redemptions.length > 0) {
    return "USED";
  }
  return "UNUSED";
}

function toInvite(invite: InviteWithRelations): Invite {
  return {
    id: invite.id,
    code: invite.code,
    status: inviteStatusOf(invite),
    createdById: invite.createdById,
    createdByUsername: invite.createdBy.username,
    createdByNickname: invite.createdBy.tenant.nickname,
    tenants: invite.redemptions.map((redemption) => ({
      name: redemption.tenant.name,
      nickname: redemption.tenant.nickname,
      usedAt: redemption.usedAt.toISOString(),
    })),
    expiresAt: invite.expiresAt.toISOString(),
    revokedAt: invite.revokedAt?.toISOString() ?? null,
    createdAt: invite.createdAt.toISOString(),
  };
}

/** 邀请码不可用时的具体原因文案（无效/已撤销/已过期）；已有人使用不再阻断。 */
export function inviteFailureMessage(
  invite: {
    revokedAt: Date | null;
    expiresAt: Date;
  } | null,
  now: Date = new Date(),
): string | null {
  if (!invite) {
    return "邀请码无效";
  }
  if (invite.revokedAt) {
    return "邀请码已撤销";
  }
  if (invite.expiresAt.getTime() <= now.getTime()) {
    return "邀请码已过期";
  }
  return null;
}

@Injectable()
export class InviteService {
  constructor(private readonly prisma: PrismaService) {}

  /** 生成邀请码：每人同时最多 10 张可用（未撤销且未过期；已被使用过仍计入）。 */
  async create(user: RequestUser): Promise<Invite> {
    const now = new Date();
    const activeCount = await this.prisma.inviteCode.count({
      where: {
        createdById: user.id,
        revokedAt: null,
        expiresAt: { gt: now },
      },
    });
    if (activeCount >= INVITE_MAX_ACTIVE_PER_USER) {
      throw new BadRequestException(
        `同时最多 ${INVITE_MAX_ACTIVE_PER_USER} 张可用邀请码`,
      );
    }
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const row = await this.prisma.inviteCode.create({
          data: {
            code: generateInviteCode(),
            createdById: user.id,
            expiresAt,
          },
          include: inviteInclude,
        });
        return toInvite(row);
      } catch (error) {
        if (!isUniqueViolation(error) || attempt === 4) {
          throw error;
        }
      }
    }
    throw new Error("unreachable");
  }

  /** 普通用户只看自己的邀请码；超管看全部。 */
  async list(user: RequestUser): Promise<Invite[]> {
    const rows = await this.prisma.inviteCode.findMany({
      where: user.role === "super_admin" ? {} : { createdById: user.id },
      orderBy: { createdAt: "desc" },
      include: inviteInclude,
    });
    return rows.map(toInvite);
  }

  /**
   * 撤销：普通用户只能撤销自己的；超管可撤销全部。
   * 任何未撤销的邀请码均可撤销（含已有人使用过的）；撤销后不再能被新用户使用，
   * 已注册租户不受影响。重复撤销幂等返回。
   */
  async revoke(user: RequestUser, id: string): Promise<Invite> {
    const invite = await this.prisma.inviteCode.findUnique({
      where: { id },
      include: inviteInclude,
    });
    if (
      !invite ||
      (user.role !== "super_admin" && invite.createdById !== user.id)
    ) {
      throw new NotFoundException("邀请码不存在");
    }
    if (invite.revokedAt) {
      return toInvite(invite);
    }
    const updated = await this.prisma.inviteCode.update({
      where: { id },
      data: { revokedAt: new Date() },
      include: inviteInclude,
    });
    return toInvite(updated);
  }

  /** 校验邀请码可用性（无效/已撤销/已过期抛 400）；可用返回记录。 */
  async assertUsable(
    rawCode: string,
  ): Promise<{ id: string; expiresAt: Date }> {
    const code = normalizeInviteCode(rawCode);
    const invite = await this.prisma.inviteCode.findUnique({
      where: { code },
      select: { id: true, expiresAt: true, revokedAt: true },
    });
    const message = inviteFailureMessage(invite);
    if (message || !invite) {
      throw new BadRequestException(message ?? "邀请码无效");
    }
    return { id: invite.id, expiresAt: invite.expiresAt };
  }

  /** 注册第一步：校验邀请码，返回过期时间。 */
  async verify(rawCode: string): Promise<VerifyInviteResult> {
    const invite = await this.assertUsable(rawCode);
    return { valid: true, expiresAt: invite.expiresAt.toISOString() };
  }
}
