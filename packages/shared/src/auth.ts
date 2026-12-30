import { z } from "zod";
import { socialLinkSchema } from "./settings.js";

/** 主租户名（= 内置超管 admin 的用户名）；存量数据全部归属该租户。 */
export const MAIN_TENANT_NAME = "admin";

/** 主租户内置超管账号（仅 User 表为空时由启动 bootstrap 创建）。 */
export const BOOTSTRAP_ADMIN_USERNAME = "admin";
export const BOOTSTRAP_ADMIN_PASSWORD = "123456";

/** Session cookie 名与 Redis key 前缀（ADR 0008）。 */
export const SESSION_COOKIE_NAME = "photo_sid";
export const SESSION_REDIS_PREFIX = "photo:sess:";
export const SESSION_USER_SET_PREFIX = "photo:user_sess:";
export const SESSION_TTL_DAYS = 7;

/** 密码最短长度（ADR 0008：≥ 6 位）。 */
export const MIN_PASSWORD_LENGTH = 6;

/** 登录限速：5 次/分钟/IP。 */
export const LOGIN_RATE_LIMIT = 5;
export const LOGIN_RATE_TTL_MS = 60_000;

/** 邀请码：8 位大写字母数字、一码多人（同一张码可被多个新用户注册使用）、7 天过期、可撤销；每人同时最多 10 张可用（未撤销且未过期）。 */
export const INVITE_CODE_LENGTH = 8;
export const INVITE_TTL_DAYS = 7;
export const INVITE_MAX_ACTIVE_PER_USER = 10;

export const userRoleSchema = z.enum(["super_admin", "user"]);
export type UserRole = z.infer<typeof userRoleSchema>;

/** 用户名规范：trim + 小写 + 3–20 位 [a-z0-9_]。 */
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,20}$/, "用户名需为 3–20 位字母、数字或下划线");

/** 昵称最长长度（按 Unicode 码点计数：1 个中文 / emoji = 1 个字）。 */
export const NICKNAME_MAX_LENGTH = 20;

/** 昵称黑名单：Unicode 控制/格式/代理/私用/未分配字符 + 双向控制字符（零宽、RLO 等）+ 不可见填充/空白符号（Hangul filler、Braille blank）。 */
const NICKNAME_FORBIDDEN_PATTERN =
  /[\p{C}\u061C\u202A-\u202E\u2066-\u2069\u115F\u1160\u2800\u3164\uFFA0]/u;

/** 至少含一个可见基础字符（排除纯组合符号/空白）。 */
const NICKNAME_VISIBLE_PATTERN = /[^\p{M}\p{Z}\p{C}]/u;

/** 昵称规范化：NFC + 去首尾空白（空串 = 清除昵称）。 */
export function normalizeNickname(raw: string): string {
  return raw.normalize("NFC").trim();
}

/** 校验已规范化昵称：合法（含空串 = 清除）返回 null，否则返回错误文案。 */
export function validateNickname(normalized: string): string | null {
  if (normalized.length === 0) {
    return null;
  }
  if (NICKNAME_FORBIDDEN_PATTERN.test(normalized)) {
    return "昵称不能包含控制字符、零宽字符、双向控制字符或不可见填充字符";
  }
  if (!NICKNAME_VISIBLE_PATTERN.test(normalized)) {
    return "昵称至少需要包含一个可见字符";
  }
  if ([...normalized].length > NICKNAME_MAX_LENGTH) {
    return `昵称最长 ${NICKNAME_MAX_LENGTH} 个字`;
  }
  if (normalized.normalize("NFKC").trim().toLowerCase() === MAIN_TENANT_NAME) {
    return `昵称不能使用保留名 ${MAIN_TENANT_NAME}`;
  }
  return null;
}

/**
 * 昵称规范（ADR 0008 修订）：NFC + trim；空串合法（= 清除，入库 null）；
 * 1–20 个 Unicode 码点；禁控制/零宽/双向/不可见填充字符，且至少含一个可见字符；
 * 禁与保留名 admin 忽略大小写/全半角相同；
 * 允许中文、英文、数字、空格、标点与单码点 emoji；不要求唯一。
 */
export const nicknameSchema = z
  .string()
  .transform(normalizeNickname)
  .superRefine((value, ctx) => {
    const message = validateNickname(value);
    if (message) {
      ctx.addIssue({ code: "custom", message });
    }
  });

/** 展示名：昵称优先，空则回落用户名（ADR 0008 修订）。 */
export function displayNameOf(
  nickname: string | null | undefined,
  username: string,
): string {
  return nickname && nickname.length > 0 ? nickname : username;
}

/** 密码规范：≥ 6 位。 */
export const passwordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `密码至少 ${MIN_PASSWORD_LENGTH} 位`)
  .max(128, "密码最长 128 位");

/** 登录成功 / auth/me 的当前用户视图。nickname 为租户展示昵称，空则展示用户名。 */
export const authUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  /** 租户昵称（ADR 0008 修订；可为中文，null 表示未设置）。 */
  nickname: z.string().nullable(),
  role: userRoleSchema,
  mustChangePassword: z.boolean(),
  tenantId: z.string(),
  tenantName: z.string(),
});
export type AuthUser = z.infer<typeof authUserSchema>;

/** 个人资料视图（JIANGLIUER-562）：AuthUser + 本人租户的社交平台配置。 */
export const tenantProfileSchema = authUserSchema.extend({
  socialLinks: z.array(socialLinkSchema),
});
export type TenantProfile = z.infer<typeof tenantProfileSchema>;

export const loginInputSchema = z.object({
  username: z.string().trim().min(1, "请输入账号"),
  password: z.string().min(1, "请输入密码"),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export const verifyInviteInputSchema = z.object({
  code: z.string().trim().min(1, "请输入邀请码"),
});
export type VerifyInviteInput = z.infer<typeof verifyInviteInputSchema>;

export const verifyInviteResultSchema = z.object({
  valid: z.literal(true),
  expiresAt: z.string(),
});
export type VerifyInviteResult = z.infer<typeof verifyInviteResultSchema>;

export const registerInputSchema = z.object({
  code: z.string().trim().min(1, "请输入邀请码"),
  username: usernameSchema,
  /** 可选展示昵称（允许中文）；留空/全空白 = 不设置，展示回落用户名。 */
  nickname: nicknameSchema.optional(),
  password: passwordSchema,
});
export type RegisterInput = z.infer<typeof registerInputSchema>;

/**
 * 修改本人资料（JIANGLIUER-562）：昵称（空串 = 清除，回落显示用户名）与
 * 本人租户社交平台（最多 20 条，平台二维码 key 须属于本租户前缀）均可选，至少提供一个。
 */
export const updateProfileInputSchema = z
  .object({
    nickname: nicknameSchema.optional(),
    socialLinks: z.array(socialLinkSchema).max(20).optional(),
  })
  .refine(
    (data) => data.nickname !== undefined || data.socialLinks !== undefined,
    "至少提供一个要更新的字段",
  );
export type UpdateProfileInput = z.infer<typeof updateProfileInputSchema>;

export const changePasswordInputSchema = z.object({
  oldPassword: z.string().min(1, "请输入当前密码"),
  newPassword: passwordSchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;

/**
 * 邀请码状态：未使用 / 已使用（已有 ≥1 条兑换记录，但仍可继续使用）/
 * 已过期 / 已撤销。优先级：REVOKED > EXPIRED > USED > UNUSED。
 */
export const inviteStatusSchema = z.enum([
  "UNUSED",
  "USED",
  "EXPIRED",
  "REVOKED",
]);
export type InviteStatus = z.infer<typeof inviteStatusSchema>;

/** 邀请码已对应的租户（每次成功注册生成一条兑换记录）。 */
export const inviteTenantSchema = z.object({
  /** 租户名（= 注册用户名）。 */
  name: z.string(),
  /** 租户昵称（可为 null；未设置时只展示租户名）。 */
  nickname: z.string().nullable(),
  /** 兑换时间（ISO 字符串）。 */
  usedAt: z.string(),
});
export type InviteTenant = z.infer<typeof inviteTenantSchema>;

export const inviteSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: inviteStatusSchema,
  createdById: z.string(),
  createdByUsername: z.string(),
  /** 创建人昵称（可为 null；展示名 = nickname || username）。 */
  createdByNickname: z.string().nullable(),
  /** 已对应租户列表（按兑换时间升序；0 条 = 未使用）。 */
  tenants: z.array(inviteTenantSchema),
  expiresAt: z.string(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Invite = z.infer<typeof inviteSchema>;

/** 超管用户管理列表行（每用户 = 一个独立租户）。 */
export const userSummarySchema = z.object({
  id: z.string(),
  username: z.string(),
  /** 租户昵称（ADR 0008 修订；null 表示未设置）。 */
  nickname: z.string().nullable(),
  role: userRoleSchema,
  disabled: z.boolean(),
  mustChangePassword: z.boolean(),
  tenantId: z.string(),
  tenantName: z.string(),
  photoCount: z.number().int(),
  albumCount: z.number().int(),
  createdAt: z.string(),
});
export type UserSummary = z.infer<typeof userSummarySchema>;

export const setUserDisabledInputSchema = z.object({
  disabled: z.boolean(),
});
export type SetUserDisabledInput = z.infer<typeof setUserDisabledInputSchema>;

export const resetPasswordInputSchema = z.object({
  password: passwordSchema,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordInputSchema>;

export const deleteUserInputSchema = z.object({
  confirmUsername: z.string().trim().min(1, "请输入用户名确认"),
});
export type DeleteUserInput = z.infer<typeof deleteUserInputSchema>;

/** 邀请码规范化：trim + 转大写（校验/注册共用，宽容用户小写输入）。 */
export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase();
}

/** 登录账号规范化：trim + 小写（登录大小写不敏感）。 */
export function normalizeLoginUsername(raw: string): string {
  return raw.trim().toLowerCase();
}
