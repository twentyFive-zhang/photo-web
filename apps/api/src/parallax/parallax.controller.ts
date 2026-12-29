import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from "@nestjs/common";
import type {
  BatchRebuildDepthInput,
  BatchRebuildDepthResult,
  ParallaxStats,
  PhotoDepth,
} from "@photo/shared";
import { batchRebuildDepthInputSchema } from "@photo/shared";
import {
  CurrentUser,
  type RequestUser,
  SuperAdmin,
} from "../auth/current-user.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ParallaxService } from "./parallax.service.js";

/** 深度图预计算管理接口（对齐 PhotoController 的 rebuild-renditions 位置与写法）。 */
@Controller("admin/photos")
export class ParallaxController {
  constructor(private readonly parallaxService: ParallaxService) {}

  /**
   * 批量回填/重试/重算深度图（仅超管）。路由声明在 `:id/rebuild-depth` 之前；
   * 按计数允许部分失败（HTTP 200）。
   */
  @SuperAdmin()
  @Post("rebuild-depth/batch")
  @HttpCode(HttpStatus.OK)
  rebuildDepthBatch(
    @CurrentUser() user: RequestUser,
    @Body(new ZodValidationPipe(batchRebuildDepthInputSchema))
    body: BatchRebuildDepthInput,
  ): Promise<BatchRebuildDepthResult> {
    return this.parallaxService.rebuildDepthBatch(user, body);
  }

  /** 深度任务可观测性统计（仅超管）：深度库存量/占用、队列深度、最近执行指标。 */
  @SuperAdmin()
  @Get("parallax/stats")
  stats(): Promise<ParallaxStats> {
    return this.parallaxService.getStats();
  }

  /** 强制重算单张照片深度图并入队，返回 depth 状态（管理工具，仅超管）。 */
  @SuperAdmin()
  @Post(":id/rebuild-depth")
  @HttpCode(HttpStatus.OK)
  rebuildDepth(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<PhotoDepth> {
    return this.parallaxService.rebuildDepth(user, id);
  }
}
