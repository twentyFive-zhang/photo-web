import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import type { Job } from "bullmq";
import sharp from "sharp";
import { isMissingRecordError } from "../common/prisma-errors.js";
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
 * PROCESSING → 读 DISPLAY WebP → sharp 转 PNG → 推理线程生成深度图 PNG →
 * 落存储 photos/{publicId}/depth.png → markReady。任一步失败 markFailed 并抛错
 * 交给 BullMQ 重试（最终失败后 PhotoDepth 停在 FAILED）。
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
    const { photoId } = job.data;
    try {
      const photo = await this.prisma.photo.findUnique({
        where: { id: photoId },
        select: { publicId: true },
      });
      if (!photo) {
        this.logger.warn(`照片不存在，跳过深度预计算（${photoId}）`);
        return;
      }

      const processing = await this.prisma.photoDepth
        .update({
          where: { photoId },
          data: { status: "PROCESSING", error: null },
        })
        .catch((error: unknown) => {
          if (!isMissingRecordError(error)) {
            throw error;
          }
          return null;
        });
      if (!processing) {
        this.logger.warn(`深度记录不存在（照片已删），跳过（${photoId}）`);
        return;
      }

      const display = await this.storage.get(
        displayRenditionKey(photo.publicId),
      );
      const png = await sharp(display).png().toBuffer();
      const result = await this.inference.run(png);
      const key = depthKey(photo.publicId);
      await this.storage.put(key, Buffer.from(result.png));
      await this.parallax.markReady(photoId, {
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
      this.logger.warn(`深度预计算失败（${photoId}）：${message}`);
      await this.parallax.markFailed(photoId, error).catch((markError) => {
        this.logger.error(
          `深度失败状态回写失败（${photoId}）：${markError instanceof Error ? markError.message : String(markError)}`,
        );
      });
      throw error;
    }
  }
}
