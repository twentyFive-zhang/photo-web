import { INVITE_CODE_LENGTH, normalizeInviteCode } from "@photo/shared";

/** 邀请码格式：8 位大写字母数字（与后端生成字母表 A-Z0-9 一致）。 */
const INVITE_CODE_PATTERN = new RegExp(`^[A-Z0-9]{${INVITE_CODE_LENGTH}}$`);

/** 规范化后的邀请码是否合法（8 位大写字母数字）。 */
export function isValidInviteCode(raw: string): boolean {
  return INVITE_CODE_PATTERN.test(normalizeInviteCode(raw));
}

/**
 * 由当前访问 origin 拼邀请码注册链接：`<origin>/admin/login?code=<邀请码>`。
 * 不硬编码域名：生产公网入口（https://photo.jiangliuer.online）下即得精确注册 URL。
 */
export function buildInviteRegisterUrl(origin: string, code: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/admin/login?code=${encodeURIComponent(normalizeInviteCode(code))}`;
}

/**
 * 从 URL 查询串解析邀请码（`?code=`）：先经 normalizeInviteCode（trim + 大写）规范化，
 * 再校验格式；缺失或非法返回 null。
 */
export function parseInviteCodeFromSearch(search: string): string | null {
  const raw = new URLSearchParams(search).get("code");
  if (raw === null || !isValidInviteCode(raw)) {
    return null;
  }
  return normalizeInviteCode(raw);
}
