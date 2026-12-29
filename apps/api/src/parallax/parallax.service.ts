import { InjectQueue } from "@nestjs/bullmq";
import {
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { AuthUser, PhotoDepth } from "@photo/shared";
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
  QUEUE_OP_TIMEOUT_MS,
} from "./parallax.constants.js";
import { toPhotoDepth } from "./parallax.mapper.js";

export interface DepthJobPayload {
  photoId: string;
  revision: number;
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
  // 残留 failed 任务会以同 jobId 静默吞掉后续入队。
  removeOnFail: true,
};

/** 重启恢复扫描：停在队列/处理中说明上次进程退出时任务被中断。 */
const STALE_STATUSES: DepthStatus[] = ["QUEUED", "PROCESSING"];

/** 新代入队/最终失败时清空的旧产物元数据（depth.png 路径固定，由新代覆盖）。 */
const RESET_METADATA = {
  key: null,
  width: null,
  height: null,
  bytes: null,
  model: null,
} as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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
   * 快照后逐行条件 updateMany 抢占（TOCTOU 安全）：只有仍停在原 revision +
   * 中间态的才重置 QUEUED 并 add 同代 jobId（同代 jobId 幂等去重）。
   */
  async recoverStale(): Promise<number> {
    const stale = await this.prisma.photoDepth.findMany({
      where: { status: { in: STALE_STATUSES } },
      select: { photoId: true, revision: true },
    });
    let recovered = 0;
    for (const { photoId, revision } of stale) {
      const claimed = await this.prisma.photoDepth.updateMany({
        where: {
          photoId,
          revision,
          status: { in: STALE_STATUSES },
        },
        data: { status: "QUEUED", error: null },
      });
      if (claimed.count !== 1) {
        continue;
      }
      const jobId = depthJobId(photoId, revision);
      try {
        await this.withQueueTimeout(
          `恢复深度任务 ${jobId}`,
          this.clearFinishedJob(jobId),
        );
        await this.withQueueTimeout(
          `恢复深度任务入队 ${jobId}`,
          this.queue.add(
            DEPTH_JOB_NAME,
            { photoId, revision },
            { ...DEPTH_JOB_OPTIONS, jobId },
          ),
        );
        recovered += 1;
      } catch (error) {
        // DB 已重置 QUEUED，留给下次重启恢复；单条失败不阻塞其他照片与启动
        this.logger.warn(
          `深度任务恢复入队失败（${photoId} r${revision}）：${errorMessage(error)}`,
        );
      }
    }
    return recovered;
  }

  /**
   * 深度预计算入队：先 upsert DB（QUEUED / error=null / revision++ / 清旧产物
   * 元数据），再清旧代任务、再 add 新代任务。
   * - DB 先写：Redis 离线或超时也不丢记录，重启 stale 恢复可补救；
   * - 队列操作有界超时，不发生无限挂起；
   * - jobId 带 revision：新代不与 active 旧代撞 id，旧代 waiting/delayed 等
   *   任务直接清掉，active 旧代由 processor 的 revision 检查/条件回写丢弃。
   */
  async enqueue(
    photoId: string,
    opts: { force?: boolean } = {},
  ): Promise<PhotoDepth> {
    const depth = await this.prisma.photoDepth.upsert({
      where: { photoId },
      update: {
        status: "QUEUED",
        error: null,
        revision: { increment: 1 },
        ...RESET_METADATA,
      },
      create: {
        photoId,
        status: "QUEUED",
        levels: DEPTH_LEVELS,
        resolution: DEPTH_RESOLUTION,
      },
    });
    const { revision } = depth;
    const jobId = depthJobId(photoId, revision);
    await this.withQueueTimeout(
      `清除旧代深度任务（${photoId}）`,
      this.clearOldJobs(photoId, revision, opts.force === true),
    );
    await this.withQueueTimeout(
      `深度任务入队（${jobId}）`,
      this.queue.add(
        DEPTH_JOB_NAME,
        { photoId, revision },
        { ...DEPTH_JOB_OPTIONS, jobId },
      ),
    );
    return toPhotoDepth(depth);
  }

  /** 强制重算单张照片深度图（管理端 rebuild-depth）：照片不存在/不可见抛 404。 */
  async rebuildDepth(user: AuthUser, photoId: string): Promise<PhotoDepth> {
    const photo = await this.prisma.photo.findFirst({
      where: {
        id: photoId,
        ...(user.role === "super_admin" ? {} : { tenantId: user.tenantId }),
      },
      select: { id: true },
    });
    if (!photo) {
      throw new NotFoundException("照片不存在");
    }
    return this.enqueue(photoId, { force: true });
  }

  /** 删除照片时移除当前代 waiting/delayed 深度任务（活跃任务由 processor 缺行检查兜底）。 */
  async removeQueuedJobs(photoIds: string[]): Promise<void> {
    if (photoIds.length === 0) {
      return;
    }
    const depths = await this.prisma.photoDepth.findMany({
      where: { photoId: { in: photoIds } },
      select: { photoId: true, revision: true },
    });
    await Promise.all(
      depths.map(async ({ photoId, revision }) => {
        const jobId = depthJobId(photoId, revision);
        try {
          await this.withQueueTimeout(
            `移除深度任务 ${jobId}`,
            (async () => {
              const job = await this.queue.getJob(jobId);
              if (!job) {
                return;
              }
              const state = await job.getState();
              if (state === "waiting" || state === "delayed") {
                await job.remove().catch(() => undefined);
              }
            })(),
          );
        } catch (error) {
          this.logger.warn(
            `移除排队深度任务失败（忽略，活跃任务由 processor 兜底）：${jobId} ${errorMessage(error)}`,
          );
        }
      }),
    );
  }

  /**
   * 推理完成：仅当 revision 仍是当前代才回写 READY 与元数据（条件 updateMany）。
   * 未命中：新代已上位 → 不动文件（同路径 depth.png 由新代覆盖）；记录已随照片
   * 删除（updateMany 抛 P2025 或 findUnique 为空）→ 清理刚写入的文件。
   */
  async markReady(
    photoId: string,
    revision: number,
    result: DepthReadyResult,
  ): Promise<void> {
    let updated: number;
    try {
      const resultUpdate = await this.prisma.photoDepth.updateMany({
        where: { photoId, revision },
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
      updated = resultUpdate.count;
    } catch (error) {
      if (!isMissingRecordError(error)) {
        throw error;
      }
      await this.discardOrphanProduct(photoId, result.key);
      return;
    }
    if (updated > 0) {
      return;
    }
    const current = await this.prisma.photoDepth
      .findUnique({ where: { photoId }, select: { revision: true } })
      .catch((error: unknown) => {
        if (isMissingRecordError(error)) {
          return null;
        }
        throw error;
      });
    if (current === null) {
      await this.discardOrphanProduct(photoId, result.key);
    }
  }

  /** 中间 attempt 失败：只更新 error 文案，状态保持 PROCESSING（等待 BullMQ 重试）。 */
  async recordAttemptError(
    photoId: string,
    revision: number,
    error: unknown,
  ): Promise<void> {
    try {
      await this.prisma.photoDepth.updateMany({
        where: { photoId, revision },
        data: { error: errorMessage(error) },
      });
    } catch (updateError) {
      if (!isMissingRecordError(updateError)) {
        throw updateError;
      }
    }
  }

  /** 重试耗尽后的最终失败：仅当前代命中才写 FAILED，并清掉旧产物元数据。 */
  async markFailed(
    photoId: string,
    revision: number,
    error: unknown,
  ): Promise<void> {
    try {
      await this.prisma.photoDepth.updateMany({
        where: { photoId, revision },
        data: {
          status: "FAILED",
          error: errorMessage(error),
          ...RESET_METADATA,
        },
      });
    } catch (updateError) {
      if (!isMissingRecordError(updateError)) {
        throw updateError;
      }
      this.logger.warn(`照片已被删除，跳过深度失败状态回写（${photoId}）`);
    }
  }

  /**
   * 清掉上一代 revision 的任务：waiting/delayed/failed/completed 直接移除；
   * active 不可抢占（concurrency 1，新代 job 排在其后；旧代靠 processor 的
   * revision 检查与条件回写丢弃）。
   */
  private async clearOldJobs(
    photoId: string,
    revision: number,
    force: boolean,
  ): Promise<void> {
    if (revision <= 0) {
      return;
    }
    const jobId = depthJobId(photoId, revision - 1);
    const existing = await this.queue.getJob(jobId);
    if (!existing) {
      return;
    }
    const state = await existing.getState();
    if (state === "active") {
      if (force) {
        this.logger.log(
          `旧代深度任务仍在运行，将由 revision 条件丢弃：${jobId}`,
        );
      }
      return;
    }
    await existing.remove().catch(() => undefined);
  }

  /** 清掉同代残留 failed/completed（waiting/delayed 同 jobId add 会被幂等去重）。 */
  private async clearFinishedJob(jobId: string): Promise<void> {
    const existing = await this.queue.getJob(jobId);
    if (!existing) {
      return;
    }
    const state = await existing.getState();
    if (state === "failed" || state === "completed") {
      await existing.remove().catch(() => undefined);
    }
  }

  private async discardOrphanProduct(
    photoId: string,
    key: string,
  ): Promise<void> {
    await this.storage.deleteIfExists(key).catch(() => undefined);
    this.logger.warn(`照片已被删除，丢弃深度图产物（${photoId}）`);
  }

  /** 队列操作有界超时：Redis 离线时 ioredis 命令挂起不 resolve，不能拖死调用方。 */
  private async withQueueTimeout<T>(
    label: string,
    operation: Promise<T>,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new ServiceUnavailableException(`深度任务队列操作超时：${label}`),
            );
          }, QUEUE_OP_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
