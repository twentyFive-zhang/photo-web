import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { PARALLAX_QUEUE } from "./parallax.constants.js";
import { ParallaxController } from "./parallax.controller.js";
import { ParallaxProcessor } from "./parallax.processor.js";
import { ParallaxService } from "./parallax.service.js";
import { ParallaxInferenceService } from "./parallax-inference.service.js";

/**
 * 深度图预计算（img-auto-parallax 方案 E M1，JIANGLIUER-528）：
 * BullMQ 队列 parallax-depth（concurrency 1）+ 常驻 worker_threads 跑 ONNX 推理。
 */
@Module({
  imports: [BullModule.registerQueue({ name: PARALLAX_QUEUE })],
  controllers: [ParallaxController],
  providers: [ParallaxService, ParallaxProcessor, ParallaxInferenceService],
  exports: [ParallaxService],
})
export class ParallaxModule {}
