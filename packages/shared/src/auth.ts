import { z } from "zod";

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

/** 邀请码：8 位大写字母数字、一次性、7 天过期、每人同时最多 10 张未使用。 */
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

/** 密码规范：≥ 6 位。 */
export const passwordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `密码至少 ${MIN_PASSWORD_LENGTH} 位`)
  .max(128, "密码最长 128 位");

/** 登录成功 / auth/me 的当前用户视图。 */
export const authUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  role: userRoleSchema,
  mustChangePassword: z.boolean(),
  tenantId: z.string(),
  tenantName: z.string(),
});
export type AuthUser = z.infer<typeof authUserSchema>;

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
  password: passwordSchema,
});
export type RegisterInput = z.infer<typeof registerInputSchema>;

export const changePasswordInputSchema = z.object({
  oldPassword: z.string().min(1, "请输入当前密码"),
  newPassword: passwordSchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;

/** 邀请码状态：未使用 / 已使用 / 已过期 / 已撤销。 */
export const inviteStatusSchema = z.enum([
  "UNUSED",
  "USED",
  "EXPIRED",
  "REVOKED",
]);
export type InviteStatus = z.infer<typeof inviteStatusSchema>;

export const inviteSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: inviteStatusSchema,
  createdById: z.string(),
  createdByUsername: z.string(),
  usedByUsername: z.string().nullable(),
  expiresAt: z.string(),
  usedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Invite = z.infer<typeof inviteSchema>;

/** 超管用户管理列表行（每用户 = 一个独立租户）。 */
export const userSummarySchema = z.object({
  id: z.string(),
  username: z.string(),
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
