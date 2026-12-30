import type { Server as HttpServer, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ConfigService } from "@nestjs/config";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { HttpAdapterHost } from "@nestjs/core";
import {
  CHAT_CLOSE_FORBIDDEN,
  CHAT_CLOSE_UNAUTHORIZED,
  CHAT_HEARTBEAT_INTERVAL_MS,
  CHAT_WS_PATH,
  type ChatClientMessage,
  type ChatErrorCode,
  type ChatMessageView,
  type ChatRoom,
  type ChatSenderKind,
  type ChatServerMessage,
  chatClientMessageSchema,
  normalizeChatContent,
  validateChatContent,
} from "@photo/shared";
import { type RawData, WebSocket, WebSocketServer } from "ws";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { SessionService } from "../auth/session.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { PrismaService } from "../prisma/prisma.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ChatService } from "./chat.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ChatBotService } from "./chat-bot.service.js";
import { ChatRateLimiter } from "./chat-rate-limit.js";
import {
  authenticateChatWsUser,
  buildAllowedChatWsOrigins,
  isAllowedChatWsOrigin,
  resolveClientIp,
} from "./chat-ws-auth.js";

interface ChatMembership {
  room: ChatRoom;
  senderKind: ChatSenderKind;
  senderKey: string;
  senderName: string;
  /** 后台房间登录名（客服 chatflow 隐藏 input username）；公开房间无。 */
  username?: string;
  canModerate: boolean;
}

interface ClientState {
  ws: WebSocket;
  ip: string;
  cookieHeader: string | undefined;
  alive: boolean;
  membership?: ChatMembership;
  /** 单连接消息串行处理队列（保证 join/send 顺序）。 */
  queue: Promise<void>;
}

function rawDataToString(raw: RawData): string {
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    return Buffer.concat(raw).toString("utf8");
  }
  if (raw instanceof ArrayBuffer) {
    return Buffer.from(raw).toString("utf8");
  }
  return raw.toString("utf8");
}

/**
 * 聊天 WebSocket 接入（JIANGLIUER-567）：原生 ws 服务端挂到 HTTP server 的 upgrade，
 * 路径 /api/chat/ws（复用 /api/* 反代）。进程内维护房间在线态（小规模，不上 Redis pub/sub）。
 *
 * 协议（JSON，shared/chat.ts 定义）：
 * - 客户端：join / send / history / ping / pong；
 * - 服务端：welcome / msg / deleted / cleared / history / presence / ping / pong / error；
 * - 30s 心跳（服务端 ping，60s 未响应任何消息则 terminate）；
 * - 公开房间免鉴权（guestId + 昵称）；后台房间握手读 photo_sid cookie 走 WS 版 session 鉴权。
 */
@Injectable()
export class ChatGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ChatGateway.name);
  private readonly clients = new Map<WebSocket, ClientState>();
  private readonly rooms = new Map<ChatRoom, Set<ClientState>>();
  private readonly rateLimiter = new ChatRateLimiter();
  private readonly allowedOrigins: Set<string>;
  private readonly isProduction: boolean;
  private wss: WebSocketServer | undefined;
  private server: HttpServer | undefined;
  private upgradeHandler:
    | ((request: IncomingMessage, socket: Duplex, head: Buffer) => void)
    | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly chat: ChatService,
    private readonly chatBot: ChatBotService,
    private readonly sessions: SessionService,
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    const nodeEnv = config.get<string>("NODE_ENV", "development");
    this.isProduction = nodeEnv === "production";
    this.allowedOrigins = buildAllowedChatWsOrigins({
      siteUrl: config.get<string>("SITE_URL", "http://localhost:3000"),
      adminUrl: config.get<string>("ADMIN_URL", "http://localhost:5173/admin"),
      nodeEnv,
    });
  }

  onApplicationBootstrap(): void {
    const server =
      this.httpAdapterHost.httpAdapter.getHttpServer() as HttpServer;
    this.server = server;
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on("connection", (ws: WebSocket, request: IncomingMessage) => {
      this.handleConnection(ws, request);
    });
    this.upgradeHandler = (request, socket, head) => {
      this.handleUpgrade(request, socket, head);
    };
    server.on("upgrade", this.upgradeHandler);
    this.heartbeatTimer = setInterval(() => {
      this.heartbeatTick();
    }, CHAT_HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    if (this.server && this.upgradeHandler) {
      this.server.off("upgrade", this.upgradeHandler);
    }
    for (const state of this.clients.values()) {
      state.ws.terminate();
    }
    this.clients.clear();
    this.rooms.clear();
    this.wss?.close();
    this.wss = undefined;
  }

  private handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const pathname = parsePathname(request.url);
    if (pathname !== CHAT_WS_PATH) {
      socket.destroy();
      return;
    }
    if (!isAllowedChatWsOrigin(request.headers.origin, this.allowedOrigins)) {
      socket.write(
        "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      socket.destroy();
      return;
    }
    this.wss?.handleUpgrade(request, socket, head, (ws) => {
      this.wss?.emit("connection", ws, request);
    });
  }

  private handleConnection(ws: WebSocket, request: IncomingMessage): void {
    const state: ClientState = {
      ws,
      ip: resolveClientIp(
        {
          headers: request.headers,
          remoteAddress: request.socket.remoteAddress,
        },
        this.isProduction,
      ),
      cookieHeader: request.headers.cookie,
      alive: true,
      queue: Promise.resolve(),
    };
    this.clients.set(ws, state);
    ws.on("message", (raw: RawData) => {
      const text = rawDataToString(raw);
      state.queue = state.queue
        .then(() => this.handleRawMessage(state, text))
        .catch((error: unknown) => {
          this.logger.error(
            `聊天消息处理失败：${error instanceof Error ? error.message : String(error)}`,
          );
          this.sendError(state, "INTERNAL", "服务器内部错误，请稍后重试");
        });
    });
    ws.on("close", () => {
      this.handleClose(state);
    });
    ws.on("error", () => {
      // 连接级错误由 close 统一清理
    });
  }

  private async handleRawMessage(
    state: ClientState,
    text: string,
  ): Promise<void> {
    state.alive = true;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      this.sendError(state, "INVALID", "协议消息格式不正确");
      return;
    }
    const parsed = chatClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.sendError(
        state,
        "INVALID",
        parsed.error.issues[0]?.message ?? "协议消息格式不正确",
      );
      return;
    }
    const message = parsed.data;
    switch (message.type) {
      case "ping":
        this.send(state, {
          type: "pong",
          ...(message.t !== undefined ? { t: message.t } : {}),
        });
        return;
      case "pong":
        return;
      case "join":
        await this.handleJoin(state, message);
        return;
      case "send":
        await this.handleSend(state, message);
        return;
      case "history":
        await this.handleHistory(state, message);
        return;
    }
  }

  private async handleJoin(
    state: ClientState,
    message: Extract<ChatClientMessage, { type: "join" }>,
  ): Promise<void> {
    let membership: ChatMembership;
    if (message.room === "public") {
      if (!message.guestId || !message.nickname) {
        this.sendError(state, "INVALID", "访客加入需要 guestId 与昵称");
        return;
      }
      if (await this.chat.isGuestBanned(message.guestId)) {
        this.sendError(state, "BANNED", "你已被禁止访问聊天室");
        state.ws.close(CHAT_CLOSE_FORBIDDEN, "banned");
        return;
      }
      membership = {
        room: "public",
        senderKind: "guest",
        senderKey: message.guestId,
        senderName: message.nickname,
        canModerate: false,
      };
    } else {
      const auth = await authenticateChatWsUser(
        { headers: { cookie: state.cookieHeader } },
        this.sessions,
        this.prisma,
      );
      if (!auth.ok) {
        this.sendError(state, auth.code, auth.message);
        state.ws.close(
          auth.code === "UNAUTHORIZED"
            ? CHAT_CLOSE_UNAUTHORIZED
            : CHAT_CLOSE_FORBIDDEN,
          auth.code.toLowerCase(),
        );
        return;
      }
      membership = {
        room: "admin",
        senderKind: "user",
        senderKey: auth.user.id,
        senderName: auth.user.displayName,
        username: auth.user.username,
        canModerate: auth.user.role === "super_admin",
      };
    }

    const previousRoom = this.detachFromRoom(state);
    state.membership = membership;
    this.attachToRoom(state, membership.room);

    let catchup = false;
    let messages: ChatMessageView[] = [];
    let hasMore = false;
    if (message.lastMessageId) {
      const delta = await this.chat.catchup(
        membership.room,
        message.lastMessageId,
      );
      if (delta) {
        catchup = true;
        messages = delta;
      }
    }
    if (!catchup) {
      const page = await this.chat.getHistory(membership.room);
      messages = page.messages;
      hasMore = page.hasMore;
    }

    this.send(state, {
      type: "welcome",
      room: membership.room,
      senderKind: membership.senderKind,
      senderKey: membership.senderKey,
      senderName: membership.senderName,
      canModerate: membership.canModerate,
      online: this.roomOnline(membership.room),
      messages,
      hasMore,
      catchup,
    });
    if (previousRoom && previousRoom !== membership.room) {
      this.broadcastPresence(previousRoom);
    }
    this.broadcastPresence(membership.room);
  }

  private async handleSend(
    state: ClientState,
    message: Extract<ChatClientMessage, { type: "send" }>,
  ): Promise<void> {
    const membership = state.membership;
    if (!membership) {
      this.sendError(state, "NOT_JOINED", "请先加入房间");
      return;
    }
    const content = normalizeChatContent(message.content);
    const invalid = validateChatContent(content);
    if (invalid) {
      this.sendError(state, "INVALID", invalid);
      return;
    }
    if (await this.chat.hasBannedWord(content)) {
      this.sendError(state, "SENSITIVE", "消息包含敏感词，请修改后重试");
      return;
    }
    const rejection = this.rateLimiter.check({
      identityKey: `${membership.senderKind}:${membership.senderKey}`,
      ip: state.ip,
      content,
    });
    if (rejection) {
      this.sendError(state, rejection.code, rejection.message);
      return;
    }
    const saved = await this.chat.createMessage({
      room: membership.room,
      senderKind: membership.senderKind,
      guestId: membership.senderKind === "guest" ? membership.senderKey : null,
      userId: membership.senderKind === "user" ? membership.senderKey : null,
      senderName: membership.senderName,
      content,
    });
    const room = membership.room;
    this.broadcastToRoom(room, { type: "msg", message: saved });
    // 客服触发：异步 fire-and-forget，不阻塞 WS 发送；结果（回复或错误）回调到本轮连接。
    if (membership.senderKind === "guest" || membership.senderKind === "user") {
      void this.chatBot
        .handleTrigger(
          {
            room,
            senderKind: membership.senderKind,
            senderKey: membership.senderKey,
            senderName: membership.senderName,
            ...(membership.username ? { username: membership.username } : {}),
            ip: state.ip,
            content,
          },
          {
            onReply: (message) => {
              this.broadcastToRoom(room, { type: "msg", message });
            },
            onError: (code, message) => {
              this.sendError(state, code, message);
            },
          },
        )
        .catch((error: unknown) => {
          this.logger.error(
            `客服触发处理失败：${error instanceof Error ? error.message : String(error)}`,
          );
        });
    }
  }

  private async handleHistory(
    state: ClientState,
    message: Extract<ChatClientMessage, { type: "history" }>,
  ): Promise<void> {
    const membership = state.membership;
    if (!membership) {
      this.sendError(state, "NOT_JOINED", "请先加入房间");
      return;
    }
    const page = await this.chat.getHistory(membership.room, {
      ...(message.before ? { before: message.before } : {}),
      ...(message.limit !== undefined ? { limit: message.limit } : {}),
    });
    this.send(state, {
      type: "history",
      messages: page.messages,
      hasMore: page.hasMore,
      nextBefore: page.nextBefore,
    });
  }

  private handleClose(state: ClientState): void {
    const room = this.detachFromRoom(state);
    this.clients.delete(state.ws);
    if (room) {
      this.broadcastPresence(room);
    }
  }

  private detachFromRoom(state: ClientState): ChatRoom | null {
    const membership = state.membership;
    if (!membership) {
      return null;
    }
    state.membership = undefined;
    const members = this.rooms.get(membership.room);
    if (members) {
      members.delete(state);
      if (members.size === 0) {
        this.rooms.delete(membership.room);
      }
    }
    return membership.room;
  }

  private attachToRoom(state: ClientState, room: ChatRoom): void {
    let members = this.rooms.get(room);
    if (!members) {
      members = new Set();
      this.rooms.set(room, members);
    }
    members.add(state);
  }

  private roomOnline(room: ChatRoom): number {
    return this.rooms.get(room)?.size ?? 0;
  }

  private broadcastPresence(room: ChatRoom): void {
    this.broadcastToRoom(room, {
      type: "presence",
      room,
      online: this.roomOnline(room),
    });
  }

  /** 向房间内所有已加入连接广播协议消息。 */
  broadcastToRoom(room: ChatRoom, payload: ChatServerMessage): void {
    const members = this.rooms.get(room);
    if (!members) {
      return;
    }
    for (const state of members) {
      this.send(state, payload);
    }
  }

  /** 消息被删除/撤回后通知房间内在线客户端刷新为「已撤回」。 */
  broadcastDeleted(id: string, room: ChatRoom): void {
    this.broadcastToRoom(room, { type: "deleted", id });
  }

  /** 房间被清空后通知房间内在线客户端清空列表。 */
  broadcastCleared(room: ChatRoom): void {
    this.broadcastToRoom(room, { type: "cleared", room });
  }

  /** 封禁生效时立刻断开该访客在公开房间的在线连接。 */
  disconnectGuest(guestId: string): void {
    const members = this.rooms.get("public");
    if (!members) {
      return;
    }
    for (const state of [...members]) {
      const membership = state.membership;
      if (
        membership?.senderKind === "guest" &&
        membership.senderKey === guestId
      ) {
        this.sendError(state, "BANNED", "你已被禁止访问聊天室");
        state.ws.close(CHAT_CLOSE_FORBIDDEN, "banned");
      }
    }
  }

  /** 心跳 tick：上轮未收到任何消息的连接 terminate；其余发 ping 并等待下一轮。 */
  private heartbeatTick(): void {
    for (const state of [...this.clients.values()]) {
      if (!state.alive) {
        state.ws.terminate();
        continue;
      }
      state.alive = false;
      this.send(state, { type: "ping", t: Date.now() });
    }
  }

  private send(state: ClientState, payload: ChatServerMessage): void {
    if (state.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      state.ws.send(JSON.stringify(payload));
    } catch {
      // 连接正在关闭：忽略发送失败，由 close 清理
    }
  }

  private sendError(
    state: ClientState,
    code: ChatErrorCode,
    message: string,
  ): void {
    this.send(state, { type: "error", code, message });
  }
}

function parsePathname(url: string | undefined): string {
  if (!url) {
    return "";
  }
  const queryIndex = url.indexOf("?");
  return queryIndex === -1 ? url : url.slice(0, queryIndex);
}
