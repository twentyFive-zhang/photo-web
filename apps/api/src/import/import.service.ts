import { InjectQueue } from "@nestjs/bullmq";
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  CreateBaiduImportInput,
  ImportItem,
  ImportJob,
} from "@photo/shared";
import type {
  ImportItem as DbImportItem,
  ImportJob as DbImportJob,
} from "@prisma/client";
import type { Queue } from "bullmq";
import { getMainTenantId } from "../auth/tenant.util.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { BaiduApiService } from "../baidu/baidu-api.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { BaiduCredentialService } from "../baidu/baidu-credential.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";

/** 单个导入任务最多 500 张，防失控展开与超长任务。 */
export const MAX_ITEMS_PER_JOB = 500;

/** 只导入图片：扩展名白名单兜底（category===3 为主判据）。 */
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp"]);

const BULL_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 5_000 },
  removeOnComplete: true,
};

export function isImportableImage(
  filename: string,
  category: number | null,
): boolean {
  if (category === 3) {
    return true;
  }
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTS.has(ext);
}

function toImportItem(item: DbImportItem): ImportItem {
  return {
    id: item.id,
    jobId: item.jobId,
    sourceFileId: item.sourceFileId,
    filename: item.filename,
    status: item.status,
    error: item.error,
    photoId: item.photoId,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toImportJob(
  job: DbImportJob & { items: DbImportItem[] },
): ImportJob {
  return {
    id: job.id,
    source: job.source,
    status: job.status,
    total: job.total,
    completed: job.completed,
    failed: job.failed,
    skipped: job.skipped,
    error: job.error,
    albumId: job.albumId,
    items: job.items.map(toImportItem),
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

@Injectable()
export class ImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly baiduApi: BaiduApiService,
    private readonly credentials: BaiduCredentialService,
    @InjectQueue("import") private readonly queue: Queue,
  ) {}

  /**
   * 创建导入任务（ADR 0006 收编两段式第一步；ADR 0007 一步挂专辑）：
   * 所选条目中文件夹在此同步递归展开（图片过滤、500 上限），用户确认的总数
   * 即精确值。展开用 list 分页，每个 fsid 只入队一次。导入只把文件登记为
   * 照片（fsid 索引 + 生成变体）；可选附带 albumId，导入成功的条目由
   * processor 自动纳入该专辑（含 sha256 去重命中的已有照片）。
   */
  async createBaiduImport(input: CreateBaiduImportInput): Promise<ImportJob> {
    if (!(await this.credentials.isConnected())) {
      throw new BadRequestException("尚未连接百度网盘");
    }
    if (input.albumId) {
      // ADR 0008：超管网盘导入的照片归主租户——附带专辑只能是主租户专辑
      const mainTenantId = await getMainTenantId(this.prisma);
      const album = await this.prisma.album.findFirst({
        where: { id: input.albumId, tenantId: mainTenantId },
        select: { id: true },
      });
      if (!album) {
        throw new NotFoundException("专辑不存在");
      }
    }

    const files = new Map<number, { fsId: number; filename: string }>();
    for (const entry of input.entries) {
      if (entry.isDir) {
        await this.expandFolder(entry.path, files);
      } else if (isImportableImage(entry.serverFilename, null)) {
        files.set(entry.fsId, {
          fsId: entry.fsId,
          filename: entry.serverFilename,
        });
      }
    }
    if (files.size === 0) {
      throw new BadRequestException("所选内容中没有可导入的图片");
    }
    if (files.size > MAX_ITEMS_PER_JOB) {
      throw new BadRequestException(
        `所选内容超过 ${MAX_ITEMS_PER_JOB} 个文件上限，请分批导入`,
      );
    }

    const job = await this.prisma.importJob.create({
      data: {
        source: "BAIDU",
        total: files.size,
        albumId: input.albumId ?? null,
        items: {
          createMany: {
            data: [...files.values()].map((file) => ({
              // sourceFileId 用网盘 fsid；同任务内唯一
              sourceFileId: String(file.fsId),
              filename: file.filename,
            })),
          },
        },
      },
      include: { items: true },
    });
    await this.queue.add("import", { importJobId: job.id }, BULL_JOB_OPTIONS);
    return toImportJob(job);
  }

  async getJob(jobId: string): Promise<ImportJob> {
    const job = await this.prisma.importJob.findUnique({
      where: { id: jobId },
      include: { items: { orderBy: { createdAt: "asc" } } },
    });
    if (!job) {
      throw new NotFoundException("导入任务不存在");
    }
    return toImportJob(job);
  }

  /** 最近的导入任务（进度横幅用）。 */
  async listRecent(take = 5): Promise<ImportJob[]> {
    const jobs = await this.prisma.importJob.findMany({
      orderBy: { createdAt: "desc" },
      take,
      include: { items: { orderBy: { createdAt: "asc" } } },
    });
    return jobs.map(toImportJob);
  }

  /** 重试：FAILED 条目重置为 PENDING 后重新入队（依赖 sha256 去重保持幂等）。 */
  async retry(jobId: string): Promise<ImportJob> {
    const job = await this.prisma.importJob.findUnique({
      where: { id: jobId },
      include: { items: true },
    });
    if (!job) {
      throw new NotFoundException("导入任务不存在");
    }
    const failedCount = job.items.filter(
      (item) => item.status === "FAILED",
    ).length;
    if (failedCount === 0) {
      throw new BadRequestException("没有可重试的失败项");
    }
    await this.prisma.importItem.updateMany({
      where: { jobId, status: "FAILED" },
      data: { status: "PENDING", error: null },
    });
    const updated = await this.prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: "QUEUED",
        error: null,
        completed: job.completed,
        failed: 0,
      },
      include: { items: { orderBy: { createdAt: "asc" } } },
    });
    await this.queue.add("import", { importJobId: jobId }, BULL_JOB_OPTIONS);
    return toImportJob(updated);
  }

  /** 递归展开文件夹：只收集图片文件；超上限立即报错（不静默截断）。 */
  private async expandFolder(
    dir: string,
    files: Map<number, { fsId: number; filename: string }>,
  ): Promise<void> {
    for (let page = 1; ; page++) {
      const response = await this.credentials.withAccessToken((token) =>
        this.baiduApi.list(token, dir, page),
      );
      for (const entry of response.list ?? []) {
        if (entry.isdir === 1) {
          await this.expandFolder(entry.path, files);
        } else if (isImportableImage(entry.server_filename, entry.category)) {
          files.set(entry.fs_id, {
            fsId: entry.fs_id,
            filename: entry.server_filename,
          });
          if (files.size > MAX_ITEMS_PER_JOB) {
            throw new BadRequestException(
              `所选内容超过 ${MAX_ITEMS_PER_JOB} 个文件上限，请分批导入`,
            );
          }
        }
      }
      if ((response.list ?? []).length < 100) {
        break;
      }
    }
  }
}
