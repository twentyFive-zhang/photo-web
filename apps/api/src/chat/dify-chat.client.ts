import { CHAT_BOT_TIMEOUT_MS } from "@photo/shared";

/** Dify Service API /chat-messages 请求参数（blocking 模式）。 */
export interface DifyChatSendInput {
  query: string;
  /** Dify user 字段：客服主体键（guest:<guestId> / user:<userId>）。 */
  user: string;
  conversationId?: string;
  inputs?: Record<string, string>;
}

export type DifyChatOutcome =
  | { ok: true; answer: string; conversationId: string | null }
  /** 400 且 code=conversation_completed：会话已结束/过期，调用方清映射后重开新会话。 */
  | { ok: false; code: "CONVERSATION_COMPLETED" }
  | {
      ok: false;
      code: "TIMEOUT" | "HTTP_ERROR" | "NETWORK_ERROR" | "INVALID_RESPONSE";
      status?: number;
      detail?: string;
    };

/** 最小 fetch 签名（测试注入 mock；默认全局 fetch）。 */
export type DifyFetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface DifyChatClientOptions {
  /** Service API 基地址（如 https://dify.jiangliuer.online/v1）。 */
  baseUrl: string;
  /** App 级 API key（app-…）。 */
  apiKey: string;
  timeoutMs?: number;
  /** 测试注入 fetch；默认全局 fetch。 */
  fetchFn?: DifyFetchFn;
}

const DETAIL_MAX_LENGTH = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snippet(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) {
    return undefined;
  }
  return value.length > DETAIL_MAX_LENGTH
    ? value.slice(0, DETAIL_MAX_LENGTH)
    : value;
}

/**
 * Dify Service API 客户端（JIANGLIUER-570）：POST {base}/chat-messages（response_mode=blocking），
 * 30s 超时（AbortController）；非 2xx / 超时 / 网络错误 / 响应非法返回结构化失败（不抛错）。
 */
export class DifyChatClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: DifyFetchFn;

  constructor(options: DifyChatClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? CHAT_BOT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  async sendChat(input: DifyChatSendInput): Promise<DifyChatOutcome> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(`${this.baseUrl}/chat-messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          inputs: input.inputs ?? {},
          query: input.query,
          user: input.user,
          response_mode: "blocking",
          ...(input.conversationId
            ? { conversation_id: input.conversationId }
            : {}),
        }),
        signal: controller.signal,
      });
      const text = await response.text();
      let data: unknown = null;
      if (text.length > 0) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      if (!response.ok) {
        if (
          response.status === 400 &&
          isRecord(data) &&
          data.code === "conversation_completed"
        ) {
          return { ok: false, code: "CONVERSATION_COMPLETED" };
        }
        return {
          ok: false,
          code: "HTTP_ERROR",
          status: response.status,
          detail: snippet(isRecord(data) ? data.message : text),
        };
      }
      if (!isRecord(data) || typeof data.answer !== "string") {
        return {
          ok: false,
          code: "INVALID_RESPONSE",
          status: response.status,
          detail: snippet(text),
        };
      }
      const conversationId =
        typeof data.conversation_id === "string" &&
        data.conversation_id.length > 0
          ? data.conversation_id
          : null;
      return { ok: true, answer: data.answer, conversationId };
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        return { ok: false, code: "TIMEOUT" };
      }
      return {
        ok: false,
        code: "NETWORK_ERROR",
        detail: snippet(error instanceof Error ? error.message : String(error)),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
