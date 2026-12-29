import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import type {
  DeleteUserInput,
  ResetPasswordInput,
  SetUserDisabledInput,
  UserSummary,
} from "@photo/shared";
import {
  deleteUserInputSchema,
  resetPasswordInputSchema,
  setUserDisabledInputSchema,
} from "@photo/shared";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { CurrentUser, type RequestUser, SuperAdmin } from "./current-user.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { UserService } from "./user.service.js";

/** 用户/租户管理（仅超管，ADR 0008）。 */
@SuperAdmin()
@Controller("admin/users")
export class UserController {
  constructor(private readonly users: UserService) {}

  @Get()
  list(): Promise<UserSummary[]> {
    return this.users.list();
  }

  /** 禁用/启用：禁用立即踢 session 且不可登录，数据保留。 */
  @Patch(":id")
  setDisabled(
    @CurrentUser() current: RequestUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(setUserDisabledInputSchema))
    body: SetUserDisabledInput,
  ): Promise<UserSummary> {
    return this.users.setDisabled(current, id, body);
  }

  /** 重置密码：超管设新密码（≥6），下次登录强制改密。 */
  @Post(":id/reset-password")
  @HttpCode(HttpStatus.OK)
  resetPassword(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(resetPasswordInputSchema))
    body: ResetPasswordInput,
  ): Promise<UserSummary> {
    return this.users.resetPassword(id, body);
  }

  /** 删除同户/租户（硬删 DB + 本地变体；二次确认输入用户名）。 */
  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentUser() current: RequestUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(deleteUserInputSchema))
    body: DeleteUserInput,
  ): Promise<void> {
    await this.users.remove(current, id, body);
  }
}
