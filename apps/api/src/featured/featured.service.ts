import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  AuthUser,
  FeaturedItem,
  PublicFeaturedPhoto,
  SetFeaturedInput,
} from "@photo/shared";
import { Prisma } from "@prisma/client";
import { toPhotoParallax } from "../parallax/parallax.mapper.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { StorageService } from "../storage/storage.service.js";

@Injectable()
export class FeaturedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** 精选列表，按人工排序。thumbKey 供后台缩略图。 */
  async list(): Promise<FeaturedItem[]> {
    const items = await this.prisma.featuredPhoto.findMany({
      orderBy: { sortOrder: "asc" },
      include: {
        photo: {
          select: {
            id: true,
            publicId: true,
            title: true,
            renditions: { where: { variant: "THUMB" as const } },
          },
        },
      },
    });
    return items.map((item) => ({
      photoId: item.photoId,
      sortOrder: item.sortOrder,
      createdAt: item.createdAt.toISOString(),
      photo: {
        id: item.photo.id,
        publicId: item.photo.publicId,
        title: item.photo.title,
      },
      thumbKey: item.photo.renditions[0]?.key ?? null,
    }));
  }

  /** 全量替换精选列表；空数组 = 清空。 */
  async set(input: SetFeaturedInput): Promise<FeaturedItem[]> {
    const uniqueIds = [...new Set(input.photoIds)];
    if (uniqueIds.length !== input.photoIds.length) {
      throw new NotFoundException("photoIds 存在重复");
    }

    if (uniqueIds.length > 0) {
      const photos = await this.prisma.photo.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true },
      });
      if (photos.length !== uniqueIds.length) {
        throw new NotFoundException("存在不存在的照片");
      }
      // ADR 0008（2026-12-31 修订，JIANGLIUER-578）：精选可包含全部租户的照片；
      // 全量替换/重排/移出仍仅超管（见 FeaturedController）
    }

    await this.prisma.$transaction([
      this.prisma.featuredPhoto.deleteMany(),
      ...uniqueIds.map((photoId, index) =>
        this.prisma.featuredPhoto.create({
          data: { photoId, sortOrder: index },
        }),
      ),
    ]);

    return this.list();
  }

  /**
   * 单张加入精选（追加到末尾，幂等）。仅需登录：普通租户只能加自己租户的
   * 照片，超管可加任意租户；照片已在精选直接返回当前列表。
   * 2026-12-31 修订，JIANGLIUER-578。
   */
  async add(
    photoId: string,
    actor: Pick<AuthUser, "tenantId" | "role">,
  ): Promise<FeaturedItem[]> {
    const photo = await this.prisma.photo.findUnique({
      where: { id: photoId },
      select: { id: true, tenantId: true },
    });
    if (!photo) {
      throw new NotFoundException("照片不存在");
    }
    if (actor.role !== "super_admin" && photo.tenantId !== actor.tenantId) {
      throw new ForbiddenException("只能把自己租户的照片加入精选");
    }

    const existing = await this.prisma.featuredPhoto.findMany({
      orderBy: { sortOrder: "asc" },
      select: { photoId: true, sortOrder: true },
    });
    if (existing.some((item) => item.photoId === photoId)) {
      return this.list();
    }
    const maxSortOrder = existing.reduce(
      (max, item) => Math.max(max, item.sortOrder),
      -1,
    );
    try {
      await this.prisma.featuredPhoto.create({
        data: { photoId, sortOrder: maxSortOrder + 1 },
      });
    } catch (error) {
      // 并发下 photoId 唯一约束冲突：按已存在处理（幂等）
      if (
        !(
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
      ) {
        throw error;
      }
    }
    return this.list();
  }

  async remove(photoId: string): Promise<void> {
    await this.prisma.featuredPhoto.delete({ where: { photoId } }).catch(() => {
      throw new NotFoundException("该照片不在精选列表中");
    });
  }

  /**
   * 公开精选：含 rendition URL 与所属专辑（用于跳转）。ADR 0006 后照片
   * 可不属于任何专辑——无成员关系时 album 为 null（前台不渲染跳转链接）；
   * 多归属时取成员最早的专辑作跳转目标。
   */
  async listPublic(): Promise<PublicFeaturedPhoto[]> {
    const items = await this.prisma.featuredPhoto.findMany({
      orderBy: { sortOrder: "asc" },
      include: {
        photo: {
          include: {
            renditions: true,
            depth: { select: { status: true, key: true } },
            tags: { include: { tag: true } },
            memberships: {
              orderBy: { createdAt: "asc" as const },
              take: 1,
              include: {
                album: { select: { publicId: true, title: true } },
              },
            },
          },
        },
      },
    });

    return items.map((item) => ({
      publicId: item.photo.publicId,
      title: item.photo.title,
      caption: item.photo.caption,
      width: item.photo.width,
      height: item.photo.height,
      exif: (item.photo.exif as PublicFeaturedPhoto["exif"]) ?? null,
      sortOrder: item.sortOrder,
      renditions: item.photo.renditions.map((rendition) => ({
        variant: rendition.variant,
        format: rendition.format,
        width: rendition.width,
        height: rendition.height,
        bytes: rendition.bytes,
        url: this.storage.publicUrl(rendition.key),
      })),
      depthUrl:
        item.photo.depth?.status === "READY" && item.photo.depth.key
          ? this.storage.publicUrl(item.photo.depth.key)
          : null,
      parallax: toPhotoParallax(item.photo),
      tags: item.photo.tags.map(({ tag }) => ({ id: tag.id, name: tag.name })),
      album: item.photo.memberships[0]?.album ?? null,
    }));
  }
}
