import { z } from "zod";

/** 平台用户名长度上限（前后台共用）。 */
export const SOCIAL_USERNAME_MAX_LENGTH = 100;

export const SOCIAL_PLATFORM_KEYS = [
  "weibo",
  "xiaohongshu",
  "douyin",
  "bilibili",
  "wechat",
  "qq",
  "zhihu",
  "douban",
  "github",
  "instagram",
  "x",
  "youtube",
  "facebook",
  "tiktok",
  "telegram",
  "other",
] as const;
export type SocialPlatformKey = (typeof SOCIAL_PLATFORM_KEYS)[number];

export interface SocialPlatformDef {
  key: SocialPlatformKey;
  label: string;
  /** 主页 URL 模板，`{username}` 为占位；null = 无主页模板（只展示用户名） */
  urlTemplate: string | null;
}

/**
 * 常用社交平台（JIANGLIUER-558）：后台下拉只允许从中选择。
 * `other` 仅作历史旧 label 未命中任何平台时的兜底（保留旧 label 与旧链接）。
 */
export const SOCIAL_PLATFORMS: readonly SocialPlatformDef[] = [
  { key: "weibo", label: "微博", urlTemplate: "https://weibo.com/{username}" },
  {
    key: "xiaohongshu",
    label: "小红书",
    urlTemplate: "https://www.xiaohongshu.com/user/profile/{username}",
  },
  {
    key: "douyin",
    label: "抖音",
    urlTemplate: "https://www.douyin.com/user/{username}",
  },
  {
    key: "bilibili",
    label: "哔哩哔哩",
    urlTemplate: "https://space.bilibili.com/{username}",
  },
  { key: "wechat", label: "微信", urlTemplate: null },
  { key: "qq", label: "QQ", urlTemplate: null },
  {
    key: "zhihu",
    label: "知乎",
    urlTemplate: "https://www.zhihu.com/people/{username}",
  },
  {
    key: "douban",
    label: "豆瓣",
    urlTemplate: "https://www.douban.com/people/{username}",
  },
  {
    key: "github",
    label: "GitHub",
    urlTemplate: "https://github.com/{username}",
  },
  {
    key: "instagram",
    label: "Instagram",
    urlTemplate: "https://instagram.com/{username}",
  },
  { key: "x", label: "X（Twitter）", urlTemplate: "https://x.com/{username}" },
  {
    key: "youtube",
    label: "YouTube",
    urlTemplate: "https://www.youtube.com/@{username}",
  },
  {
    key: "facebook",
    label: "Facebook",
    urlTemplate: "https://www.facebook.com/{username}",
  },
  {
    key: "tiktok",
    label: "TikTok",
    urlTemplate: "https://www.tiktok.com/@{username}",
  },
  {
    key: "telegram",
    label: "Telegram",
    urlTemplate: "https://t.me/{username}",
  },
  { key: "other", label: "其他", urlTemplate: null },
];

const SOCIAL_PLATFORM_MAP = new Map<string, SocialPlatformDef>(
  SOCIAL_PLATFORMS.map((platform) => [platform.key, platform]),
);

export const socialPlatformSchema = z.enum(SOCIAL_PLATFORM_KEYS);

/** 平台 key 是否为常用平台之一。 */
export function isSocialPlatformKey(value: string): value is SocialPlatformKey {
  return SOCIAL_PLATFORM_MAP.has(value);
}

export function getSocialPlatform(key: string): SocialPlatformDef | undefined {
  return SOCIAL_PLATFORM_MAP.get(key);
}

/** 平台展示名；未知 key 原样返回（兜底，不抛错）。 */
export function socialPlatformLabel(key: string): string {
  return SOCIAL_PLATFORM_MAP.get(key)?.label ?? key;
}

/** 用户名规范化：trim + 去掉首部 @（模板自带 @ 的平台避免重复）。 */
export function normalizeSocialUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

/** 由平台模板 + 用户名生成主页链接；无模板或用户名为空返回 null。 */
export function buildSocialProfileUrl(
  platform: string,
  username: string,
): string | null {
  const platformDef = SOCIAL_PLATFORM_MAP.get(platform);
  if (!platformDef?.urlTemplate) return null;
  const handle = normalizeSocialUsername(username);
  if (!handle) return null;
  return platformDef.urlTemplate.replace(
    "{username}",
    encodeURIComponent(handle),
  );
}

export const socialLinkSchema = z.object({
  platform: socialPlatformSchema,
  username: z
    .string()
    .trim()
    .min(1, "用户名不能为空")
    .max(
      SOCIAL_USERNAME_MAX_LENGTH,
      `用户名最长 ${SOCIAL_USERNAME_MAX_LENGTH} 字`,
    ),
  qrKey: z.string().min(1, "二维码 key 不能为空").nullable().default(null),
  /**
   * 兼容历史数据：旧 `{label,url}` 未命中常用平台时归入 other，
   * 旧 label 存入 username、旧链接地址保留在此（前台仍可点击）。
   */
  legacyUrl: z.url("旧链接格式不正确").nullable().optional(),
});
export type SocialLink = z.infer<typeof socialLinkSchema>;

export const siteSettingSchema = z.object({
  siteName: z.string(),
  siteDescription: z.string(),
  about: z.string(),
  contactEmail: z.string().nullable(),
  wechatQrKey: z.string().nullable(),
  socialLinks: z.array(socialLinkSchema),
  netdiskDailyScan: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SiteSetting = z.infer<typeof siteSettingSchema>;

export const updateSiteSettingInputSchema = z
  .object({
    siteName: z.string().min(1, "站点名不能为空").max(100).optional(),
    siteDescription: z.string().max(500).optional(),
    about: z.string().max(20000).optional(),
    contactEmail: z
      .union([z.email("邮箱格式不正确"), z.literal("")])
      .nullable()
      .optional(),
    wechatQrKey: z.string().nullable().optional(),
    socialLinks: z.array(socialLinkSchema).max(20).optional(),
    netdiskDailyScan: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, "至少提供一个要更新的字段");
export type UpdateSiteSettingInput = z.infer<
  typeof updateSiteSettingInputSchema
>;

/** 平台二维码上传返回：只返回 storage key，由前端写回该行表单，保存 socialLinks 时持久化。 */
export const socialQrUploadResultSchema = z.object({ qrKey: z.string() });
export type SocialQrUploadResult = z.infer<typeof socialQrUploadResultSchema>;

/** 平台二维码 storage key 格式（仅允许 settings/social-qr-<hex>.<png|jpg|webp>）。 */
export const SOCIAL_QR_KEY_REGEX =
  /^settings\/social-qr-[0-9a-f]+\.(?:png|jpg|webp)$/;

/** 清理未保存的平台二维码上传对象（孤儿清理）请求体。 */
export const deleteSocialQrInputSchema = z.object({
  qrKey: z.string().regex(SOCIAL_QR_KEY_REGEX, "二维码 key 格式不正确"),
});
export type DeleteSocialQrInput = z.infer<typeof deleteSocialQrInputSchema>;

/**
 * 租户个人资料的平台二维码 storage key 前缀（JIANGLIUER-562）：
 * `tenants/<tenantId>/social-qr-`（含尾 `-`，直接用于拼接 key 与按前缀列举孤儿）。
 */
export function tenantSocialQrPrefix(tenantId: string): string {
  return `tenants/${tenantId}/social-qr-`;
}

const TENANT_SOCIAL_QR_KEY_SUFFIX = /^[0-9a-f]+\.(?:png|jpg|webp)$/;

/** 租户级平台二维码 storage key 泛格式（租户归属另由 isTenantSocialQrKey 校验）。 */
export const TENANT_SOCIAL_QR_KEY_REGEX =
  /^tenants\/[A-Za-z0-9_-]+\/social-qr-[0-9a-f]+\.(?:png|jpg|webp)$/;

/** key 是否属于指定租户的社交平台二维码（严格租户隔离，防止引用他人 key）。 */
export function isTenantSocialQrKey(qrKey: string, tenantId: string): boolean {
  if (!tenantId) return false;
  const prefix = tenantSocialQrPrefix(tenantId);
  if (!qrKey.startsWith(prefix)) return false;
  return TENANT_SOCIAL_QR_KEY_SUFFIX.test(qrKey.slice(prefix.length));
}

/** 清理未保存的租户平台二维码上传对象请求体。 */
export const deleteTenantSocialQrInputSchema = z.object({
  qrKey: z.string().regex(TENANT_SOCIAL_QR_KEY_REGEX, "二维码 key 格式不正确"),
});
export type DeleteTenantSocialQrInput = z.infer<
  typeof deleteTenantSocialQrInputSchema
>;

const LEGACY_LABEL_ALIASES = new Map<string, SocialPlatformKey>([
  ["微博", "weibo"],
  ["新浪微博", "weibo"],
  ["weibo", "weibo"],
  ["小红书", "xiaohongshu"],
  ["红书", "xiaohongshu"],
  ["xiaohongshu", "xiaohongshu"],
  ["xhs", "xiaohongshu"],
  ["抖音", "douyin"],
  ["douyin", "douyin"],
  ["哔哩哔哩", "bilibili"],
  ["哔喱哔喱", "bilibili"],
  ["b站", "bilibili"],
  ["bilibili", "bilibili"],
  ["微信", "wechat"],
  ["wechat", "wechat"],
  ["weixin", "wechat"],
  ["qq", "qq"],
  ["腾讯qq", "qq"],
  ["知乎", "zhihu"],
  ["zhihu", "zhihu"],
  ["豆瓣", "douban"],
  ["douban", "douban"],
  ["github", "github"],
  ["gh", "github"],
  ["instagram", "instagram"],
  ["ins", "instagram"],
  ["ig", "instagram"],
  ["x", "x"],
  ["twitter", "x"],
  ["推特", "x"],
  ["x（twitter）", "x"],
  ["x(twitter)", "x"],
  ["youtube", "youtube"],
  ["油管", "youtube"],
  ["facebook", "facebook"],
  ["脸书", "facebook"],
  ["tiktok", "tiktok"],
  ["telegram", "telegram"],
  ["tg", "telegram"],
  ["电报", "telegram"],
  ["其他", "other"],
  ["other", "other"],
]);

const LEGACY_HOST_SUFFIXES: ReadonlyArray<
  readonly [string, SocialPlatformKey]
> = [
  ["weibo.com", "weibo"],
  ["weibo.cn", "weibo"],
  ["xiaohongshu.com", "xiaohongshu"],
  ["xhslink.com", "xiaohongshu"],
  ["douyin.com", "douyin"],
  ["iesdouyin.com", "douyin"],
  ["bilibili.com", "bilibili"],
  ["b23.tv", "bilibili"],
  ["weixin.qq.com", "wechat"],
  ["u.wechat.com", "wechat"],
  ["qq.com", "qq"],
  ["zhihu.com", "zhihu"],
  ["douban.com", "douban"],
  ["github.com", "github"],
  ["instagram.com", "instagram"],
  ["x.com", "x"],
  ["twitter.com", "x"],
  ["youtube.com", "youtube"],
  ["youtu.be", "youtube"],
  ["facebook.com", "facebook"],
  ["fb.com", "facebook"],
  ["tiktok.com", "tiktok"],
  ["t.me", "telegram"],
  ["telegram.me", "telegram"],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function resolveLegacyPlatformFromLabel(
  label: string,
): SocialPlatformKey | undefined {
  const normalized = label.trim().toLowerCase().replace(/\s+/g, "");
  return LEGACY_LABEL_ALIASES.get(normalized);
}

function resolveLegacyPlatformFromUrl(
  url: URL | null,
): SocialPlatformKey | undefined {
  if (!url) return undefined;
  const hostname = url.hostname.toLowerCase();
  for (const [suffix, platform] of LEGACY_HOST_SUFFIXES) {
    if (hostname === suffix || hostname.endsWith(`.${suffix}`)) {
      return platform;
    }
  }
  return undefined;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function pathSegments(url: URL): string[] {
  return url.pathname.split("/").filter(Boolean).map(decodeSegment);
}

function stripAt(value: string): string {
  return value.replace(/^@+/, "");
}

function segmentAfter(segments: string[], keyword: string): string | null {
  const index = segments.findIndex(
    (segment) => segment.toLowerCase() === keyword,
  );
  if (index === -1) return null;
  return segments[index + 1] ?? null;
}

function lastSegment(segments: string[]): string | null {
  return segments.at(-1) ?? null;
}

/** 从旧链接 URL 尽力解析用户名；无法解析返回 null。 */
function extractLegacyUsername(
  platform: SocialPlatformKey,
  url: URL,
): string | null {
  const segments = pathSegments(url);
  switch (platform) {
    case "xiaohongshu":
      return segmentAfter(segments, "profile") ?? lastSegment(segments);
    case "douyin":
      return segmentAfter(segments, "user") ?? lastSegment(segments);
    case "bilibili":
      return segments[0] ?? null;
    case "weibo":
      if (segments[0] === "u" || segments[0] === "n") {
        return segments[1] ?? null;
      }
      return segments[0] ?? null;
    case "zhihu":
      return segmentAfter(segments, "people") ?? lastSegment(segments);
    case "douban":
      return segmentAfter(segments, "people") ?? lastSegment(segments);
    case "youtube": {
      const first = segments[0];
      if (first?.startsWith("@")) return stripAt(first) || null;
      if (first === "channel" || first === "c" || first === "user") {
        return segments[1] ?? null;
      }
      return lastSegment(segments);
    }
    case "tiktok": {
      const first = segments[0];
      if (first?.startsWith("@")) return stripAt(first) || null;
      return lastSegment(segments);
    }
    case "telegram": {
      const first = segments[0];
      return first ? stripAt(first) || null : null;
    }
    case "facebook": {
      if (segments[0] === "profile.php") {
        const id = url.searchParams.get("id")?.trim();
        return id ? id : null;
      }
      const first = segments[0];
      return first ? stripAt(first) || null : null;
    }
    case "github":
    case "instagram":
    case "x": {
      const first = segments[0];
      return first ? stripAt(first) || null : null;
    }
    case "wechat":
    case "qq":
    case "other":
      return lastSegment(segments);
    default:
      return lastSegment(segments) ?? (url.hostname || null);
  }
}

function cleanUsername(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed;
}

function normalizeNewSocialLink(
  raw: Record<string, unknown>,
): SocialLink | null {
  const platformValue =
    typeof raw.platform === "string" ? raw.platform.trim() : "";
  const platform: SocialPlatformKey = isSocialPlatformKey(platformValue)
    ? platformValue
    : "other";
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  const username =
    cleanUsername(typeof raw.username === "string" ? raw.username : "") ??
    cleanUsername(label);
  if (!username) return null;

  const qrKey =
    typeof raw.qrKey === "string" && raw.qrKey.trim() ? raw.qrKey.trim() : null;
  const legacyUrlRaw =
    typeof raw.legacyUrl === "string" ? raw.legacyUrl.trim() : "";
  const legacyUrl =
    legacyUrlRaw && parseHttpUrl(legacyUrlRaw) ? legacyUrlRaw : undefined;

  return {
    platform,
    username,
    qrKey,
    ...(legacyUrl ? { legacyUrl } : {}),
  };
}

/**
 * 旧 `{label,url}` 数据转换为新结构（JIANGLIUER-558）：
 * - 新结构（含 platform）原样规范化；
 * - 旧数据：label 命中平台直接用，否则按 URL host 映射，仍未命中归 other；
 * - 用户名从 URL 尽力解析；解析失败回落 label / 原 URL；
 * - other 保留旧 label（username）与旧链接（legacyUrl），不丢数据；
 * - 脏条目跳过，不抛错。
 */
export function normalizeSocialLink(raw: unknown): SocialLink | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.platform === "string") {
    return normalizeNewSocialLink(raw);
  }

  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  const urlRaw = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!label && !urlRaw) return null;

  const parsedUrl = parseHttpUrl(urlRaw);
  const platform: SocialPlatformKey =
    resolveLegacyPlatformFromLabel(label) ??
    resolveLegacyPlatformFromUrl(parsedUrl) ??
    "other";
  const extracted = parsedUrl
    ? extractLegacyUsername(platform, parsedUrl)
    : null;

  if (platform === "other") {
    const username = label || extracted || urlRaw;
    const usernameValue = cleanUsername(username);
    if (!usernameValue) return null;
    return {
      platform: "other",
      username: usernameValue,
      qrKey: null,
      ...(parsedUrl ? { legacyUrl: urlRaw } : {}),
    };
  }

  const username = cleanUsername(extracted ?? (label || urlRaw));
  if (!username) return null;
  return { platform, username, qrKey: null };
}

/** 将任意持久化值规范化为新 socialLinks 数组（兼容旧 `{label,url}` 与脏数据）。 */
export function normalizeSocialLinks(value: unknown): SocialLink[] {
  if (!Array.isArray(value)) return [];
  const links: SocialLink[] = [];
  for (const item of value) {
    const link = normalizeSocialLink(item);
    if (link) links.push(link);
  }
  return links;
}
