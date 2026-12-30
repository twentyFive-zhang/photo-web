import { z } from "zod";
import {
  imageFormatSchema,
  photoParallaxSchema,
  photoVariantSchema,
} from "./photo.js";
import { socialPlatformSchema } from "./settings.js";
import { tagSchema } from "./tag.js";

/** 公开端展示用 rendition（带完整 URL；API 按 CDN_BASE_URL 计算）。 */
export const publicRenditionSchema = z.object({
  variant: photoVariantSchema,
  format: imageFormatSchema,
  width: z.number().int(),
  height: z.number().int(),
  bytes: z.number().int(),
  url: z.url(),
});
export type PublicRendition = z.infer<typeof publicRenditionSchema>;

/**
 * 公开照片视图：不含内部 id / albumId / originalKey / sha256，
 * EXIF 已在写入时去除 GPS。
 */
export const publicPhotoSchema = z.object({
  publicId: z.string(),
  title: z.string().nullable(),
  caption: z.string().nullable(),
  width: z.number().int(),
  height: z.number().int(),
  exif: z.record(z.string(), z.unknown()).nullable(),
  sortOrder: z.number().int(),
  renditions: z.array(publicRenditionSchema),
  /** 预计算深度图 URL（灰度 PNG，near=亮）；未就绪 / 无深度图为 null。 */
  depthUrl: z.string().nullable(),
  /** 视差可调参数（恒为对象，值可为 null = 组件默认）。 */
  parallax: photoParallaxSchema,
  tags: z.array(tagSchema),
});
export type PublicPhoto = z.infer<typeof publicPhotoSchema>;

/** 公开专辑摘要（列表 / 首页最新专辑）。coverUrl 为封面 THUMB 图。 */
export const publicAlbumSummarySchema = z.object({
  publicId: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  photoCount: z.number().int(),
  publishedAt: z.string().nullable(),
  coverUrl: z.string().nullable(),
  /** 作者展示名：租户昵称优先、回落用户名；主租户（admin）不显示作者标识 → null（ADR 0008）。 */
  author: z.string().nullable(),
});
export type PublicAlbumSummary = z.infer<typeof publicAlbumSummarySchema>;

/** 公开社交平台条目（JIANGLIUER-558）：平台 key/label + 用户名 + 生成的主页链接 + 二维码。 */
export const publicSocialLinkSchema = z.object({
  platform: socialPlatformSchema,
  label: z.string(),
  username: z.string(),
  /** 由平台模板 + 用户名生成；无模板（如微信）或无法生成时为 null。 */
  url: z.string().nullable(),
  /** 平台二维码完整 URL；未上传为 null。 */
  qrUrl: z.string().nullable(),
});
export type PublicSocialLink = z.infer<typeof publicSocialLinkSchema>;

/** 公开专辑详情（专辑页）。 */
export const publicAlbumSchema = z.object({
  publicId: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  publishedAt: z.string().nullable(),
  /** 作者展示名：租户昵称优先、回落用户名；主租户不显示作者标识 → null（ADR 0008）。 */
  author: z.string().nullable(),
  /** 作者（专辑所属租户）的社交平台（JIANGLIUER-562）；未配置为空数组，前台不占位。 */
  authorSocialLinks: z.array(publicSocialLinkSchema),
  photos: z.array(publicPhotoSchema),
});
export type PublicAlbum = z.infer<typeof publicAlbumSchema>;

/** 公开精选照片：附所属专辑用于跳转；照片未入任何专辑时 album 为 null。 */
export const publicFeaturedPhotoSchema = publicPhotoSchema.extend({
  album: z.object({ publicId: z.string(), title: z.string() }).nullable(),
});
export type PublicFeaturedPhoto = z.infer<typeof publicFeaturedPhotoSchema>;

/** 公开站点设置（关于/联系/页头页脚用）；微信二维码已转为完整 URL。 */
export const publicSiteSettingSchema = z.object({
  siteName: z.string(),
  siteDescription: z.string(),
  about: z.string(),
  contactEmail: z.string().nullable(),
  wechatQrUrl: z.string().nullable(),
  socialLinks: z.array(publicSocialLinkSchema),
});
export type PublicSiteSetting = z.infer<typeof publicSiteSettingSchema>;
