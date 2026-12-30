import {
  CHAT_FATAL_CLOSE_CODES,
  CHAT_HEARTBEAT_INTERVAL_MS,
  CHAT_WS_PATH,
  type ChatRoom,
  type ChatServerMessage,
  chatServerMessageSchema,
} from "@photo/shared";

export type ChatClientStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "closed";

/** WebSocket 最小接口（真 WebSocket 满足；测试注入假实现）。 */
export interface ChatSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;

export interface ChatJoinPayload {
  room: ChatRoom;
  guestId?: string;
  nickname?: string;
}

export interface ChatClientOptions {
  /** WebSocket 完整地址（见 resolveChatWsUrl）。 */
  url: string;
  join: ChatJoinPayload;
  onEvent: (message: ChatServerMessage) => void;
  onStatus?: (status: ChatClientStatus) => void;
  /** 重连时带上的最后一条消息 id（断线补拉）；返回 null 则拉最新一页。 */
  getLastMessageId?: () => string | null;
  /** 测试/高级：注入 WebSocket 实现。 */
  createSocket?: (url: string) => ChatSocketLike;
  heartbeatIntervalMs?: number;
  reconnectBaseDelayMs?: number;
  maxReconnectDelayMs?: number;
  setTimeoutFn?: (handler: () => void, timeout: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

type SetTimeoutFn = (handler: () => void, timeout: number) => unknown;
type ClearTimeoutFn = (handle: unknown) => void;

const defaultSetTimeout: SetTimeoutFn = (handler, timeout) =>
  setTimeout(handler, timeout);
const defaultClearTimeout: ClearTimeoutFn = (handle) => {
  clearTimeout(handle as ReturnType<typeof setTimeout>);
};

/**
 * 聊天 WebSocket 客户端（框架无关）：
 * - 连接后发送 join（公开房间带 guestId + 昵称；后台房间靠同源 cookie，服务端读握手 cookie）；
 * - 30s 心跳（发 ping，服务端回 pong）；
 * - 断线指数退避重连（1s → 2s → … → 30s 封顶），重连 join 携带最后消息 id 做增量补拉；
 * - 鉴权失败/被封禁（4401/4403）不再重连。
 */
export class ChatClient {
  private readonly options: ChatClientOptions;
  private readonly heartbeatIntervalMs: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly setTimeoutFn: SetTimeoutFn;
  private readonly clearTimeoutFn: ClearTimeoutFn;
  private join: ChatJoinPayload;
  private socket: ChatSocketLike | null = null;
  private status: ChatClientStatus = "idle";
  private closedByUser = false;
  private attempt = 0;
  private reconnectTimer: unknown = null;
  private heartbeatTimer: unknown = null;

  constructor(options: ChatClientOptions) {
    this.options = options;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? CHAT_HEARTBEAT_INTERVAL_MS;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 1_000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 30_000;
    this.setTimeoutFn = options.setTimeoutFn ?? defaultSetTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn ?? defaultClearTimeout;
    this.join = options.join;
  }

  getStatus(): ChatClientStatus {
    return this.status;
  }

  /** 建立连接（重复调用幂等；显式 close 后需 reconnectWith 或新建实例）。 */
  connect(): void {
    if (this.closedByUser) {
      return;
    }
    if (
      this.socket &&
      (this.socket.readyState === SOCKET_CONNECTING ||
        this.socket.readyState === SOCKET_OPEN)
    ) {
      return;
    }
    this.clearReconnectTimer();
    this.openSocket();
  }

  /** 更新 join 参数（如改昵称）并立即重连（重置退避计数）。 */
  reconnectWith(partial: Partial<ChatJoinPayload>): void {
    this.join = { ...this.join, ...partial };
    this.attempt = 0;
    this.closedByUser = false;
    this.dropSocket();
    this.openSocket();
  }

  /** 发送消息；未连接返回 false。 */
  send(content: string): boolean {
    if (!this.isOpen()) {
      return false;
    }
    const clientId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : undefined;
    return this.sendRaw({
      type: "send",
      content,
      ...(clientId ? { clientId } : {}),
    });
  }

  /** 拉取 before 之前的更早一页历史；未连接返回 false。 */
  requestHistory(before?: string, limit?: number): boolean {
    if (!this.isOpen()) {
      return false;
    }
    return this.sendRaw({
      type: "history",
      ...(before ? { before } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
  }

  /** 发送任意协议 JSON（仅 OPEN 状态；失败返回 false）。 */
  sendRaw(payload: unknown): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      return false;
    }
    try {
      socket.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  isOpen(): boolean {
    return this.socket !== null && this.socket.readyState === SOCKET_OPEN;
  }

  /** 显式关闭：取消心跳与重连、关闭连接，不再自动重连。 */
  close(): void {
    this.closedByUser = true;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    this.detachAndCloseSocket("close");
    this.setStatus("closed");
  }

  private setStatus(status: ChatClientStatus): void {
    if (this.status === status) {
      return;
    }
    this.status = status;
    this.options.onStatus?.(status);
  }

  private openSocket(): void {
    this.setStatus(this.attempt > 0 ? "reconnecting" : "connecting");
    const create =
      this.options.createSocket ??
      ((url: string) => new WebSocket(url) as unknown as ChatSocketLike);
    let socket: ChatSocketLike;
    try {
      socket = create(this.options.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) {
        return;
      }
      this.attempt = 0;
      this.setStatus("connected");
      const lastMessageId = this.options.getLastMessageId?.() ?? null;
      this.sendRaw({
        type: "join",
        ...this.join,
        ...(lastMessageId ? { lastMessageId } : {}),
      });
      this.startHeartbeat(socket);
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket) {
        return;
      }
      this.handleMessage(event.data);
    };

    socket.onclose = (event) => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      this.stopHeartbeat();
      if (this.closedByUser) {
        this.setStatus("closed");
        return;
      }
      if (
        event.code !== undefined &&
        CHAT_FATAL_CLOSE_CODES.includes(event.code)
      ) {
        // 鉴权失败 / 被封禁：不再重连
        this.closedByUser = true;
        this.setStatus("closed");
        return;
      }
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // 连接级错误由 onclose 统一处理（重连或致命关闭）
    };
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== "string") {
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = chatServerMessageSchema.safeParse(json);
    if (!parsed.success) {
      return;
    }
    const message = parsed.data;
    if (message.type === "ping") {
      this.sendRaw({
        type: "pong",
        ...(message.t !== undefined ? { t: message.t } : {}),
      });
      return;
    }
    this.options.onEvent(message);
  }

  private startHeartbeat(socket: ChatSocketLike): void {
    this.stopHeartbeat();
    const tick = () => {
      if (this.socket !== socket || socket.readyState !== SOCKET_OPEN) {
        return;
      }
      this.sendRaw({ type: "ping", t: Date.now() });
      this.heartbeatTimer = this.setTimeoutFn(tick, this.heartbeatIntervalMs);
    };
    this.heartbeatTimer = this.setTimeoutFn(tick, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      this.clearTimeoutFn(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.attempt += 1;
    this.setStatus("reconnecting");
    const delay = Math.min(
      this.maxReconnectDelayMs,
      this.reconnectBaseDelayMs * 2 ** (this.attempt - 1),
    );
    this.clearReconnectTimer();
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = null;
      if (this.closedByUser) {
        return;
      }
      this.openSocket();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.clearTimeoutFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private dropSocket(): void {
    this.stopHeartbeat();
    this.clearReconnectTimer();
    this.detachAndCloseSocket("rejoin");
  }

  private detachAndCloseSocket(reason: string): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close(1000, reason);
    } catch {
      // 忽略关闭异常
    }
  }
}

/**
 * 由 apiBase 推导聊天 WS 地址：
 * - apiBase 为空 → 同源（wss/ws + location.host + /api/chat/ws）；
 * - apiBase 非空（如 http://localhost:3001）→ 替换协议为 ws/wss 并拼 /api/chat/ws；
 * - wsUrlOverride 优先（测试/特殊部署）。
 */
export function resolveChatWsUrl(
  apiBase: string,
  wsUrlOverride?: string,
): string {
  if (wsUrlOverride) {
    return wsUrlOverride;
  }
  const base = apiBase.trim().replace(/\/+$/, "");
  if (base) {
    try {
      const url = new URL(base);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.pathname = `${url.pathname.replace(/\/+$/, "")}${CHAT_WS_PATH}`;
      url.search = "";
      url.hash = "";
      return url.toString();
    } catch {
      // 非法 apiBase 退回同源推导
    }
  }
  if (typeof window === "undefined") {
    return CHAT_WS_PATH;
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}${CHAT_WS_PATH}`;
}
