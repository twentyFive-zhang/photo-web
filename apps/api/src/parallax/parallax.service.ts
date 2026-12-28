import { InjectQueue } from "@nestjs/bullmq";
import {
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import type { PhotoDepth } from "@photo/shared";
import type { DepthStatus } from "@prisma/client";
import type { Queue } from "bullmq";
import { isMissingRecordError } from "../common/prisma-errors.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { StorageService } from "../storage/storage.service.js";
import {
  DEPTH_JOB_NAME,
  DEPTH_LEVELS,
  DEPTH_RESOLUTION,
  depthJobId,
  PARALLAX_QUEUE,
} from "./parallax.constants.js";
import { toPhotoDepth } from "./parallax.mapper.js";

export interface DepthJobPayload {
  photoId: string;
}

export interface DepthReadyResult {
  key: string;
  width: number;
  height: number;
  bytes: number;
  model: string;
  levels: number;
  resolution: number;
}

const DEPTH_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 5_000 },
  removeOnComplete: true,
  // 最终失败任务从 failed 集合移除：失败可见性走 DB PhotoDepth.status，
  // 残留 failed 任务会以同 jobId 静默吞掉后续 enqueue。
  removeOnFail: true,
};

/** 重启恢复扫描：停在队列/处理中说明上次进程退出时任务被中断。 */
const STALE_STATUSES: DepthStatus[] = ["QUEUED", "PROCESSING"];

@Injectable()
export class ParallaxService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ParallaxService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    @InjectQueue(PARALLAX_QUEUE)
    private readonly queue: Queue<DepthJobPayload>,
  ) {}

  /** 启动时恢复重启/OOM 卡在中间态的深度任务（重置 QUEUED 重新入队）。 */
  async onApplicationBootstrap(): Promise<void> {
    const recovered = await this.recoverStale();
    if (recovered > 0) {
      this.logger.log(`深度预计算任务恢复：${recovered} 张重新入队`);
    }
  }

  /**
   * 扫描 QUEUED/PROCESSING 的 PhotoDepth 并重新入队，返回恢复条数。
   * 单进程部署下停在中间态只可能是上次进程意外退出，重跑安全（覆盖写同一 key）。
   */
  async recoverStale(): Promise<number> {
    const stale = await this.prisma.photoDepth.findMany({
      where: { status: { in: STALE_STATUSES } },
      select: { photoId: true },
    });
    for (const { photoId } of stale) {
      await this.enqueue(photoId);
    }
    return stale.length;
  }

  /**
   * 深度预计算入队（幂等）：upsert PhotoDepth → QUEUED 后加 BullMQ 任务。
   * jobId 固定为 depth-${photoId}：等待/活跃中的同照片任务被 BullMQ 去重；
   * 最终失败任务由 removeOnFail 移除，入队前再显式清掉残留 failed/completed
   * 任务，确保 FAILED 照片能重新入队。force=true 时另抢占旧等待/延迟任务（重算）。
   */
  async enqueue(
    photoId: string,
    opts: { force?: boolean } = {},
  ): Promise<PhotoDepth> {
    const jobId = depthJobId(photoId);
    await this.clearBlockingJob(jobId, opts.force === true);
    const depth = await this.prisma.photoDepth.upsert({
      where: { photoId },
      update: { status: "QUEUED", error: null },
      create: {
        photoId,
        status: "QUEUED",
        levels: DEPTH_LEVELS,
        resolution: DEPTH_RESOLUTION,
      },
    });
    await this.queue.add(
      DEPTH_JOB_NAME,
      { photoId },
      { ...DEPTH_JOB_OPTIONS, jobId },
    );
    return toPhotoDepth(depth);
  }

  /** 强制重算单张照片深度图（管理端 rebuild-depth）：照片不存在抛 404。 */
  async rebuildDepth(photoId: string): Promise<PhotoDepth> {
    const photo = await this.prisma.photo.findUnique({
      where: { id: photoId },
      select: { id: true },
    });
    if (!photo) {
      throw new NotFoundException("照片不存在");
    }
    return this.enqueue(photoId, { force: true });
  }

  /** 删除照片时移除等待/延迟中的深度任务（活跃任务由 processor 缺行检查兜底）。 */
  async removeQueuedJobs(photoIds: string[]): Promise<void> {
    for (const photoId of photoIds) {
      const job = await this.queue.getJob(depthJobId(photoId));
      if (!job) {
        continue;
      }
      const state = await job.getState();
      if (state === "waiting" || state === "delayed") {
        await job.remove().catch(() => undefined);
      }
    }
  }

  /** 推理完成：回写 READY 与产物元数据；照片已被删则清理刚写入的文件。 */
  async markReady(photoId: string, result: DepthReadyResult): Promise<void> {
    try {
      await this.prisma.photoDepth.update({
        where: { photoId },
        data: {
          status: "READY",
          key: result.key,
          width: result.width,
          height: result.height,
          bytes: result.bytes,
          model: result.model,
          levels: result.levels,
          resolution: result.resolution,
          error: null,
        },
      });
    } catch (error) {
      if (!isMissingRecordError(error)) {
        throw error;
      }
      await this.storage.deleteIfExists(result.key).catch(() => undefined);
      this.logger.warn(`照片已被删除，丢弃深度图产物（${photoId}）`);
    }
  }

  /** 单次尝试失败（会随 BullMQ 重试再置 PROCESSING；重试耗尽后停在 FAILED）。 */
  async markFailed(photoId: string, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await this.prisma.photoDepth.update({
        where: { photoId },
        data: { status: "FAILED", error: message },
      });
    } catch (updateError) {
      if (!isMissingRecordError(updateError)) {
        throw updateError;
      }
      this.logger.warn(`照片已被删除，跳过深度失败状态回写（${photoId}）`);
    }
  }

  private async clearBlockingJob(jobId: string, force: boolean): Promise<void> {
    const existing = await this.queue.getJob(jobId);
    if (!existing) {
      return;
    }
    const state = await existing.getState();
    const removable =
      state === "failed" ||
      state === "completed" ||
      (force && (state === "waiting" || state === "delayed"));
    if (removable) {
      await existing.remove().catch(() => undefined);
    }
  }
}
