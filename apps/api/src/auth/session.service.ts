import { randomBytes } from "node:crypto";
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ConfigService } from "@nestjs/config";
import {
  SESSION_REDIS_PREFIX,
  SESSION_TTL_DAYS,
  SESSION_USER_SET_PREFIX,
} from "@photo/shared";
import { Redis } from "ioredis";

const SESSION_TTL_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60;

export interface SessionData {
  userId: string;
  createdAt: string;
}

/**
 * 会话存储（ADR 0008）：cookie `photo_sid` 只放随机 sid，
 * 会话本体存 Redis `photo:sess:<sid>`（7 天过期）；另有
 * `photo:user_sess:<userId>` 集合索引该用户全部 sid，用于改密踢其他
 * session / 禁用 / 重置密码 / 删除时按用户批量销毁。
 */
@Injectable()
export class SessionService implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    const url = config.get<string>("REDIS_URL", "redis://localhost:6379");
    this.redis = new Redis(url, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
    });
    // 连接错误不 crash 进程（登录/校验会以 500/401 暴露），避免后台重连日志噪声
    this.redis.on("error", () => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }

  /** 新建会话，返回随机 sid。 */
  async create(userId: string): Promise<string> {
    const sid = randomBytes(32).toString("base64url");
    const data: SessionData = {
      userId,
      createdAt: new Date().toISOString(),
    };
    const userSetKey = `${SESSION_USER_SET_PREFIX}${userId}`;
    await this.redis
      .multi()
      .set(
        `${SESSION_REDIS_PREFIX}${sid}`,
        JSON.stringify(data),
        "EX",
        SESSION_TTL_SECONDS,
      )
      .sadd(userSetKey, sid)
      .expire(userSetKey, SESSION_TTL_SECONDS)
      .exec();
    return sid;
  }

  /** 读会话；不存在 / 内容损坏返回 null。 */
  async get(sid: string): Promise<SessionData | null> {
    const raw = await this.redis.get(`${SESSION_REDIS_PREFIX}${sid}`);
    if (!raw) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<SessionData>;
      return typeof parsed.userId === "string"
        ? {
            userId: parsed.userId,
            createdAt: parsed.createdAt ?? "",
          }
        : null;
    } catch {
      return null;
    }
  }

  /** 销毁单个会话（登出 / 失效会话清理）。 */
  async destroy(sid: string): Promise<void> {
    const data = await this.get(sid);
    const pipeline = this.redis.multi();
    pipeline.del(`${SESSION_REDIS_PREFIX}${sid}`);
    if (data) {
      pipeline.srem(`${SESSION_USER_SET_PREFIX}${data.userId}`, sid);
    }
    await pipeline.exec();
  }

  /**
   * 销毁某用户的全部会话（可保留一个 sid，如改密时保留当前）。
   * 返回实际销毁数量。
   */
  async destroyUserSessions(
    userId: string,
    exceptSid?: string,
  ): Promise<number> {
    const userSetKey = `${SESSION_USER_SET_PREFIX}${userId}`;
    const sids = await this.redis.smembers(userSetKey);
    const targets = sids.filter((sid) => sid !== exceptSid);
    if (targets.length > 0) {
      const pipeline = this.redis.multi();
      for (const sid of targets) {
        pipeline.del(`${SESSION_REDIS_PREFIX}${sid}`);
        pipeline.srem(userSetKey, sid);
      }
      await pipeline.exec();
    }
    // 已过期但滞留在集合里的 sid 顺手清掉（不存在的 exceptSid 不留在集合）
    if (exceptSid && !sids.includes(exceptSid)) {
      await this.redis.srem(userSetKey, exceptSid);
    }
    return targets.length;
  }
}
