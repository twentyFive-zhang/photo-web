import { createHash } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import type {
  AuthUser,
  Photo,
  PublicRendition,
  SetPhotoTagsInput,
  UpdatePhotoInput,
} from "@photo/shared";
import { mergeStoredParallax, normalizeTagNames } from "@photo/shared";
import { Prisma } from "@prisma/client";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { BaiduDownloadService } from "../baidu/baidu-download.service.js";
import { generatePublicId } from "../common/id.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { NetdiskSyncService } from "../netdisk/netdisk-sync.service.js";
import { depthKey } from "../parallax/parallax.constants.js";
import { toPhotoDepth, toPhotoParallax } from "../parallax/parallax.mapper.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ParallaxService } from "../parallax/parallax.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { StorageService } from "../storage/storage.service.js";
import type { GeneratedRendition } from "./photo-processing.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PhotoProcessingService } from "./photo-processing.service.js";

const photoInclude = {
  tenant: { select: { name: true, nickname: true } },
  renditions: true,
  depth: true,
  tags: { include: { tag: true } },
  memberships: {
    orderBy: { createdAt: "asc" as const },
    include: {
      album: { select: { id: true, publicId: true, title: true } },
    },
  },
} satisfies Prisma.PhotoInclude;

type PhotoWithRelations = Prisma.PhotoGetPayload<{
  include: typeof photoInclude;
}>;

const isUniqueViolation = (
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === "P2002";

function toPhoto(photo: PhotoWithRelations): Photo {
  return {
    id: photo.id,
    publicId: photo.publicId,
    albums: photo.memberships.map(({ album }) => album),
    title: photo.title,
    caption: photo.caption,
    originalKey: photo.originalKey,
    sha256: photo.sha256,
    tenantId: photo.tenantId,
    ownerUsername: photo.tenant.name,
    ownerNickname: photo.tenant.nickname,
    width: photo.width,
    height: photo.height,
    exif: (photo.exif as Photo["exif"]) ?? null,
    renditions: photo.renditions,
    depth: photo.depth ? toPhotoDepth(photo.depth) : null,
    parallax: toPhotoParallax(photo),
    tags: photo.tags.map(({ tag }) => ({ id: tag.id, name: tag.name })),
    createdAt: photo.createdAt.toISOString(),
    updatedAt: photo.updatedAt.toISOString(),
  };
}

/** updatePhotoInput.parallax 语义 → Photo.parallax JSONB 写入数据。 */
async function toParallaxData(
  prisma: PrismaService,
  photoId: string,
  parallax: UpdatePhotoInput["parallax"],
): Promise<{
  parallax?: Prisma.NullableJsonNullValueInput | Prisma.InputJsonValue;
}> {
  if (parallax === undefined) {
    return {};
  }
  if (parallax === null) {
    return { parallax: Prisma.DbNull };
  }
  const current = await prisma.photo.findUnique({
    where: { id: photoId },
    select: { parallax: true },
  });
  if (!current) {
    throw new NotFoundException("照片不存在");
  }
  const merged = mergeStoredParallax(current.parallax, parallax);
  return {
    parallax:
      merged === null
        ? Prisma.DbNull
        : (merged as unknown as Prisma.InputJsonObject),
  };
}

/** 租户作用域：超管不受租户限制，普通用户只看自己租户。 */
function tenantScope(user: AuthUser): { tenantId?: string } {
  return user.role === "super_admin" ? {} : { tenantId: user.tenantId };
}

/** 取可访问照片（超管任意租户；普通用户仅本租户，跨租户按不存在处理不泄漏存在性）。 */
async function requirePhoto(
  prisma: PrismaService,
  user: AuthUser,
  photoId: string,
  select: { id: true } | { id: true; tenantId: true } = { id: true },
): Promise<{ id: string; tenantId?: string }> {
  const photo = await prisma.photo.findFirst({
    where: { id: photoId, ...tenantScope(user) },
    select,
  });
  if (!photo) {
    throw new NotFoundException("照片不存在");
  }
  return photo;
}

function toRenditionRecord(rendition: GeneratedRendition, key: string) {
  return {
    variant: rendition.variant,
    format: "WEBP" as const,
    key,
    width: rendition.width,
    height: rendition.height,
    bytes: rendition.bytes,
  };
}

@Injectable()
export class PhotoService {
  private readonly logger = new Logger(PhotoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly processing: PhotoProcessingService,
    private readonly netdisk: NetdiskSyncService,
    private readonly baiduDownload: BaiduDownloadService,
    private readonly parallax: ParallaxService,
  ) {}

  /**
   * 照片库全量列表（挑图弹窗用）：新照片在前。
   * 只带 THUMB rendition 控制响应体积——挑图只需缩略图，完整两档走 get()。
   * 普通用户只看本租户；超管看全部租户，可用 tenantId 筛选（ADR 0008）。
   */
  async list(user: AuthUser, tenantId?: string): Promise<Photo[]> {
    const photos = await this.prisma.photo.findMany({
      where: {
        // 租户约束放最后：普通用户传 tenantId 也覆盖不了自己的租户（防越权探测）
        ...(tenantId ? { tenantId } : {}),
        ...tenantScope(user),
      },
      orderBy: { createdAt: "desc" },
      include: {
        ...photoInclude,
        renditions: { where: { variant: "THUMB" as const } },
      },
    });
    return photos.map(toPhoto);
  }

  /**
   * 本地上传：变体 + 暂存原件落存储，元数据/EXIF 落库；入队网盘上行推送。
   * 照片只进照片库，不进任何专辑（ADR 0006 收编两段式；专辑组成在挑图页）。
   * 归属上传者所在租户（ADR 0008：照片租户创建后不可变）。
   */
  async upload(user: AuthUser, file: Express.Multer.File): Promise<Photo> {
    this.processing.assertUploadable(file.mimetype, file.size);
    const photo = await this.createPhotoFromBuffer(file.buffer, {
      stageOriginal: true,
      tenantId: user.tenantId,
    });
    await this.netdisk.enqueuePush(photo.id);
    return photo;
  }

  /**
   * 照片创建核心（本地上传与网盘导入共用）：
   * sha256 去重（重复抛 ConflictException）→ 两档 WebP + EXIF → 落存储 → 事务落库。
   *
   * ADR 0005 存储模型：母版唯一权威在网盘源文件库。
   * - stageOriginal=true（本地上传）：原件临时落本地（staging），推送成功后
   *   由 push 流程删除；推送成功前任何时刻照片都有母本。
   * - stageOriginal=false（网盘导入）：原件本就在网盘，不落本地、不入
   *   staging、不触发推送（originalKey 仅保留扩展名推导用途）。
   */
  async createPhotoFromBuffer(
    buffer: Buffer,
    options: { stageOriginal?: boolean; tenantId: string },
  ): Promise<Photo> {
    await this.processing.assertBufferSupported(buffer);

    const sha256 = createHash("sha256").update(buffer).digest("hex");
    // 复合唯一 (tenantId, sha256)：同租户内去重，不同租户可各存同图（不泄漏存在性）
    const duplicate = await this.prisma.photo.findUnique({
      where: {
        tenantId_sha256: { tenantId: options.tenantId, sha256 },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException("相同内容的照片已存在");
    }

    const original = await this.processing.readOriginal(buffer);
    const renditions = await this.processing.generateRenditions(buffer);
    const exif = await this.processing.extractExif(buffer);

    for (let attempt = 0; attempt < 3; attempt++) {
      const publicId = generatePublicId();
      const originalKey = `photos/${publicId}/original.${original.ext}`;
      const renditionFiles = renditions.map((rendition) => ({
        key: `photos/${publicId}/${rendition.variant.toLowerCase()}.webp`,
        rendition,
      }));

      try {
        if (options.stageOriginal) {
          await this.storage.put(originalKey, buffer);
        }
        await Promise.all(
          renditionFiles.map(({ key, rendition }) =>
            this.storage.put(key, rendition.buffer),
          ),
        );

        const created = await this.prisma.$transaction(async (tx) => {
          return tx.photo.create({
            data: {
              publicId,
              originalKey,
              sha256,
              tenantId: options.tenantId,
              width: original.width,
              height: original.height,
              // PhotoExif 无索引签名，Prisma Json 输入需要显式收窄
              exif: exif
                ? (exif as unknown as Prisma.InputJsonObject)
                : undefined,
              renditions: {
                createMany: {
                  data: renditionFiles.map(({ key, rendition }) =>
                    toRenditionRecord(rendition, key),
                  ),
                },
              },
            },
          });
        });
        // 事务提交后入队深度预计算（本地上传与网盘导入共用）
        await this.enqueueDepth(created.id);
        // 事务返回类型不带 include，重新查询补齐关联
        return this.getById(created.id);
      } catch (error) {
        // 清理已写入的文件后重试（publicId 撞唯一约束；导入未落原件时该键本就不存在）
        await this.storage.deleteMany([
          originalKey,
          ...renditionFiles.map(({ key }) => key),
        ]);
        if (!isUniqueViolation(error) || attempt === 2) {
          throw error;
        }
      }
    }
    throw new Error("unreachable");
  }

  /**
   * 从网盘重建展示变体（ADR 0005 容灾，单张起步）：
   * 母版权威在网盘——dlink 下载原件，sha256 校验一致后重新生成
   * thumb/display 覆盖本地变体。本地变体丢失/损坏时用。
   */
  async rebuildRenditions(user: AuthUser, id: string): Promise<Photo> {
    await requirePhoto(this.prisma, user, id);
    const photo = await this.prisma.photo.findUnique({
      where: { id },
      select: { id: true, publicId: true, sha256: true, netdiskFsId: true },
    });
    if (!photo) {
      throw new NotFoundException("照片不存在");
    }
    if (!photo.netdiskFsId) {
      throw new BadRequestException("该照片尚未推送到网盘，没有可用的网盘母本");
    }

    const { buffer } = await this.baiduDownload.downloadByFsId(
      Number(photo.netdiskFsId),
    );
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    if (sha256 !== photo.sha256) {
      throw new ConflictException(
        "网盘文件内容与站内记录不一致（sha256 校验失败），请人工核对后再试",
      );
    }

    const renditions = await this.processing.generateRenditions(buffer);
    const renditionFiles = renditions.map((rendition) => ({
      key: `photos/${photo.publicId}/${rendition.variant.toLowerCase()}.webp`,
      rendition,
    }));
    for (const { key, rendition } of renditionFiles) {
      await this.storage.put(key, rendition.buffer);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.photoRendition.deleteMany({ where: { photoId: id } });
      await tx.photoRendition.createMany({
        data: renditionFiles.map(({ key, rendition }) => ({
          photoId: id,
          ...toRenditionRecord(rendition, key),
        })),
      });
    });
    // 变体重建后强制重算深度图（旧深度图对应旧 display）
    await this.enqueueDepth(id, { force: true });
    return this.getById(id);
  }

  /** 深度预计算入队（best-effort：失败只记日志不阻断照片主流程，重启 stale 恢复兜底）。 */
  private async enqueueDepth(
    photoId: string,
    opts?: { force?: boolean },
  ): Promise<void> {
    try {
      await this.parallax.enqueue(photoId, opts);
    } catch (error) {
      this.logger.warn(
        `深度预计算入队失败（photoId=${photoId}）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** 内部按 id 取照片（已完成权限校验或新建流程内部使用）。 */
  private async getById(id: string): Promise<Photo> {
    const photo = await this.prisma.photo.findUnique({
      where: { id },
      include: photoInclude,
    });
    if (!photo) {
      throw new NotFoundException("照片不存在");
    }
    return toPhoto(photo);
  }

  async get(user: AuthUser, id: string): Promise<Photo> {
    const photo = await this.prisma.photo.findFirst({
      where: { id, ...tenantScope(user) },
      include: photoInclude,
    });
    if (!photo) {
      throw new NotFoundException("照片不存在");
    }
    return toPhoto(photo);
  }

  async update(
    user: AuthUser,
    id: string,
    input: UpdatePhotoInput,
  ): Promise<Photo> {
    await requirePhoto(this.prisma, user, id);
    const parallaxData = await toParallaxData(this.prisma, id, input.parallax);
    const photo = await this.prisma.photo
      .update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.caption !== undefined ? { caption: input.caption } : {}),
          ...parallaxData,
        },
        include: photoInclude,
      })
      .catch(() => {
        throw new NotFoundException("照片不存在");
      });
    return toPhoto(photo);
  }

  /**
   * 删除照片 = 移除索引（ADR 0006 删除不变量）：站内记录与本地变体清理，
   * 网盘文件原地保留——脱离索引后由下行扫描回收到待导入清单，重新导入即恢复。
   */
  async remove(user: AuthUser, id: string): Promise<void> {
    await requirePhoto(this.prisma, user, id);
    const photo = await this.prisma.photo.findFirst({
      where: { id, ...tenantScope(user) },
      select: {
        publicId: true,
        originalKey: true,
        renditions: { select: { key: true } },
      },
    });
    if (!photo) {
      throw new NotFoundException("照片不存在");
    }
    // 竞态第一道闸：清掉排队中的上行推送任务（照片已删，推上去是孤儿文件；
    // 上传进行中被删的场景由 pushPhoto 的 P2025 兜底，文件回到待导入状态）
    await this.netdisk.removeQueuedPushJobs([id]);
    await this.parallax.removeQueuedJobs([id]);
    await this.prisma.photo.delete({ where: { id } });
    // 深度图路径固定（photos/{publicId}/depth.png），并入吞错的批量清理
    await this.storage.deleteMany([
      photo.originalKey,
      ...photo.renditions.map((rendition) => rendition.key),
      depthKey(photo.publicId),
    ]);
  }

  async batchDelete(user: AuthUser, photoIds: string[]): Promise<number> {
    const photos = await this.prisma.photo.findMany({
      where: { id: { in: photoIds }, ...tenantScope(user) },
      select: {
        id: true,
        publicId: true,
        originalKey: true,
        renditions: { select: { key: true } },
      },
    });
    // 竞态第一道闸：清掉排队中的上行推送任务（见 remove 注释）
    await this.netdisk.removeQueuedPushJobs(photos.map((photo) => photo.id));
    await this.parallax.removeQueuedJobs(photos.map((photo) => photo.id));
    const result = await this.prisma.photo.deleteMany({
      where: { id: { in: photos.map((photo) => photo.id) } },
    });
    await this.storage.deleteMany(
      photos.flatMap((photo) => [
        photo.originalKey,
        ...photo.renditions.map((rendition) => rendition.key),
        depthKey(photo.publicId),
      ]),
    );
    return result.count;
  }

  /** 全量替换照片标签；name 写入前规范化（trim/空白合并/小写去重）；标签按租户隔离。 */
  async setTags(
    user: AuthUser,
    photoId: string,
    input: SetPhotoTagsInput,
  ): Promise<Photo> {
    const photo = await requirePhoto(this.prisma, user, photoId, {
      id: true,
      tenantId: true,
    });
    if (!photo.tenantId) {
      throw new NotFoundException("照片不存在");
    }
    const tenantId = photo.tenantId;

    const names = normalizeTagNames(input.names);

    await this.prisma.$transaction(async (tx) => {
      const tags = await Promise.all(
        names.map((name) =>
          tx.tag.upsert({
            where: { tenantId_name: { tenantId, name } },
            update: {},
            create: { name, tenantId },
          }),
        ),
      );

      await tx.photoTag.deleteMany({
        where: { photoId, tagId: { notIn: tags.map((tag) => tag.id) } },
      });

      await Promise.all(
        tags.map((tag) =>
          tx.photoTag.upsert({
            where: { photoId_tagId: { photoId, tagId: tag.id } },
            update: {},
            create: { photoId, tagId: tag.id },
          }),
        ),
      );
    });

    return this.getById(photoId);
  }
}

/** 导出给公开视图使用：rendition key → 完整 URL。 */
export function toPublicRendition(
  rendition: {
    variant: string;
    format: string;
    width: number;
    height: number;
    bytes: number;
    key: string;
  },
  publicUrl: (key: string) => string,
): PublicRendition {
  return {
    variant: rendition.variant as PublicRendition["variant"],
    format: rendition.format as PublicRendition["format"],
    width: rendition.width,
    height: rendition.height,
    bytes: rendition.bytes,
    url: publicUrl(rendition.key),
  };
}
