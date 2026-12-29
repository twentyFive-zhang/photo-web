import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type {
  BatchDeletePhotosInput,
  Photo,
  SetPhotoTagsInput,
  UpdatePhotoInput,
} from "@photo/shared";
import {
  batchDeletePhotosInputSchema,
  setPhotoTagsInputSchema,
  updatePhotoInputSchema,
} from "@photo/shared";
import {
  CurrentUser,
  type RequestUser,
  SuperAdmin,
} from "../auth/current-user.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PhotoService } from "./photo.service.js";

@Controller("admin/photos")
export class PhotoController {
  constructor(private readonly photoService: PhotoService) {}

  /** 照片库列表（专辑编辑挑图弹窗/超管照片库用）；仅带 THUMB rendition，完整变体走 :id 详情。超管可用 tenantId 筛选。 */
  @Get()
  list(
    @CurrentUser() user: RequestUser,
    @Query("tenantId") tenantId?: string,
  ): Promise<Photo[]> {
    return this.photoService.list(user, tenantId);
  }

  @Get(":id")
  get(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<Photo> {
    return this.photoService.get(user, id);
  }

  @Patch(":id")
  update(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(updatePhotoInputSchema)) body: UpdatePhotoInput,
  ): Promise<Photo> {
    return this.photoService.update(user, id, body);
  }

  /** 从网盘重建展示变体（本地 thumb/display 丢失或损坏时的修复动作，ADR 0005；网盘相关仅超管）。 */
  @SuperAdmin()
  @Post(":id/rebuild-renditions")
  @HttpCode(HttpStatus.OK)
  rebuildRenditions(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<Photo> {
    return this.photoService.rebuildRenditions(user, id);
  }

  /** 删除照片 = 移除索引；网盘文件原地保留并回到待导入状态（ADR 0006）。 */
  @Delete(":id")
  async remove(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.photoService.remove(user, id);
  }

  @Put(":id/tags")
  setTags(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(setPhotoTagsInputSchema))
    body: SetPhotoTagsInput,
  ): Promise<Photo> {
    return this.photoService.setTags(user, id, body);
  }

  /** 本地上传到照片库（multipart，字段名 file）；不进任何专辑。 */
  @Post("upload")
  @UseInterceptors(FileInterceptor("file"))
  upload(
    @CurrentUser() user: RequestUser,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<Photo> {
    if (!file) {
      throw new BadRequestException("缺少文件字段 file");
    }
    return this.photoService.upload(user, file);
  }

  @Post("batch-delete")
  @HttpCode(HttpStatus.OK)
  batchDelete(
    @CurrentUser() user: RequestUser,
    @Body(new ZodValidationPipe(batchDeletePhotosInputSchema))
    body: BatchDeletePhotosInput,
  ): Promise<{ deleted: number }> {
    return this.photoService
      .batchDelete(user, body.photoIds)
      .then((deleted) => ({ deleted }));
  }
}
