import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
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
/** 孤儿平台二维码后台扫描间隔：兜底清理页面异常关闭/长期未保存的上传与历史遗留对象。 */
export const SOCIAL_QR_ORPHAN_SWEEP_INTERVAL_MS = 60_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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
export class SettingsService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SettingsService.name);
  private orphanSweepTimer: ReturnType<typeof setInterval> | undefined;
  private orphanSweepRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** 启动孤儿扫描定时器并立即扫一次，覆盖历史遗留孤儿对象。 */
  async onApplicationBootstrap(): Promise<void> {
    this.startOrphanSweep();
    await this.sweepOrphanSocialQr();
  }

  onModuleDestroy(): void {
    if (this.orphanSweepTimer !== undefined) {
      clearInterval(this.orphanSweepTimer);
      this.orphanSweepTimer = undefined;
    }
  }

  private startOrphanSweep(): void {
    if (this.orphanSweepTimer !== undefined) {
      return;
    }
    const timer = setInterval(() => {
      void this.sweepOrphanSocialQr();
    }, SOCIAL_QR_ORPHAN_SWEEP_INTERVAL_MS);
    timer.unref?.();
    this.orphanSweepTimer = timer;
  }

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
        // 清理前按已落库配置再校验一次（并发保存安全）；best effort，清理失败不影响保存
        const persistedKeys = await this.readPersistedSocialQrKeys();
        const deletable =
          persistedKeys === null
            ? []
            : staleKeys.filter((key) => !persistedKeys.has(key));
        if (deletable.length > 0) {
          await this.storage.deleteMany(deletable).catch(() => undefined);
        }
      }
    }
    await this.cleanupOrphanSocialQr();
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
    const key = `${SOCIAL_QR_PREFIX}${randomBytes(6).toString("hex")}.${ext}`;
    await this.storage.put(key, file.buffer);
    await this.cleanupOrphanSocialQr();
    return { qrKey: key };
  }

  /**
   * 清理未保存引用的平台二维码上传对象（孤儿清理）：前端替换/移除/离开页面时主动调用；
   * 删除前按已落库的 SiteSetting.socialLinks 校验，仍被引用的 key 跳过，格式非法直接拒绝。
   */
  async deleteSocialQr(qrKey: string): Promise<void> {
    if (!SOCIAL_QR_KEY_REGEX.test(qrKey)) {
      throw new BadRequestException("二维码 key 格式不正确");
    }
    const persistedKeys = await this.readPersistedSocialQrKeys();
    if (persistedKeys === null || persistedKeys.has(qrKey)) {
      return;
    }
    await this.storage.deleteMany([qrKey]).catch(() => undefined);
  }

  /**
   * 定期孤儿清理（定时器 tick + 启动时）：重新读取已保存的 SiteSetting.socialLinks，
   * 清理超过保护期（1 小时）且未被引用的 settings/social-qr-* 对象。
   * 串行防重入，失败只记警告，不影响主流程。
   */
  async sweepOrphanSocialQr(): Promise<string[]> {
    if (this.orphanSweepRunning) {
      return [];
    }
    this.orphanSweepRunning = true;
    try {
      const orphans = await this.cleanupOrphanSocialQr();
      if (orphans.length > 0) {
        this.logger.log(`平台二维码孤儿清理：${orphans.length} 个`);
      }
      return orphans;
    } catch (error: unknown) {
      this.logger.warn(`平台二维码孤儿扫描失败：${errorMessage(error)}`);
      return [];
    } finally {
      this.orphanSweepRunning = false;
    }
  }

  /** 读取已落库 socialLinks 中引用的二维码 key 集合；读取失败返回 null（跳过清理）。 */
  private async readPersistedSocialQrKeys(): Promise<Set<string> | null> {
    try {
      const current = await this.get();
      return socialQrKeysOf(current.socialLinks);
    } catch {
      return null;
    }
  }

  /**
   * 兜底扫描 settings/social-qr-* 孤儿对象：清理前重新读取已保存的 SiteSetting.socialLinks，
   * 删除不在引用中且超过保护期（1 小时）的对象，best effort。
   */
  private async cleanupOrphanSocialQr(): Promise<string[]> {
    const persistedKeys = await this.readPersistedSocialQrKeys();
    if (persistedKeys === null) {
      return [];
    }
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
