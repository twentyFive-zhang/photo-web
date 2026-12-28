import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import type { Job } from "bullmq";
import sharp from "sharp";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { StorageService } from "../storage/storage.service.js";
import {
  DEPTH_LEVELS,
  DEPTH_MODEL,
  DEPTH_RESOLUTION,
  depthKey,
  displayRenditionKey,
  PARALLAX_QUEUE,
} from "./parallax.constants.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { type DepthJobPayload, ParallaxService } from "./parallax.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ParallaxInferenceService } from "./parallax-inference.service.js";

/**
 * 深度图预计算 worker（queue parallax-depth，concurrency 1）：
 * revision 校验 → PROCESSING → 读 DISPLAY WebP → sharp 转 PNG → 推理线程生成
 * 深度图 PNG → 落存储 photos/{publicId}/depth.png → markReady（带 revision 条件）。
 * 过代任务直接 stale-skip；中间 attempt 失败只记 error 文案，重试耗尽才写 FAILED。
 */
@Processor(PARALLAX_QUEUE, { concurrency: 1 })
export class ParallaxProcessor extends WorkerHost {
  private readonly logger = new Logger(ParallaxProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly parallax: ParallaxService,
    private readonly inference: ParallaxInferenceService,
  ) {
    super();
  }

  async process(job: Job<DepthJobPayload>): Promise<void> {
    const { photoId, revision } = job.data;
    try {
      const photo = await this.prisma.photo.findUnique({
        where: { id: photoId },
        select: { publicId: true, depth: { select: { revision: true } } },
      });
      if (!photo) {
        this.logger.warn(`照片不存在，跳过深度预计算（${photoId}）`);
        return;
      }
      if (!photo.depth || photo.depth.revision !== revision) {
        this.logger.log(
          `深度任务已过代（当前 r${photo.depth?.revision ?? "-"}，任务 r${revision}），跳过（${photoId}）`,
        );
        return;
      }

      const processing = await this.prisma.photoDepth.updateMany({
        where: { photoId, revision },
        data: { status: "PROCESSING", error: null },
      });
      if (processing.count !== 1) {
        this.logger.log(
          `深度记录已过代或已删除，跳过（${photoId} r${revision}）`,
        );
        return;
      }

      const display = await this.storage.get(
        displayRenditionKey(photo.publicId),
      );
      const png = await sharp(display).png().toBuffer();
      const result = await this.inference.run(png);
      const key = depthKey(photo.publicId);
      await this.storage.put(key, Buffer.from(result.png));
      await this.parallax.markReady(photoId, revision, {
        key,
        width: result.width,
        height: result.height,
        bytes: result.png.byteLength,
        model: DEPTH_MODEL,
        levels: DEPTH_LEVELS,
        resolution: DEPTH_RESOLUTION,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`深度预计算失败（${photoId} r${revision}）：${message}`);
      const isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const mark = isFinalAttempt
        ? this.parallax.markFailed(photoId, revision, error)
        : this.parallax.recordAttemptError(photoId, revision, error);
      await mark.catch((markError: unknown) => {
        this.logger.error(
          `深度失败状态回写失败（${photoId} r${revision}）：${markError instanceof Error ? markError.message : String(markError)}`,
        );
      });
      throw error;
    }
  }
}
