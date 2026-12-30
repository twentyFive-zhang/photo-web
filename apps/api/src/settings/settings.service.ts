import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  PublicSiteSetting,
  SiteSetting,
  SocialQrUploadResult,
  UpdateSiteSettingInput,
} from "@photo/shared";
import {
  buildSocialProfileUrl,
  normalizeSocialLinks,
  SOCIAL_QR_KEY_REGEX,
  socialPlatformLabel,
} from "@photo/shared";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { StorageService } from "../storage/storage.service.js";

const SOCIAL_QR_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const SOCIAL_QR_PREFIX = "settings/social-qr-";
/** 孤儿平台二维码保护期：避免并发标签页刚上传未保存的文件被 GC 误删。 */
const SOCIAL_QR_ORPHAN_GRACE_MS = 60 * 60 * 1000;

function socialQrKeysOf(links: SiteSetting["socialLinks"]): Set<string> {
  return new Set(
    links
      .map((link) => link.qrKey)
      .filter((key): key is string => key !== null),
  );
}

function toSiteSetting(setting: {
  siteName: string;
  siteDescription: string;
  about: string;
  contactEmail: string | null;
  wechatQrKey: string | null;
  socialLinks: unknown;
  netdiskDailyScan: boolean;
  createdAt: Date;
  updatedAt: Date;
}): SiteSetting {
  return {
    siteName: setting.siteName,
    siteDescription: setting.siteDescription,
    about: setting.about,
    contactEmail: setting.contactEmail,
    wechatQrKey: setting.wechatQrKey,
    // 兼容存量旧 `{label,url}` 与脏数据：读取时统一规范化为新结构
    socialLinks: normalizeSocialLinks(setting.socialLinks),
    netdiskDailyScan: setting.netdiskDailyScan,
    createdAt: setting.createdAt.toISOString(),
    updatedAt: setting.updatedAt.toISOString(),
  };
}

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** 单例站点设置；不存在时创建默认值。 */
  async get(): Promise<SiteSetting> {
    const setting = await this.prisma.siteSetting.upsert({
      where: { id: "singleton" },
      update: {},
      create: { id: "singleton" },
    });
    return toSiteSetting(setting);
  }

  async update(input: UpdateSiteSettingInput): Promise<SiteSetting> {
    // 先确保单例存在，同时拿到旧 socialLinks 以便清理被替换/删除的二维码
    const current = await this.get();
    const nextSocialLinks =
      input.socialLinks !== undefined
        ? normalizeSocialLinks(input.socialLinks)
        : undefined;

    const setting = await this.prisma.siteSetting
      .update({
        where: { id: "singleton" },
        data: {
          ...(input.siteName !== undefined ? { siteName: input.siteName } : {}),
          ...(input.siteDescription !== undefined
            ? { siteDescription: input.siteDescription }
            : {}),
          ...(input.about !== undefined ? { about: input.about } : {}),
          // 空字符串归一化为 null（“未填写”）
          ...(input.contactEmail !== undefined
            ? {
                contactEmail: input.contactEmail ? input.contactEmail : null,
              }
            : {}),
          ...(input.wechatQrKey !== undefined
            ? { wechatQrKey: input.wechatQrKey }
            : {}),
          ...(nextSocialLinks !== undefined
            ? { socialLinks: nextSocialLinks }
            : {}),
          ...(input.netdiskDailyScan !== undefined
            ? { netdiskDailyScan: input.netdiskDailyScan }
            : {}),
        },
      })
      .catch(() => {
        throw new NotFoundException("站点设置不存在");
      });

    if (nextSocialLinks !== undefined) {
      const nextKeys = socialQrKeysOf(nextSocialLinks);
      const staleKeys = current.socialLinks
        .map((link) => link.qrKey)
        .filter((key): key is string => key !== null && !nextKeys.has(key));
      if (staleKeys.length > 0) {
        // best effort：已替换/删除行的旧二维码清理失败不影响保存
        await this.storage.deleteMany(staleKeys).catch(() => undefined);
      }
    }
    const persistedLinks = nextSocialLinks ?? current.socialLinks;
    await this.cleanupOrphanSocialQr(socialQrKeysOf(persistedLinks));
    return toSiteSetting(setting);
  }

  /** 上传微信二维码：存入 storage 并更新 wechatQrKey，旧文件删除。 */
  async updateQr(file: Express.Multer.File): Promise<SiteSetting> {
    const current = await this.get();
    const ext = file.mimetype === "image/png" ? "png" : "jpg";
    const key = `settings/wechat-qr-${randomBytes(6).toString("hex")}.${ext}`;

    await this.storage.put(key, file.buffer);
    const updated = await this.update({ wechatQrKey: key });

    if (current.wechatQrKey) {
      await this.storage.deleteMany([current.wechatQrKey]);
    }
    return updated;
  }

  /**
   * 上传社交平台二维码（JIANGLIUER-558）：只写 storage 并返回 key，
   * 由前端写入对应行表单，保存 socialLinks 时随设置一起持久化。
   */
  async uploadSocialQr(
    file: Express.Multer.File,
  ): Promise<SocialQrUploadResult> {
    const ext = SOCIAL_QR_MIME_EXT[file.mimetype];
    if (!ext) {
      throw new BadRequestException("缺少文件字段 file 或类型不支持");
    }
    const current = await this.get();
    const key = `${SOCIAL_QR_PREFIX}${randomBytes(6).toString("hex")}.${ext}`;
    await this.storage.put(key, file.buffer);
    await this.cleanupOrphanSocialQr(socialQrKeysOf(current.socialLinks));
    return { qrKey: key };
  }

  /**
   * 清理未保存引用的平台二维码上传对象（孤儿清理）：前端替换/移除/离开页面时主动调用；
   * 已被当前已保存设置引用的 key 不删除（由保存流程管理），格式非法直接拒绝。
   */
  async deleteSocialQr(qrKey: string): Promise<void> {
    if (!SOCIAL_QR_KEY_REGEX.test(qrKey)) {
      throw new BadRequestException("二维码 key 格式不正确");
    }
    const current = await this.get();
    if (socialQrKeysOf(current.socialLinks).has(qrKey)) {
      return;
    }
    await this.storage.deleteMany([qrKey]).catch(() => undefined);
  }

  /**
   * 兜底扫描 settings/social-qr-* 孤儿对象：不在已保存 socialLinks 引用中且超过保护期
   * （1 小时）的删除，best effort；用于清理页面异常关闭/上传后未保存等残留。
   */
  private async cleanupOrphanSocialQr(
    persistedKeys: Set<string>,
  ): Promise<string[]> {
    let files: Array<{ key: string; lastModified: Date }>;
    try {
      files = await this.storage.list(SOCIAL_QR_PREFIX);
    } catch {
      return [];
    }
    const cutoff = Date.now() - SOCIAL_QR_ORPHAN_GRACE_MS;
    const orphans = files
      .filter(
        (file) =>
          !persistedKeys.has(file.key) && file.lastModified.getTime() <= cutoff,
      )
      .map((file) => file.key);
    if (orphans.length > 0) {
      await this.storage.deleteMany(orphans).catch(() => undefined);
    }
    return orphans;
  }

  /** 公开站点设置：微信二维码/平台二维码转为完整 URL，平台链接按模板生成。 */
  async getPublic(): Promise<PublicSiteSetting> {
    const setting = await this.get();
    return {
      siteName: setting.siteName,
      siteDescription: setting.siteDescription,
      about: setting.about,
      contactEmail: setting.contactEmail,
      wechatQrUrl: setting.wechatQrKey
        ? this.storage.publicUrl(setting.wechatQrKey)
        : null,
      socialLinks: setting.socialLinks.map((link) => {
        const generatedUrl = buildSocialProfileUrl(
          link.platform,
          link.username,
        );
        const legacyUrl =
          link.platform === "other" && link.legacyUrl ? link.legacyUrl : null;
        return {
          platform: link.platform,
          label: socialPlatformLabel(link.platform),
          username: link.username,
          url: generatedUrl ?? legacyUrl,
          qrUrl: link.qrKey ? this.storage.publicUrl(link.qrKey) : null,
        };
      }),
    };
  }
}
