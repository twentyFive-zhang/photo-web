import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Res,
} from "@nestjs/common";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ConfigService } from "@nestjs/config";
import { Throttle } from "@nestjs/throttler";
import type {
  AuthUser,
  ChangePasswordInput,
  LoginInput,
  RegisterInput,
  UpdateProfileInput,
  VerifyInviteInput,
  VerifyInviteResult,
} from "@photo/shared";
import {
  changePasswordInputSchema,
  LOGIN_RATE_LIMIT,
  LOGIN_RATE_TTL_MS,
  loginInputSchema,
  registerInputSchema,
  SESSION_COOKIE_NAME,
  SESSION_TTL_DAYS,
  updateProfileInputSchema,
  verifyInviteInputSchema,
} from "@photo/shared";
import type { Response } from "express";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { AuthService } from "./auth.service.js";
import {
  AllowPendingPasswordChange,
  CurrentUser,
  Public,
  type RequestUser,
} from "./current-user.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { InviteService } from "./invite.service.js";

const SESSION_COOKIE_MAX_AGE_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;

@Controller("admin/auth")
export class AuthController {
  private readonly isProduction: boolean;

  constructor(
    private readonly authService: AuthService,
    private readonly inviteService: InviteService,
    config: ConfigService,
  ) {
    this.isProduction = config.get<string>("NODE_ENV") === "production";
  }

  private setSessionCookie(res: Response, sessionId: string): void {
    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      httpOnly: true,
      sameSite: "lax",
      secure: this.isProduction,
      maxAge: SESSION_COOKIE_MAX_AGE_MS,
      path: "/",
    });
  }

  private clearSessionCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "lax",
      secure: this.isProduction,
      path: "/",
    });
  }

  /** 登录（免登录白名单 1/4）：限速 5 次/分钟/IP。 */
  @Public()
  @Throttle({ default: { limit: LOGIN_RATE_LIMIT, ttl: LOGIN_RATE_TTL_MS } })
  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(
    @Body(new ZodValidationPipe(loginInputSchema)) body: LoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthUser> {
    const { user, sessionId } = await this.authService.login(body);
    this.setSessionCookie(res, sessionId);
    return user;
  }

  /** 邀请码校验（免登录白名单 2/4）：注册第一步。 */
  @Public()
  @Post("verify-invite")
  @HttpCode(HttpStatus.OK)
  verifyInvite(
    @Body(new ZodValidationPipe(verifyInviteInputSchema))
    body: VerifyInviteInput,
  ): Promise<VerifyInviteResult> {
    return this.inviteService.verify(body.code);
  }

  /** 邀请码注册（免登录白名单 3/4）：建独立租户+账号并自动登录。 */
  @Public()
  @Post("register")
  async register(
    @Body(new ZodValidationPipe(registerInputSchema)) body: RegisterInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthUser> {
    const { user, sessionId } = await this.authService.register(body);
    this.setSessionCookie(res, sessionId);
    return user;
  }

  @AllowPendingPasswordChange()
  @Get("me")
  me(@CurrentUser() user: RequestUser): AuthUser {
    return {
      id: user.id,
      username: user.username,
      nickname: user.nickname,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
      tenantId: user.tenantId,
      tenantName: user.tenantName,
    };
  }

  /** 修改本人昵称（空串 = 清除）；仅本人可改，首次改密前由守卫拦截 403。 */
  @Patch("profile")
  updateProfile(
    @CurrentUser() user: RequestUser,
    @Body(new ZodValidationPipe(updateProfileInputSchema))
    body: UpdateProfileInput,
  ): Promise<AuthUser> {
    return this.authService.updateProfile(user, body);
  }

  /** 修改密码（需旧密码）；改密后踢该账号其他 session，当前保留。 */
  @AllowPendingPasswordChange()
  @Post("change-password")
  @HttpCode(HttpStatus.OK)
  changePassword(
    @CurrentUser() user: RequestUser,
    @Body(new ZodValidationPipe(changePasswordInputSchema))
    body: ChangePasswordInput,
  ): Promise<AuthUser> {
    return this.authService.changePassword(user, body);
  }

  /** 登出：清 session 与 cookie。 */
  @AllowPendingPasswordChange()
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.authService.logout(user.sessionId);
    this.clearSessionCookie(res);
  }
}
