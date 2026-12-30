import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Put,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type {
  DeleteSocialQrInput,
  SiteSetting,
  SocialQrUploadResult,
  UpdateSiteSettingInput,
} from "@photo/shared";
import {
  deleteSocialQrInputSchema,
  updateSiteSettingInputSchema,
} from "@photo/shared";
import { SuperAdmin } from "../auth/current-user.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { SettingsService } from "./settings.service.js";

const QR_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

/** 站点设置仅超管（ADR 0008：租户导航隐藏站点设置，后端角色拦截）。 */
@SuperAdmin()
@Controller("admin/settings")
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  get(): Promise<SiteSetting> {
    return this.settingsService.get();
  }

  @Put()
  update(
    @Body(new ZodValidationPipe(updateSiteSettingInputSchema))
    body: UpdateSiteSettingInput,
  ): Promise<SiteSetting> {
    return this.settingsService.update(body);
  }

  /** 上传微信二维码（multipart，字段 file；PNG/JPEG/WebP）。 */
  @Put("qr")
  @UseInterceptors(FileInterceptor("file"))
  updateQr(@UploadedFile() file?: Express.Multer.File): Promise<SiteSetting> {
    if (!file || !QR_MIME.has(file.mimetype)) {
      throw new BadRequestException("缺少文件字段 file 或类型不支持");
    }
    return this.settingsService.updateQr(file);
  }

  /**
   * 上传社交平台二维码（JIANGLIUER-558，multipart，字段 file；PNG/JPEG/WebP）。
   * 只返回 storage key，保存 socialLinks 时持久化到对应行。
   */
  @Put("social-qr")
  @UseInterceptors(FileInterceptor("file"))
  uploadSocialQr(
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<SocialQrUploadResult> {
    if (!file || !QR_MIME.has(file.mimetype)) {
      throw new BadRequestException("缺少文件字段 file 或类型不支持");
    }
    return this.settingsService.uploadSocialQr(file);
  }

  /**
   * 清理未保存引用的平台二维码对象（孤儿清理）：替换/移除/离开页面时前端调用；
   * 已被已保存 socialLinks 引用的 key 不删除。
   */
  @Delete("social-qr")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSocialQr(
    @Body(new ZodValidationPipe(deleteSocialQrInputSchema))
    body: DeleteSocialQrInput,
  ): Promise<void> {
    await this.settingsService.deleteSocialQr(body.qrKey);
  }
}
