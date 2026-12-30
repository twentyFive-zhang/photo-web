import {
  CHAT_DUPLICATE_WINDOW_MS,
  CHAT_MAX_MESSAGES_PER_IP_PER_MINUTE,
  CHAT_MAX_MESSAGES_PER_MINUTE,
  CHAT_MIN_SEND_INTERVAL_MS,
  type ChatErrorCode,
} from "@photo/shared";

const MINUTE_MS = 60_000;

export interface ChatRateLimiterOptions {
  minIntervalMs?: number;
  perMinute?: number;
  perIpPerMinute?: number;
  duplicateWindowMs?: number;
}

export interface ChatRateLimitInput {
  /** 发送者身份键：`guest:<guestId>` / `user:<userId>`（访客限速与后台用户一致）。 */
  identityKey: string;
  ip: string;
  content: string;
}

export interface ChatRateLimitRejection {
  code: Extract<ChatErrorCode, "RATE_LIMITED" | "DUPLICATE">;
  message: string;
}

interface IdentityBucket {
  lastAt: number;
  timestamps: number[];
  lastContent: string | null;
  lastContentAt: number;
}

/**
 * 聊天发送防滥用限速器（内存态，单进程）：
 * - 单身份 1 条/秒且 20 条/分（身份 = 访客 guestId / 后台 userId）；
 * - 单 IP 60 条/分（跨身份合计）；
 * - 重复内容拦截：同一身份在窗口内再次发送相同正文拒绝。
 * 校验通过时才记录本次发送；被拒请求不占额度（重复内容拦截自带节流）。
 */
export class ChatRateLimiter {
  private readonly minIntervalMs: number;
  private readonly perMinute: number;
  private readonly perIpPerMinute: number;
  private readonly duplicateWindowMs: number;
  private readonly identities = new Map<string, IdentityBucket>();
  private readonly ips = new Map<string, number[]>();

  constructor(options: ChatRateLimiterOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? CHAT_MIN_SEND_INTERVAL_MS;
    this.perMinute = options.perMinute ?? CHAT_MAX_MESSAGES_PER_MINUTE;
    this.perIpPerMinute =
      options.perIpPerMinute ?? CHAT_MAX_MESSAGES_PER_IP_PER_MINUTE;
    this.duplicateWindowMs =
      options.duplicateWindowMs ?? CHAT_DUPLICATE_WINDOW_MS;
  }

  check(
    input: ChatRateLimitInput,
    now = Date.now(),
  ): ChatRateLimitRejection | null {
    const bucket = this.identities.get(input.identityKey);
    const identityTimestamps = pruneWindow(bucket?.timestamps ?? [], now);
    const ipTimestamps = pruneWindow(this.ips.get(input.ip) ?? [], now);

    if (bucket && now - bucket.lastAt < this.minIntervalMs) {
      return {
        code: "RATE_LIMITED",
        message: "发送太快了，请间隔 1 秒后再发送",
      };
    }
    if (identityTimestamps.length >= this.perMinute) {
      return { code: "RATE_LIMITED", message: "发送过于频繁，请稍后再试" };
    }
    if (ipTimestamps.length >= this.perIpPerMinute) {
      return { code: "RATE_LIMITED", message: "发送过于频繁，请稍后再试" };
    }
    if (
      bucket &&
      bucket.lastContent === input.content &&
      now - bucket.lastContentAt < this.duplicateWindowMs
    ) {
      return { code: "DUPLICATE", message: "请勿重复发送相同内容" };
    }

    const nextBucket: IdentityBucket = bucket ?? {
      lastAt: now,
      timestamps: [],
      lastContent: null,
      lastContentAt: 0,
    };
    nextBucket.lastAt = now;
    nextBucket.timestamps = [...identityTimestamps, now];
    nextBucket.lastContent = input.content;
    nextBucket.lastContentAt = now;
    this.identities.set(input.identityKey, nextBucket);
    this.ips.set(input.ip, [...ipTimestamps, now]);
    this.pruneIdle(now);
    return null;
  }

  /** 清理窗口内已无任何记录的身份/IP 桶，避免长期运行后 Map 无限增长。 */
  private pruneIdle(now: number): void {
    if (this.identities.size < 1000 && this.ips.size < 1000) {
      return;
    }
    for (const [key, bucket] of this.identities) {
      const newest = bucket.timestamps.at(-1) ?? bucket.lastAt;
      if (now - newest >= this.duplicateWindowMs) {
        this.identities.delete(key);
      }
    }
    for (const [ip, timestamps] of this.ips) {
      if (pruneWindow(timestamps, now).length === 0) {
        this.ips.delete(ip);
      }
    }
  }
}

function pruneWindow(timestamps: readonly number[], now: number): number[] {
  return timestamps.filter((at) => now - at < MINUTE_MS);
}
