import { InjectQueue } from "@nestjs/bullmq";
import {
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from "@nestjs/common";
import type {
  AuthUser,
  BatchRebuildDepthInput,
  BatchRebuildDepthMode,
  BatchRebuildDepthResult,
  ParallaxStats,
  PhotoDepth,
} from "@photo/shared";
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
  MAX_DEPTH_BATCH,
  ORPHAN_SWEEP_INTERVAL_MS,
  PARALLAX_QUEUE,
  QUEUE_OP_TIMEOUT_MS,
  RECENT_DEPTH_JOB_WINDOW,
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

/** 状态回写守卫：只允许从中间态迁移，不覆盖 READY / FAILED。 */
const INTERMEDIATE_STATUSES: DepthStatus[] = ["QUEUED", "PROCESSING"];

/** 环形缓冲中的单次深度任务执行记录（bytes 仅内部保留）。 */
interface DepthJobMetric {
  at: string;
  photoId: string;
  ok: boolean;
  durationMs: number;
  bytes: number | null;
  error: string | null;
}

/** nearest-rank P95（四舍五入取整）；空列表返回 null。 */
function nearestRankP95(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil(0.95 * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return Math.round(sorted[index] ?? 0);
}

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

/** Redis/ioredis 连接级错误码（立即拒绝而非挂起，如 ECONNREFUSED）。 */
const QUEUE_UNAVAILABLE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "EAI_AGAIN",
]);

/** ioredis 连接级错误文案（"Connection is closed." / MaxRetriesPerRequest / offline queue）。 */
const QUEUE_UNAVAILABLE_MESSAGE =
  /connection is closed|stream isn't writeable|max retries per request|econnrefused|econnreset|etimedout|epipe|enotfound|ehostunreach|eai_again/i;

/**
 * 队列级不可用判定：显式超时（ServiceUnavailableException）或 Redis 连接级错误
 * （ioredis 立即拒绝的 Connection is closed / MaxRetriesPerRequestError / ECONNREFUSED 等）。
 * 批量入队与孤儿扫描命中后应中止本轮并只 warn 一次，避免 Redis 离线时逐张跑满上限。
 */
function isQueueUnavailableError(error: unknown): boolean {
  if (error instanceof ServiceUnavailableException) {
    return true;
  }
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const { code, name, message } = error as {
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  if (typeof code === "string" && QUEUE_UNAVAILABLE_CODES.has(code)) {
    return true;
  }
  if (name === "MaxRetriesPerRequestError") {
    return true;
  }
  return typeof message === "string" && QUEUE_UNAVAILABLE_MESSAGE.test(message);
}

/** 批量 mode 过滤（在途 QUEUED/PROCESSING 预先排除，不计入 mode 判定）。 */
function matchesDepthBatchMode(
  mode: BatchRebuildDepthMode,
  status: DepthStatus | null,
): boolean {
  switch (mode) {
    case "all":
      return true;
    case "failed":
      return status === "FAILED";
    case "pending":
      return status === null || status === "FAILED";
  }
}

@Injectable()
export class ParallaxService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ParallaxService.name);
  private orphanSweepTimer: ReturnType<typeof setInterval> | undefined;
  private orphanSweepRunning = false;
  /** 最近深度任务执行尝试（内存环形缓冲，重启清零，无需迁移）。 */
  private readonly recentJobMetrics: DepthJobMetric[] = [];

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
    this.startOrphanSweep();
  }

  onModuleDestroy(): void {
    if (this.orphanSweepTimer !== undefined) {
      clearInterval(this.orphanSweepTimer);
      this.orphanSweepTimer = undefined;
    }
  }

  /** 记录一次成功执行（processor 在 markReady 之后调用；写入内存环形缓冲）。 */
  recordDepthJobSuccess(
    photoId: string,
    durationMs: number,
    bytes: number,
  ): void {
    this.pushDepthJobMetric({
      at: new Date().toISOString(),
      photoId,
      ok: true,
      durationMs: Math.max(0, Math.round(durationMs)),
      bytes,
      error: null,
    });
  }

  /** 记录一次失败执行（processor 每次 attempt 失败调用；写入内存环形缓冲）。 */
  recordDepthJobFailure(
    photoId: string,
    durationMs: number,
    error: unknown,
  ): void {
    this.pushDepthJobMetric({
      at: new Date().toISOString(),
      photoId,
      ok: false,
      durationMs: Math.max(0, Math.round(durationMs)),
      bytes: null,
      error: errorMessage(error),
    });
  }

  /**
   * 可观测性汇总：深度库存量/占用（DB 按状态聚合）、队列实时计数（队列不可用/超时
   * 为 null，其余照常返回）、最近执行指标（由内存环形缓冲现算，空时对应 null）。
   */
  async getStats(): Promise<ParallaxStats> {
    const depth = {
      total: 0,
      queued: 0,
      processing: 0,
      ready: 0,
      failed: 0,
      bytes: 0,
    };
    const groups = await this.prisma.photoDepth.groupBy({
      by: ["status"],
      _count: { _all: true },
      _sum: { bytes: true },
    });
    for (const group of groups) {
      const count = group._count._all;
      depth.total += count;
      switch (group.status) {
        case "QUEUED":
          depth.queued += count;
          break;
        case "PROCESSING":
          depth.processing += count;
          break;
        case "READY":
          depth.ready += count;
          depth.bytes += group._sum.bytes ?? 0;
          break;
        case "FAILED":
          depth.failed += count;
          break;
      }
    }

    let queue: ParallaxStats["queue"] = null;
    try {
      const counts = await this.withQueueTimeout(
        "读取深度队列深度",
        this.queue.getJobCounts("waiting", "active", "delayed", "failed"),
      );
      queue = {
        waiting: Number(counts.waiting) || 0,
        active: Number(counts.active) || 0,
        delayed: Number(counts.delayed) || 0,
        failed: Number(counts.failed) || 0,
      };
    } catch {
      queue = null;
    }

    const metrics = this.recentJobMetrics;
    const succeededMetrics = metrics.filter((metric) => metric.ok);
    const total = metrics.length;
    const succeeded = succeededMetrics.length;
    const durations = succeededMetrics.map((metric) => metric.durationMs);
    const lastFailed = [...metrics].reverse().find((metric) => !metric.ok);
    const recent: ParallaxStats["recent"] = {
      window: RECENT_DEPTH_JOB_WINDOW,
      total,
      succeeded,
      failed: total - succeeded,
      successRate: total === 0 ? null : succeeded / total,
      avgDurationMs:
        durations.length === 0
          ? null
          : Math.round(
              durations.reduce((sum, duration) => sum + duration, 0) /
                durations.length,
            ),
      p95DurationMs: nearestRankP95(durations),
      lastFailure: lastFailed
        ? {
            at: lastFailed.at,
            photoId: lastFailed.photoId,
            error: lastFailed.error ?? "",
          }
        : null,
    };

    return { depth, queue, recent };
  }

  /** 周期扫描队列孤儿（DB QUEUED/PROCESSING 但队列无 job），失败只 warn 不阻塞。 */
  private startOrphanSweep(): void {
    if (this.orphanSweepTimer !== undefined) {
      return;
    }
    const timer = setInterval(() => {
      if (this.orphanSweepRunning) {
        return;
      }
      this.recoverOrphans()
        .then(async (recovered) => {
          if (recovered > 0) {
            this.logger.log(`深度任务孤儿自愈：${recovered} 张重新入队`);
          }
          await this.logQueueDepth();
        })
        .catch((error: unknown) => {
          this.logger.warn(`深度任务孤儿扫描失败：${errorMessage(error)}`);
        });
    }, ORPHAN_SWEEP_INTERVAL_MS);
    timer.unref?.();
    this.orphanSweepTimer = timer;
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
   * 队列孤儿自愈：扫描 QUEUED/PROCESSING 的 PhotoDepth，若队列中已无对应
   * 同代 job（如 Redis 离线时 enqueue 的 best-effort 失败留下「DB QUEUED 但无 job」），
   * 条件抢占重置 QUEUED/error=null 后清残留并 add 同代 jobId（同 revision，不 bump）。
   * - job 已存在（含 failed/completed 瞬态）→ 不动，交给 BullMQ；
   * - getJob 失败（队列级错误，多半影响所有行）→ 只 warn 一次并中止本轮；
   * - 单条 add 失败（非队列级）→ warn 后继续（DB 已重置 QUEUED，留待下轮扫描重试）；
   * - 上一轮尚未结束时的重入调用直接返回 0，避免慢扫描重叠双 claim/双计数。
   */
  async recoverOrphans(): Promise<number> {
    if (this.orphanSweepRunning) {
      return 0;
    }
    this.orphanSweepRunning = true;
    try {
      return await this.sweepOrphans();
    } finally {
      this.orphanSweepRunning = false;
    }
  }

  /** recoverOrphans 的实际扫描体（由 orphanSweepRunning 防重入保护）。 */
  private async sweepOrphans(): Promise<number> {
    const pending = await this.prisma.photoDepth.findMany({
      where: { status: { in: STALE_STATUSES } },
      select: { photoId: true, revision: true },
    });
    let recovered = 0;
    for (const { photoId, revision } of pending) {
      const jobId = depthJobId(photoId, revision);
      try {
        const job = await this.withQueueTimeout(
          `检查深度任务 ${jobId}`,
          this.queue.getJob(jobId),
        );
        if (job) {
          continue;
        }
      } catch (error) {
        this.logger.warn(
          `深度任务孤儿扫描中止（队列不可用）：${errorMessage(error)}`,
        );
        return recovered;
      }
      const claimed = await this.prisma.photoDepth.updateMany({
        where: { photoId, revision, status: { in: STALE_STATUSES } },
        data: { status: "QUEUED", error: null },
      });
      if (claimed.count !== 1) {
        continue;
      }
      try {
        await this.withQueueTimeout(
          `清除残留深度任务 ${jobId}`,
          this.clearFinishedJob(jobId),
        );
      } catch (error) {
        this.logger.warn(
          `深度任务孤儿扫描中止（队列不可用）：${errorMessage(error)}`,
        );
        return recovered;
      }
      try {
        await this.withQueueTimeout(
          `孤儿深度任务重新入队 ${jobId}`,
          this.queue.add(
            DEPTH_JOB_NAME,
            { photoId, revision },
            { ...DEPTH_JOB_OPTIONS, jobId },
          ),
        );
        recovered += 1;
      } catch (error) {
        this.logger.warn(
          `深度任务孤儿重新入队失败（${photoId} r${revision}）：${errorMessage(error)}`,
        );
        if (isQueueUnavailableError(error)) {
          return recovered;
        }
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

  /**
   * 批量回填/重试/重算深度图（管理端 rebuild-depth/batch，仅超管；服务层仍做租户防御）。
   * 目标集：albumId（专辑成员，按 sortOrder/createdAt）> photoIds（去重保序）> 全库（createdAt asc）。
   * 过滤：任何模式下 QUEUED/PROCESSING 一律跳过（skipped）；mode 再筛（pending=缺失或 FAILED，
   * failed=仅 FAILED，all=全部）；不存在/不可见 id 计入 skipped；单次最多入队 MAX_DEPTH_BATCH，
   * 超出计入 remaining。逐张顺序 enqueue：单张失败 failed++ 继续；遇到队列级不可用
   * （超时或 Redis 连接级错误）立即中止，未尝试候选全部计入 remaining。
   */
  async rebuildDepthBatch(
    user: AuthUser,
    input: BatchRebuildDepthInput,
  ): Promise<BatchRebuildDepthResult> {
    let skipped = 0;
    let targets: Array<{ photoId: string; status: DepthStatus | null }>;
    if (input.albumId !== undefined) {
      const album = await this.prisma.album.findFirst({
        where: {
          id: input.albumId,
          ...(user.role === "super_admin" ? {} : { tenantId: user.tenantId }),
        },
        select: { id: true },
      });
      if (!album) {
        throw new NotFoundException("专辑不存在");
      }
      const members = await this.prisma.albumPhoto.findMany({
        where: {
          albumId: input.albumId,
          ...(user.role === "super_admin"
            ? {}
            : { photo: { tenantId: user.tenantId } }),
        },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: {
          photoId: true,
          photo: { select: { depth: { select: { status: true } } } },
        },
      });
      targets = members.map((member) => ({
        photoId: member.photoId,
        status: member.photo.depth?.status ?? null,
      }));
    } else if (input.photoIds !== undefined) {
      const ids = [...new Set(input.photoIds)];
      const rows = await this.prisma.photo.findMany({
        where: {
          id: { in: ids },
          ...(user.role === "super_admin" ? {} : { tenantId: user.tenantId }),
        },
        select: { id: true, depth: { select: { status: true } } },
      });
      const statusById = new Map(
        rows.map((row) => [row.id, row.depth?.status ?? null]),
      );
      targets = [];
      for (const id of ids) {
        if (!statusById.has(id)) {
          skipped += 1;
          continue;
        }
        targets.push({ photoId: id, status: statusById.get(id) ?? null });
      }
    } else {
      const rows = await this.prisma.photo.findMany({
        where: user.role === "super_admin" ? {} : { tenantId: user.tenantId },
        orderBy: { createdAt: "asc" },
        select: { id: true, depth: { select: { status: true } } },
      });
      targets = rows.map((row) => ({
        photoId: row.id,
        status: row.depth?.status ?? null,
      }));
    }

    const eligible: string[] = [];
    for (const { photoId, status } of targets) {
      if (
        status === "QUEUED" ||
        status === "PROCESSING" ||
        !matchesDepthBatchMode(input.mode, status)
      ) {
        skipped += 1;
        continue;
      }
      eligible.push(photoId);
    }

    const batch = eligible.slice(0, MAX_DEPTH_BATCH);
    let remaining = eligible.length - batch.length;
    let queued = 0;
    let failed = 0;
    for (let index = 0; index < batch.length; index += 1) {
      const photoId = batch[index];
      try {
        await this.enqueue(photoId, { force: true });
        queued += 1;
      } catch (error) {
        failed += 1;
        this.logger.warn(
          `批量重算深度图入队失败（${photoId}）：${errorMessage(error)}`,
        );
        if (isQueueUnavailableError(error)) {
          // 队列级不可用（超时或 Redis 连接级错误）：中止本轮，未尝试候选留待再次点击
          remaining += batch.length - index - 1;
          break;
        }
      }
    }
    return { queued, failed, skipped, remaining };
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
   * 推理完成：仅当 revision 仍是当前代且记录仍在中间态才回写 READY 与元数据
   * （条件 updateMany，不覆盖 READY/FAILED）；返回是否命中条件回写。
   * 未命中：新代已上位 → 不动文件（同路径 depth.png 由新代覆盖）；记录已随照片
   * 删除（updateMany 抛 P2025 或 findUnique 为空）→ 清理刚写入的文件。
   */
  async markReady(
    photoId: string,
    revision: number,
    result: DepthReadyResult,
  ): Promise<boolean> {
    let updated: number;
    try {
      const resultUpdate = await this.prisma.photoDepth.updateMany({
        where: {
          photoId,
          revision,
          status: { in: INTERMEDIATE_STATUSES },
        },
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
      return false;
    }
    if (updated > 0) {
      return true;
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
    return false;
  }

  /** 中间 attempt 失败：只更新 error 文案，状态保持 PROCESSING（仅中间态，不覆盖终态）。 */
  async recordAttemptError(
    photoId: string,
    revision: number,
    error: unknown,
  ): Promise<void> {
    try {
      await this.prisma.photoDepth.updateMany({
        where: {
          photoId,
          revision,
          status: { in: INTERMEDIATE_STATUSES },
        },
        data: { error: errorMessage(error) },
      });
    } catch (updateError) {
      if (!isMissingRecordError(updateError)) {
        throw updateError;
      }
    }
  }

  /** 重试耗尽后的最终失败：仅当前代且仍在中间态才写 FAILED（不覆盖 READY/FAILED），并清掉旧产物元数据。 */
  async markFailed(
    photoId: string,
    revision: number,
    error: unknown,
  ): Promise<void> {
    try {
      await this.prisma.photoDepth.updateMany({
        where: {
          photoId,
          revision,
          status: { in: INTERMEDIATE_STATUSES },
        },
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

  private pushDepthJobMetric(metric: DepthJobMetric): void {
    this.recentJobMetrics.push(metric);
    const overflow = this.recentJobMetrics.length - RECENT_DEPTH_JOB_WINDOW;
    if (overflow > 0) {
      this.recentJobMetrics.splice(0, overflow);
    }
  }

  /** 队列深度日志（孤儿扫描 tick 内调用）：仅非空闲时打一行，任何错误静默忽略。 */
  private async logQueueDepth(): Promise<void> {
    try {
      const counts = await this.withQueueTimeout(
        "读取深度队列深度",
        this.queue.getJobCounts("waiting", "active", "delayed"),
      );
      const waiting = Number(counts.waiting) || 0;
      const active = Number(counts.active) || 0;
      const delayed = Number(counts.delayed) || 0;
      if (waiting + active + delayed > 0) {
        this.logger.log(
          `深度队列：等待 ${waiting} · 处理中 ${active} · 延迟 ${delayed}`,
        );
      }
    } catch {
      // 队列不可用（Redis 离线/超时）：静默跳过，不影响孤儿扫描 tick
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
