import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import type {
  AddAlbumPhotosInput,
  Album,
  AlbumPhoto,
  CreateAlbumInput,
  RemoveAlbumPhotosInput,
  ReorderPhotosInput,
  UpdateAlbumInput,
} from "@photo/shared";
import {
  addAlbumPhotosInputSchema,
  createAlbumInputSchema,
  removeAlbumPhotosInputSchema,
  reorderPhotosInputSchema,
  updateAlbumInputSchema,
} from "@photo/shared";
import { CurrentUser, type RequestUser } from "../auth/current-user.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { AlbumService } from "./album.service.js";

@Controller("admin/albums")
export class AlbumController {
  constructor(private readonly albumService: AlbumService) {}

  @Get()
  list(@CurrentUser() user: RequestUser): Promise<Album[]> {
    return this.albumService.list(user);
  }

  @Post()
  create(
    @CurrentUser() user: RequestUser,
    @Body(new ZodValidationPipe(createAlbumInputSchema)) body: CreateAlbumInput,
  ): Promise<Album> {
    return this.albumService.create(user, body);
  }

  @Get(":id")
  get(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<Album> {
    return this.albumService.get(user, id);
  }

  @Patch(":id")
  update(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(updateAlbumInputSchema)) body: UpdateAlbumInput,
  ): Promise<Album> {
    return this.albumService.update(user, id, body);
  }

  /** 删除专辑 = 站内下架：成员关系级联，照片保留在照片库，网盘零调用。 */
  @Delete(":id")
  async remove(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.albumService.remove(user, id);
  }

  /** 轮换分享 token，旧链接立即失效。 */
  @Post(":id/share-token")
  rotateShareToken(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<Album> {
    return this.albumService.rotateShareToken(user, id);
  }

  @Get(":id/photos")
  getPhotos(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<AlbumPhoto[]> {
    return this.albumService.getPhotos(user, id);
  }

  /** 挑图入专辑（追加到末尾）。 */
  @Post(":id/photos")
  addPhotos(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(addAlbumPhotosInputSchema))
    body: AddAlbumPhotosInput,
  ): Promise<void> {
    return this.albumService.addPhotos(user, id, body);
  }

  /** 移出成员（照片保留在照片库）。 */
  @Post(":id/photos/remove")
  removePhotos(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(removeAlbumPhotosInputSchema))
    body: RemoveAlbumPhotosInput,
  ): Promise<void> {
    return this.albumService.removePhotos(user, id, body);
  }

  @Post(":id/photos/reorder")
  reorderPhotos(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(reorderPhotosInputSchema))
    body: ReorderPhotosInput,
  ): Promise<void> {
    return this.albumService.reorderPhotos(user, id, body);
  }
}
