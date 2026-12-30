import {
  CHAT_BOT_ADMIN_RATE_LIMIT_PER_MINUTE,
  CHAT_BOT_FRONT_IP_RATE_LIMIT_PER_MINUTE,
  CHAT_BOT_FRONT_RATE_LIMIT_PER_MINUTE,
  type ChatBotErrorCode,
  type ChatRoom,
} from "@photo/shared";

const MINUTE_MS = 60_000;

export interface ChatBotLimiterOptions {
  frontPerMinute?: number;
  adminPerMinute?: number;
  frontIpPerMinute?: number;
}

export interface ChatBotLimitInput {
  room: ChatRoom;
  /** 主体键：`guest:<guestId>` / `user:<userId>`。 */
  principalKey: string;
  ip: string;
}

export interface ChatBotLimitRejection {
  code: Extract<ChatBotErrorCode, "BOT_LIMITED">;
  message: string;
}

const FRONT_RATE_MESSAGE = "提问太频繁了，请稍后再试";
const FRONT_IP_RATE_MESSAGE = "当前网络提问太频繁，请稍后再试";

/**
 * 客服触发限流（内存态，单进程，JIANGLIUER-570）：
 * - 前台单访客 3 次/分；后台单用户 10 次/分（按主体滑动窗口）；
 * - 前台 per-IP 6 次/分（跨访客合计；后台不设 IP 限流）。
 * 两段式：check 只校验不占额度，通过全部校验（含并发锁）后由调用方 record；
 * 被拒请求不占额度。
 */
export class ChatBotLimiter {
  private readonly frontPerMinute: number;
  private readonly adminPerMinute: number;
  private readonly frontIpPerMinute: number;
  private readonly principals = new Map<string, number[]>();
  private readonly ips = new Map<string, number[]>();

  constructor(options: ChatBotLimiterOptions = {}) {
    this.frontPerMinute =
      options.frontPerMinute ?? CHAT_BOT_FRONT_RATE_LIMIT_PER_MINUTE;
    this.adminPerMinute =
      options.adminPerMinute ?? CHAT_BOT_ADMIN_RATE_LIMIT_PER_MINUTE;
    this.frontIpPerMinute =
      options.frontIpPerMinute ?? CHAT_BOT_FRONT_IP_RATE_LIMIT_PER_MINUTE;
  }

  check(
    input: ChatBotLimitInput,
    now = Date.now(),
  ): ChatBotLimitRejection | null {
    const principalLimit =
      input.room === "public" ? this.frontPerMinute : this.adminPerMinute;
    const principalTimestamps = pruneWindow(
      this.principals.get(principalKeyOf(input)) ?? [],
      now,
    );
    if (principalTimestamps.length >= principalLimit) {
      return { code: "BOT_LIMITED", message: FRONT_RATE_MESSAGE };
    }
    if (input.room === "public") {
      const ipTimestamps = pruneWindow(this.ips.get(input.ip) ?? [], now);
      if (ipTimestamps.length >= this.frontIpPerMinute) {
        return { code: "BOT_LIMITED", message: FRONT_IP_RATE_MESSAGE };
      }
    }
    return null;
  }

  /** 记录一次已被受理的触发（校验全部通过、即将调用 Dify 时调用）。 */
  record(input: ChatBotLimitInput, now = Date.now()): void {
    const key = principalKeyOf(input);
    this.principals.set(key, [
      ...pruneWindow(this.principals.get(key) ?? [], now),
      now,
    ]);
    if (input.room === "public") {
      this.ips.set(input.ip, [
        ...pruneWindow(this.ips.get(input.ip) ?? [], now),
        now,
      ]);
    }
    this.pruneIdle(now);
  }

  /** 清理窗口内已无记录的主体/IP 桶，避免长期运行后 Map 无限增长。 */
  private pruneIdle(now: number): void {
    if (this.principals.size < 1000 && this.ips.size < 1000) {
      return;
    }
    for (const [key, timestamps] of this.principals) {
      if (pruneWindow(timestamps, now).length === 0) {
        this.principals.delete(key);
      }
    }
    for (const [ip, timestamps] of this.ips) {
      if (pruneWindow(timestamps, now).length === 0) {
        this.ips.delete(ip);
      }
    }
  }
}

function principalKeyOf(input: ChatBotLimitInput): string {
  return `${input.room}:${input.principalKey}`;
}

function pruneWindow(timestamps: readonly number[], now: number): number[] {
  return timestamps.filter((at) => now - at < MINUTE_MS);
}
