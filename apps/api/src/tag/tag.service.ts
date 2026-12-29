import { Injectable, NotFoundException } from "@nestjs/common";
import type { AuthUser, Tag } from "@photo/shared";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";

@Injectable()
export class TagService {
  constructor(private readonly prisma: PrismaService) {}

  /** 标签列表，按照片数降序；普通用户仅本租户标签，超管全部（ADR 0008）。 */
  async list(user: AuthUser): Promise<Tag[]> {
    const tags = await this.prisma.tag.findMany({
      where: user.role === "super_admin" ? {} : { tenantId: user.tenantId },
      orderBy: { photos: { _count: "desc" } },
      include: { _count: { select: { photos: true } } },
    });
    return tags.map((tag) => ({
      id: tag.id,
      name: tag.name,
      photoCount: tag._count.photos,
    }));
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const result = await this.prisma.tag.deleteMany({
      where: {
        id,
        ...(user.role === "super_admin" ? {} : { tenantId: user.tenantId }),
      },
    });
    if (result.count === 0) {
      throw new NotFoundException("标签不存在");
    }
  }
}
