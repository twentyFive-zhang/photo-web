import { Module } from "@nestjs/common";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { InviteController } from "./invite.controller.js";
import { InviteService } from "./invite.service.js";
import { SessionService } from "./session.service.js";
import { UserController } from "./user.controller.js";
import { UserService } from "./user.service.js";

/**
 * 后台内置登录 + 多租户账号（ADR 0008）：
 * 会话（Redis）、登录/注册/改密/登出、邀请码、超管用户/租户管理。
 * AuthGuard 在 AppModule 里注册为全局 APP_GUARD（排在 ThrottlerGuard 之后）。
 */
@Module({
  controllers: [AuthController, InviteController, UserController],
  providers: [AuthService, InviteService, UserService, SessionService],
  exports: [AuthService, InviteService, SessionService, UserService],
})
export class AuthModule {}
