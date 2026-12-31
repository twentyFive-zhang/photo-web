import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
} from "@nestjs/common";
import type {
  AddFeaturedInput,
  FeaturedItem,
  SetFeaturedInput,
} from "@photo/shared";
import { addFeaturedInputSchema, setFeaturedInputSchema } from "@photo/shared";
import {
  CurrentUser,
  type RequestUser,
  SuperAdmin,
} from "../auth/current-user.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { FeaturedService } from "./featured.service.js";

/**
 * 精选权限（ADR 0008，2026-12-31 修订，JIANGLIUER-578）：
 * - 列表与单张加入：所有登录用户（普通租户限本租户照片，超管任意）；
 * - 全量替换/重排与移出：仅超管。
 */
@Controller("admin/featured")
export class FeaturedController {
  constructor(private readonly featuredService: FeaturedService) {}

  @Get()
  list(): Promise<FeaturedItem[]> {
    return this.featuredService.list();
  }

  /** 单张加入精选（幂等，追加到末尾）。 */
  @Post()
  add(
    @Body(new ZodValidationPipe(addFeaturedInputSchema)) body: AddFeaturedInput,
    @CurrentUser() user: RequestUser,
  ): Promise<FeaturedItem[]> {
    return this.featuredService.add(body.photoId, user);
  }

  /** 全量替换精选列表（顺序即传入顺序）。 */
  @SuperAdmin()
  @Put()
  set(
    @Body(new ZodValidationPipe(setFeaturedInputSchema))
    body: SetFeaturedInput,
  ): Promise<FeaturedItem[]> {
    return this.featuredService.set(body);
  }

  @SuperAdmin()
  @Delete(":photoId")
  async remove(@Param("photoId") photoId: string): Promise<void> {
    await this.featuredService.remove(photoId);
  }
}
