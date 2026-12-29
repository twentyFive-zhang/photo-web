import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Post,
  Query,
  Redirect,
} from "@nestjs/common";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ConfigService } from "@nestjs/config";
import type {
  BaiduConnectionStatus,
  BaiduDirectoryListing,
} from "@photo/shared";
import { Public, SuperAdmin } from "../auth/current-user.js";
import type { Env } from "../config/env.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { BaiduApiError, BaiduApiService } from "./baidu-api.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { BaiduCredentialService } from "./baidu-credential.service.js";
import { toBaiduDirectoryListing } from "./baidu-mapper.js";
import { baiduRootOf } from "./baidu-paths.js";

/** 百度 OAuth state 有效期：10 分钟。 */
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/** 百度网盘授权与浏览仅超管；OAuth 回调免登录（ADR 0008 免登录四接口之一）。 */
@SuperAdmin()
@Controller("admin/baidu")
export class BaiduController {
  /** 进程内待校验的 OAuth state → 签发时间（毫秒）。 */
  private readonly oauthStates = new Map<string, number>();

  constructor(
    private readonly baiduApi: BaiduApiService,
    private readonly credentials: BaiduCredentialService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** 浏览根：配置了 BAIDU_APP_NAME 时直接定位应用目录（/apps 虚拟根部分账号不可列）。 */
  private get browseRoot(): string {
    return baiduRootOf(this.config.get("BAIDU_APP_NAME", { infer: true }));
  }

  @Get("status")
  status(): Promise<BaiduConnectionStatus> {
    return this.credentials.getStatus();
  }

  /**
   * 302 到百度授权页；state 暂存进程内 Map 防 CSRF，10 分钟过期，callback 校验后即删。
   */
  @Get("authorize")
  @Redirect()
  async authorize(): Promise<{ url: string }> {
    if (!this.baiduApi.isAppConfigured()) {
      throw new BadRequestException("未配置百度应用（BAIDU_APP_KEY 等）");
    }
    const now = Date.now();
    this.deleteExpiredStates(now);
    const state = randomBytes(16).toString("hex");
    this.oauthStates.set(state, now);
    return { url: this.baiduApi.authorizeUrl(state) };
  }

  /** 授权回调：校验 state → 换 token → uinfo 验证 → 落库 → 回后台。 */
  @Public()
  @Get("callback")
  @Redirect()
  async callback(
    @Query("code") code?: string,
    @Query("state") state?: string,
  ): Promise<{ url: string }> {
    const adminUrl = this.config.get("ADMIN_URL", { infer: true });
    const now = Date.now();
    const issuedAt = state ? this.oauthStates.get(state) : undefined;
    if (state) {
      this.oauthStates.delete(state);
    }
    this.deleteExpiredStates(now);

    if (
      !code ||
      !state ||
      issuedAt === undefined ||
      now - issuedAt > OAUTH_STATE_TTL_MS
    ) {
      throw new BadRequestException("授权回调参数无效（state 校验失败）");
    }

    const token = await this.baiduApi.exchangeToken(code);
    await this.baiduApi.uinfo(token.access_token);
    await this.credentials.save(token, token.scope);
    return { url: adminUrl };
  }

  @Post("disconnect")
  async disconnect(): Promise<void> {
    await this.credentials.disconnect();
  }

  /** 浏览网盘目录（根路径限定 /apps）。目录在网盘侧不存在时返回空列表。 */
  @Get("files")
  async files(
    @Query("dir") dirParam?: string,
    @Query("page") pageParam?: string,
  ): Promise<BaiduDirectoryListing> {
    if (!(await this.credentials.isConnected())) {
      throw new ConflictException("尚未连接百度网盘，请先授权");
    }
    const dir = this.normalizeDir(dirParam);
    const page = Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1);
    let response: Awaited<ReturnType<typeof this.baiduApi.list>>;
    try {
      response = await this.credentials.withAccessToken((token) =>
        this.baiduApi.list(token, dir, page),
      );
    } catch (error) {
      // 目录尚未同步到网盘（如新建专辑还没推送过照片）→ 视为空目录
      if (error instanceof BaiduApiError && error.errno === -9) {
        return { dir, page, hasMore: false, entries: [] };
      }
      throw error;
    }
    return toBaiduDirectoryListing(dir, page, response);
  }

  /** 清理已过期的 OAuth state，避免未回调的授权请求在进程内累积。 */
  private deleteExpiredStates(now: number): void {
    for (const [state, issuedAt] of this.oauthStates) {
      if (now - issuedAt > OAUTH_STATE_TTL_MS) {
        this.oauthStates.delete(state);
      }
    }
  }

  /** 归一化浏览目录：空 → 浏览根；越出 /apps 一律拒到边界。 */
  private normalizeDir(raw?: string): string {
    const dir = raw?.trim();
    if (!dir || dir === "/" || dir === this.browseRoot) {
      return this.browseRoot;
    }
    if (!dir.startsWith(`${this.browseRoot}/`)) {
      throw new BadRequestException("只能浏览 /apps/ 目录下的文件");
    }
    return dir.replace(/\/+$/, "") || this.browseRoot;
  }
}
