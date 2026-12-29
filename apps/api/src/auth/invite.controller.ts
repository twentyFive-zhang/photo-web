import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from "@nestjs/common";
import type { Invite } from "@photo/shared";
import { CurrentUser, type RequestUser } from "./current-user.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { InviteService } from "./invite.service.js";

/** 邀请码管理（ADR 0008）：任意已登录用户可生成/查看/撤销自己的；超管看/撤销全部。 */
@Controller("admin/invites")
export class InviteController {
  constructor(private readonly invites: InviteService) {}

  @Get()
  list(@CurrentUser() user: RequestUser): Promise<Invite[]> {
    return this.invites.list(user);
  }

  @Post()
  create(@CurrentUser() user: RequestUser): Promise<Invite> {
    return this.invites.create(user);
  }

  @Post(":id/revoke")
  @HttpCode(HttpStatus.OK)
  revoke(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<Invite> {
    return this.invites.revoke(user, id);
  }
}
