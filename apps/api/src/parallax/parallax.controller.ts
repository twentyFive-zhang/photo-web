import { Controller, HttpCode, HttpStatus, Param, Post } from "@nestjs/common";
import type { PhotoDepth } from "@photo/shared";
import {
  CurrentUser,
  type RequestUser,
  SuperAdmin,
} from "../auth/current-user.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ParallaxService } from "./parallax.service.js";

/** 深度图预计算管理接口（对齐 PhotoController 的 rebuild-renditions 位置与写法）。 */
@Controller("admin/photos")
export class ParallaxController {
  constructor(private readonly parallaxService: ParallaxService) {}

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
