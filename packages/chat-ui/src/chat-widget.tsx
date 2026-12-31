"use client";

import {
  CHAT_BOT_MENTION,
  CHAT_BOT_NAME,
  CHAT_BOT_TYPING_TIMEOUT_MS,
  CHAT_MESSAGE_MAX_LENGTH,
  CHAT_ROOM_LABELS,
  type ChatMessageView,
  type ChatRoom,
  type ChatServerMessage,
  chatNicknameSchema,
  isChatBotErrorCode,
  validateChatContentInput,
} from "@photo/shared";
import { Bot, MessageCircle, Pencil, Send, X } from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ChatClient,
  type ChatClientStatus,
  type ChatJoinPayload,
  type ChatSocketLike,
  resolveChatWsUrl,
} from "./chat-client";
import {
  buildChatItems,
  type ChatSelfIdentity,
  formatChatTime,
  isOwnMessage,
  mergeChatMessages,
  shouldStartBotTyping,
} from "./chat-items";
import { generateGuestId, resolveGuestIdentity } from "./guest-identity";
import {
  CHAT_DRAWER_HEIGHT,
  CHAT_MOBILE_MEDIA_QUERY,
  lockChatBackgroundScroll,
} from "./mobile-drawer";
import { Bubble } from "./ui/bubble";
import { Button } from "./ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "./ui/input-group";
import { Marker } from "./ui/marker";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageMeta,
} from "./ui/message";
import { MessageScroller } from "./ui/message-scroller";
import { cn } from "./ui/utils";

const GUEST_ID_STORAGE_KEY = "photo:chat:guest-id";
const GUEST_NICKNAME_STORAGE_KEY = "photo:chat:nickname";

/**
 * 聊天身份：
 * - guest：公开房间匿名访客（组件内部维护 localStorage guestId + 昵称，首次打开输入昵称）；
 * - user：后台房间已登录用户（由宿主传入当前账号；WS 鉴权靠同源 photo_sid cookie）。
 */
export type ChatWidgetIdentity =
  | { kind: "guest" }
  | {
      kind: "user";
      userId: string;
      displayName: string;
      canModerate?: boolean;
    };

export interface ChatWidgetProps {
  room: ChatRoom;
  identity?: ChatWidgetIdentity;
  /** API 基地址（如 http://localhost:3001 或 "" 同源）；WebSocket 地址由它推导。 */
  apiBase?: string;
  position?: "bottom-right" | "bottom-left";
  title?: string;
  className?: string;
  /**
   * 根容器在默认贴底（20px）之上再抬高的像素数，供宿主在下方竖排其他悬浮球时让位（如后台给
   * Dify 气泡让位）。聊天面板最大高度同步扣除该偏移，保证小屏顶部不出屏。
   */
  bottomOffset?: number;
  /** 高级覆盖：直接指定 WS 地址（默认由 apiBase 推导）。 */
  wsUrl?: string;
  /** 测试：注入 WebSocket 构造器。 */
  createSocket?: (url: string) => ChatSocketLike;
}

function persistGuestIdentity(guestId: string | null, nickname: string): void {
  try {
    if (guestId) {
      window.localStorage.setItem(GUEST_ID_STORAGE_KEY, guestId);
    }
    window.localStorage.setItem(GUEST_NICKNAME_STORAGE_KEY, nickname);
  } catch {
    // 隐私模式/存储不可用：本页内仍可聊天，只是刷新后需重填昵称
  }
}

/**
 * 聊天悬浮组件（Dify 同款气泡 + 面板）：
 * 头部标题 + 在线人数（+ 访客改昵称）→ 消息列表（日期/已撤回 Marker，自己的靠右、别人靠左）
 * → 底部输入框。面板收起时收到新消息显示未读角标。样式自包含（neutral 色阶，z-40 低于 dialog）。
 */
export function ChatWidget({
  room,
  identity,
  apiBase = "",
  position = "bottom-right",
  title,
  className,
  bottomOffset = 0,
  wsUrl,
  createSocket,
}: ChatWidgetProps) {
  const identityKind = identity?.kind ?? "guest";
  const identityUserId = identity?.kind === "user" ? identity.userId : null;
  const identityDisplayName =
    identity?.kind === "user" ? identity.displayName : null;

  const [hydrated, setHydrated] = useState(false);
  const [open, setOpen] = useState(false);
  /** 移动端（≤640px）面板改底部 drawer；SSR/首帧按桌面渲染，客户端挂载后按 matchMedia 更新。 */
  const [isMobile, setIsMobile] = useState(false);
  const [status, setStatus] = useState<ChatClientStatus>("idle");
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [online, setOnline] = useState(0);
  const [self, setSelf] = useState<ChatSelfIdentity | null>(null);
  const [serverName, setServerName] = useState<string | null>(null);
  const [canModerate, setCanModerate] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unread, setUnread] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [clearedNotice, setClearedNotice] = useState(false);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [guestId, setGuestId] = useState<string | null>(null);
  const [nickname, setNickname] = useState<string | null>(null);
  const [nicknameInput, setNicknameInput] = useState("");
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [editingNickname, setEditingNickname] = useState(false);
  const [draft, setDraft] = useState("");
  const [reconnectNonce, setReconnectNonce] = useState(0);
  /** 触发者本地「客服正在输入…」占位（不广播；收到 bot 消息/error/35s 超时消失）。 */
  const [botTyping, setBotTyping] = useState(false);
  /** 客服相关错误码（BOT_*）以 toast 展示。 */
  const [botToast, setBotToast] = useState<string | null>(null);

  const clientRef = useRef<ChatClient | null>(null);
  const openRef = useRef(false);
  const selfRef = useRef<ChatSelfIdentity | null>(null);
  const messagesRef = useRef<ChatMessageView[]>([]);
  const hasMoreRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const lastMessageIdRef = useRef<string | null>(null);
  const nicknameRef = useRef<string | null>(null);
  const joinedNicknameRef = useRef<string | null>(null);
  const botTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const botToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftRef = useRef<HTMLTextAreaElement | null>(null);

  const heading = title ?? CHAT_ROOM_LABELS[room];
  const isGuest = identityKind === "guest";
  const isUser = identityKind === "user";

  useEffect(() => {
    openRef.current = open;
    if (open) {
      setUnread(0);
    }
  }, [open]);

  // 移动端断点订阅（与 Dify embed 的 window.innerWidth <= 640 一致，JIANGLIUER-579）。
  useEffect(() => {
    const media = window.matchMedia(CHAT_MOBILE_MEDIA_QUERY);
    const sync = () => setIsMobile(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const mobileDrawerOpen = isMobile && open;

  // 移动端抽屉打开时锁背景滚动，关闭/卸载恢复原值（JIANGLIUER-579）。
  useEffect(() => {
    if (!mobileDrawerOpen) {
      return;
    }
    return lockChatBackgroundScroll(document.documentElement, document.body);
  }, [mobileDrawerOpen]);

  // 移动端抽屉按 Esc 关闭（JIANGLIUER-579）。
  useEffect(() => {
    if (!mobileDrawerOpen) {
      return;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileDrawerOpen]);

  // 访客模式：从 localStorage 恢复 guestId / 昵称；用户模式无需恢复。
  useEffect(() => {
    if (!isGuest) {
      setHydrated(true);
      return;
    }
    try {
      const storedId = window.localStorage.getItem(GUEST_ID_STORAGE_KEY);
      const storedNickname = window.localStorage.getItem(
        GUEST_NICKNAME_STORAGE_KEY,
      );
      const resolved = resolveGuestIdentity(storedId, storedNickname);
      if (resolved.clearStoredNickname) {
        window.localStorage.removeItem(GUEST_NICKNAME_STORAGE_KEY);
      }
      if (resolved.generatedGuestId !== null && resolved.nickname !== null) {
        // 只有昵称、guestId 缺失/非法：补齐新 guestId 并写回，避免卡死
        persistGuestIdentity(resolved.generatedGuestId, resolved.nickname);
      }
      setGuestId(resolved.guestId);
      setNickname(resolved.nickname);
    } catch {
      // localStorage 不可用：按首次访客处理
    }
    setHydrated(true);
  }, [isGuest]);

  // 昵称镜像到 ref：连接 effect 只在需要重建连接时运行，不在改昵称时重置会话。
  useEffect(() => {
    nicknameRef.current = nickname;
  }, [nickname]);

  const commitMessages = useCallback((next: ChatMessageView[]) => {
    messagesRef.current = next;
    setMessages(next);
  }, []);

  const clearBotTyping = useCallback(() => {
    if (botTypingTimerRef.current !== null) {
      clearTimeout(botTypingTimerRef.current);
      botTypingTimerRef.current = null;
    }
    setBotTyping(false);
  }, []);

  const startBotTyping = useCallback(() => {
    setBotTyping(true);
    if (botTypingTimerRef.current !== null) {
      clearTimeout(botTypingTimerRef.current);
    }
    botTypingTimerRef.current = setTimeout(() => {
      botTypingTimerRef.current = null;
      setBotTyping(false);
    }, CHAT_BOT_TYPING_TIMEOUT_MS);
  }, []);

  const showBotToast = useCallback((text: string) => {
    setBotToast(text);
    if (botToastTimerRef.current !== null) {
      clearTimeout(botToastTimerRef.current);
    }
    botToastTimerRef.current = setTimeout(() => {
      botToastTimerRef.current = null;
      setBotToast(null);
    }, 4_000);
  }, []);

  useEffect(() => {
    return () => {
      if (botTypingTimerRef.current !== null) {
        clearTimeout(botTypingTimerRef.current);
      }
      if (botToastTimerRef.current !== null) {
        clearTimeout(botToastTimerRef.current);
      }
    };
  }, []);

  const handleServerEvent = useCallback(
    (event: ChatServerMessage) => {
      switch (event.type) {
        case "welcome": {
          setOnline(event.online);
          clearBotTyping();
          const nextSelf: ChatSelfIdentity = {
            senderKind: event.senderKind,
            senderKey: event.senderKey,
          };
          selfRef.current = nextSelf;
          setSelf(nextSelf);
          setServerName(event.senderName);
          setCanModerate(event.canModerate);
          setFatalError(null);
          setErrorText(null);
          setClearedNotice(false);
          let nextMessages: ChatMessageView[];
          if (event.catchup) {
            nextMessages = mergeChatMessages(
              messagesRef.current,
              event.messages,
            );
          } else {
            nextMessages = [...event.messages];
            hasMoreRef.current = event.hasMore;
            setHasMore(event.hasMore);
            loadingMoreRef.current = false;
            setLoadingMore(false);
          }
          commitMessages(nextMessages);
          lastMessageIdRef.current = nextMessages.at(-1)?.id ?? null;
          break;
        }
        case "msg": {
          const message = event.message;
          commitMessages(mergeChatMessages(messagesRef.current, [message]));
          lastMessageIdRef.current = message.id;
          setClearedNotice(false);
          if (message.senderKind === "bot") {
            clearBotTyping();
          } else if (shouldStartBotTyping(message, selfRef.current)) {
            startBotTyping();
          }
          if (!openRef.current && !isOwnMessage(message, selfRef.current)) {
            setUnread((count) => count + 1);
          }
          break;
        }
        case "deleted": {
          commitMessages(
            messagesRef.current.map((item) =>
              item.id === event.id
                ? { ...item, deleted: true, content: "" }
                : item,
            ),
          );
          break;
        }
        case "cleared": {
          commitMessages([]);
          clearBotTyping();
          setClearedNotice(true);
          hasMoreRef.current = false;
          setHasMore(false);
          loadingMoreRef.current = false;
          setLoadingMore(false);
          lastMessageIdRef.current = null;
          break;
        }
        case "history": {
          commitMessages(
            mergeChatMessages(event.messages, messagesRef.current),
          );
          hasMoreRef.current = event.hasMore;
          setHasMore(event.hasMore);
          loadingMoreRef.current = false;
          setLoadingMore(false);
          break;
        }
        case "presence": {
          if (event.room === room) {
            setOnline(event.online);
          }
          break;
        }
        case "error": {
          clearBotTyping();
          if (isChatBotErrorCode(event.code)) {
            // 客服相关错误（BOT_*）只对触发者以 toast 展示，不常驻输入区。
            showBotToast(event.message);
            break;
          }
          setErrorText(event.message);
          if (
            event.code === "BANNED" ||
            event.code === "UNAUTHORIZED" ||
            event.code === "FORBIDDEN"
          ) {
            setFatalError(event.message);
          }
          break;
        }
        default:
          break;
      }
    },
    [commitMessages, room, clearBotTyping, startBotTyping, showBotToast],
  );

  // reconnectNonce 参与 key：点击「重新连接」时变化以重建客户端。
  // 访客昵称不参与 key：改昵称只走 reconnectWith 增量重连，不重置当前会话与消息列表。
  const joinKey = isUser
    ? `user:${identityUserId ?? ""}:${room}:${reconnectNonce}`
    : guestId && nickname
      ? `guest:${guestId}:${room}:${reconnectNonce}`
      : null;

  // 建立 / 重建 WS 连接（身份、房间、连接参数或重试点击变化时）。
  useEffect(() => {
    if (!hydrated || joinKey === null) {
      return;
    }
    const currentNickname = nicknameRef.current;
    let join: ChatJoinPayload;
    let selfIdentity: ChatSelfIdentity;
    if (isUser && identityUserId !== null) {
      join = { room };
      selfIdentity = { senderKind: "user", senderKey: identityUserId };
      setServerName(identityDisplayName ?? identityUserId);
    } else if (guestId && currentNickname) {
      join = { room, guestId, nickname: currentNickname };
      selfIdentity = { senderKind: "guest", senderKey: guestId };
      setServerName(currentNickname);
      joinedNicknameRef.current = currentNickname;
    } else {
      return;
    }

    selfRef.current = selfIdentity;
    setSelf(selfIdentity);
    setFatalError(null);
    setErrorText(null);
    setClearedNotice(false);
    setOnline(0);
    setCanModerate(false);
    hasMoreRef.current = false;
    setHasMore(false);
    loadingMoreRef.current = false;
    setLoadingMore(false);
    lastMessageIdRef.current = null;
    commitMessages([]);

    const client = new ChatClient({
      url: resolveChatWsUrl(apiBase, wsUrl),
      join,
      ...(createSocket ? { createSocket } : {}),
      getLastMessageId: () => lastMessageIdRef.current,
      onStatus: (next) => {
        setStatus(next);
        if (next !== "connected") {
          clearBotTyping();
        }
      },
      onEvent: handleServerEvent,
    });
    clientRef.current = client;
    client.connect();

    return () => {
      client.close();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
    };
  }, [
    hydrated,
    joinKey,
    apiBase,
    wsUrl,
    createSocket,
    handleServerEvent,
    room,
    isUser,
    identityUserId,
    identityDisplayName,
    guestId,
    commitMessages,
    clearBotTyping,
  ]);

  // 访客改昵称：保留同一 guestId 会话与已加载消息，仅用新昵称增量重连；
  // 服务端按 lastMessageId 补拉（catchup），旧消息保留发送时的 senderName 快照。
  useEffect(() => {
    if (!isGuest || !hydrated || !nickname) {
      return;
    }
    const client = clientRef.current;
    if (!client || joinedNicknameRef.current === nickname) {
      return;
    }
    joinedNicknameRef.current = nickname;
    // 重连会解绑旧连接：在途的「加载更早消息」请求不再返回，先复位加载态
    if (loadingMoreRef.current) {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
    client.reconnectWith({ nickname });
  }, [isGuest, hydrated, nickname]);

  // 昵称与 guestId 任一缺失都不构成完整访客身份：回到欢迎/昵称输入，由 handleStartGuest 补齐
  const hasGuestIdentity = guestId !== null && nickname !== null;
  const needsNickname = isGuest && !hasGuestIdentity && !fatalError;
  const selfDisplayName = serverName ?? identityDisplayName ?? nickname ?? "";
  const items = useMemo(() => buildChatItems(messages, self), [messages, self]);
  const firstItemId = messages[0]?.id ?? null;
  const draftLength = [...draft].length;

  function toggleOpen(): void {
    setOpen((value) => !value);
  }

  function handleStartGuest(): void {
    const parsed = chatNicknameSchema.safeParse(nicknameInput);
    if (!parsed.success) {
      setNicknameError(parsed.error.issues[0]?.message ?? "昵称格式不正确");
      return;
    }
    const id = guestId ?? generateGuestId();
    persistGuestIdentity(id, parsed.data);
    setGuestId(id);
    setNickname(parsed.data);
    setNicknameInput("");
    setNicknameError(null);
    setUnread(0);
  }

  function handleSaveNickname(): void {
    const parsed = chatNicknameSchema.safeParse(nicknameInput);
    if (!parsed.success) {
      setNicknameError(parsed.error.issues[0]?.message ?? "昵称格式不正确");
      return;
    }
    persistGuestIdentity(guestId, parsed.data);
    setNickname(parsed.data);
    setServerName(parsed.data);
    setEditingNickname(false);
    setNicknameInput("");
    setNicknameError(null);
  }

  function handleSend(): void {
    const { content, error } = validateChatContentInput(draft);
    if (error) {
      setErrorText(error);
      return;
    }
    const client = clientRef.current;
    if (!client?.send(content)) {
      setErrorText("连接已断开，正在重连，请稍后再试");
      return;
    }
    setDraft("");
    setErrorText(null);
  }

  function handleDraftKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      handleSend();
    }
  }

  function handleDraftChange(event: ChangeEvent<HTMLTextAreaElement>): void {
    setDraft(event.target.value);
    if (errorText) {
      setErrorText(null);
    }
    const element = event.target;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 112)}px`;
  }

  /** 输入框旁「@客服」chip：在光标处插入 `@客服 ` 快捷提及客服。 */
  function handleInsertBotMention(): void {
    const mention = `${CHAT_BOT_MENTION} `;
    const textarea = draftRef.current;
    if (!textarea) {
      setDraft((value) =>
        value.length === 0 || value.endsWith(" ")
          ? `${value}${mention}`
          : `${value} ${mention}`,
      );
      return;
    }
    const start = textarea.selectionStart ?? draft.length;
    const end = textarea.selectionEnd ?? draft.length;
    setDraft(`${draft.slice(0, start)}${mention}${draft.slice(end)}`);
    requestAnimationFrame(() => {
      textarea.focus();
      const position = start + mention.length;
      textarea.setSelectionRange(position, position);
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(textarea.scrollHeight, 112)}px`;
    });
  }

  function handleLoadMore(): void {
    if (loadingMoreRef.current || !hasMoreRef.current) {
      return;
    }
    const client = clientRef.current;
    const oldest = messagesRef.current[0];
    if (!client || !oldest) {
      return;
    }
    if (!client.requestHistory(oldest.id)) {
      return;
    }
    loadingMoreRef.current = true;
    setLoadingMore(true);
  }

  async function moderateMessage(
    messageId: string,
    action: "delete" | "recall",
  ): Promise<void> {
    const base = apiBase.trim().replace(/\/+$/, "");
    const path = `/api/admin/chat/messages/${encodeURIComponent(messageId)}`;
    try {
      const response = await fetch(
        action === "delete" ? `${base}${path}` : `${base}${path}/recall`,
        {
          method: action === "delete" ? "DELETE" : "POST",
          credentials: "include",
        },
      );
      if (!response.ok) {
        let message = `操作失败（HTTP ${response.status}）`;
        try {
          const data = (await response.json()) as { message?: string };
          if (data.message) {
            message = data.message;
          }
        } catch {
          // 非 JSON 错误响应保留状态码提示
        }
        setErrorText(message);
        return;
      }
      // 乐观更新（WS deleted 广播到达时幂等）
      commitMessages(
        messagesRef.current.map((item) =>
          item.id === messageId
            ? { ...item, deleted: true, content: "" }
            : item,
        ),
      );
      setErrorText(null);
    } catch {
      setErrorText("操作失败，请稍后重试");
    }
  }

  function handleRetry(): void {
    setFatalError(null);
    setReconnectNonce((nonce) => nonce + 1);
  }

  const statusLabel =
    status === "connecting"
      ? "正在连接…"
      : status === "reconnecting"
        ? "连接已断开，正在重连…"
        : status === "closed" && !fatalError
          ? "连接已断开"
          : null;
  const showModeration = isUser && room === "admin";
  const sideClass =
    position === "bottom-left"
      ? "left-4 items-start sm:left-6"
      : "right-4 items-end sm:right-6";
  // 默认根容器 bottom-5（20px）；面板高度上限 100dvh - 6rem（96px）=
  // 默认底距 20 + 气泡 48（size-12）+ 间距 12（gap-3）+ 顶部安全 16。
  const extraBottomPx =
    Number.isFinite(bottomOffset) && bottomOffset > 0 ? bottomOffset : 0;
  const rootBottomPx = 20 + extraBottomPx;
  const panelHeight = `min(560px, calc(100dvh - ${96 + extraBottomPx}px))`;

  // 面板主体在桌面浮动面板与移动端底部抽屉间复用（JIANGLIUER-579）。
  const renderPanelBody = () => (
    <>
      {botToast && (
        <div
          className="pointer-events-none absolute inset-x-3 bottom-24 z-10 rounded-lg border border-neutral-700 bg-neutral-800/95 px-3 py-2 text-center text-xs text-neutral-100 shadow-lg"
          role="status"
        >
          {botToast}
        </div>
      )}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-neutral-800 px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-medium text-neutral-100">
            {heading}
          </h2>
          {!needsNickname && !fatalError && (
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-neutral-400">
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  status === "connected" ? "bg-emerald-400" : "bg-neutral-600",
                )}
              />
              {`${online} 人在线`}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {isGuest && hasGuestIdentity && (
            <Button
              aria-label="修改昵称"
              onClick={() => {
                setEditingNickname(true);
                setNicknameInput(nickname);
                setNicknameError(null);
              }}
              size="icon-sm"
              title="修改昵称"
              type="button"
              variant="ghost"
            >
              <Pencil size={14} />
            </Button>
          )}
          <Button
            aria-label="收起聊天"
            onClick={() => setOpen(false)}
            size="icon-sm"
            title="收起"
            type="button"
            variant="ghost"
          >
            <X size={16} />
          </Button>
        </div>
      </header>

      {editingNickname && (
        <form
          className="shrink-0 border-b border-neutral-800 px-4 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            handleSaveNickname();
          }}
        >
          <div className="flex items-center gap-2">
            <input
              aria-label="新昵称"
              className="h-7 min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 text-xs text-neutral-100 outline-none placeholder:text-neutral-500 focus:border-neutral-500"
              onChange={(event) => {
                setNicknameInput(event.target.value);
                if (nicknameError) {
                  setNicknameError(null);
                }
              }}
              placeholder="新昵称（最多 20 字）"
              value={nicknameInput}
            />
            <Button size="sm" type="submit">
              保存
            </Button>
            <Button
              onClick={() => {
                setEditingNickname(false);
                setNicknameError(null);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              取消
            </Button>
          </div>
          {nicknameError && (
            <p className="mt-1 text-xs text-red-400">{nicknameError}</p>
          )}
        </form>
      )}

      {needsNickname ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-neutral-800 text-neutral-200">
            <MessageCircle size={22} />
          </div>
          <div className="space-y-1">
            <p className="text-base font-medium text-neutral-100">你好 👋</p>
            <p className="text-sm text-neutral-400">
              欢迎来到{heading}，输入一个昵称开始聊天吧
            </p>
          </div>
          <form
            className="flex w-full max-w-xs flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              handleStartGuest();
            }}
          >
            <input
              aria-label="昵称"
              className="h-9 w-full rounded-lg border border-neutral-700 bg-neutral-900 px-3 text-sm text-neutral-100 outline-none placeholder:text-neutral-500 focus:border-neutral-500"
              onChange={(event) => {
                setNicknameInput(event.target.value);
                if (nicknameError) {
                  setNicknameError(null);
                }
              }}
              placeholder="你的昵称（最多 20 字）"
              value={nicknameInput}
            />
            {nicknameError && (
              <p className="text-left text-xs text-red-400">{nicknameError}</p>
            )}
            <Button type="submit">开始聊天</Button>
          </form>
        </div>
      ) : fatalError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-sm text-neutral-300">{fatalError}</p>
          <Button
            onClick={handleRetry}
            size="sm"
            type="button"
            variant="secondary"
          >
            重新连接
          </Button>
        </div>
      ) : (
        <>
          <MessageScroller
            firstItemId={firstItemId}
            hasMore={hasMore}
            header={loadingMore ? <Marker>加载更早消息…</Marker> : undefined}
            loadingMore={loadingMore}
            onLoadMore={handleLoadMore}
          >
            {clearedNotice && <Marker>聊天室已清空</Marker>}
            {items.length === 0 && statusLabel === null && (
              <p className="px-4 py-10 text-center text-xs text-neutral-500">
                还没有消息，来说第一句吧
              </p>
            )}
            {items.map((item) => {
              if (item.kind === "date") {
                return <Marker key={item.key}>{item.label}</Marker>;
              }
              if (item.kind === "recalled") {
                return <Marker key={item.key}>已撤回</Marker>;
              }
              const message = item.message;
              const createdAt = new Date(message.createdAt);
              const timeLabel = Number.isNaN(createdAt.getTime())
                ? ""
                : formatChatTime(createdAt);
              const canDelete = showModeration && canModerate;
              const canRecall = showModeration && !canModerate && item.own;
              return (
                <Message align={item.own ? "end" : "start"} key={item.key}>
                  {!item.own &&
                    (item.fromBot ? (
                      <span
                        aria-hidden="true"
                        className="flex size-7 shrink-0 select-none items-center justify-center rounded-full bg-neutral-800 text-neutral-300"
                        data-slot="message-avatar"
                      >
                        <Bot size={15} />
                      </span>
                    ) : (
                      <MessageAvatar name={message.senderName} />
                    ))}
                  <MessageContent>
                    <MessageMeta align={item.own ? "end" : "start"}>
                      {!item.own && (
                        <span className="font-medium text-neutral-400">
                          {message.senderName}
                        </span>
                      )}
                      <time dateTime={message.createdAt}>{timeLabel}</time>
                    </MessageMeta>
                    <div
                      className={cn(
                        "flex flex-col gap-1",
                        item.own ? "items-end" : "items-start",
                      )}
                    >
                      <Bubble variant={item.own ? "default" : "secondary"}>
                        {message.content}
                      </Bubble>
                      {(canDelete || canRecall) && (
                        <div
                          className={cn(
                            "flex items-center gap-2 px-1",
                            item.own && "justify-end",
                          )}
                        >
                          {canDelete ? (
                            <button
                              className="text-[11px] text-neutral-500 transition-colors hover:text-red-400"
                              onClick={() =>
                                void moderateMessage(message.id, "delete")
                              }
                              type="button"
                            >
                              删除
                            </button>
                          ) : (
                            <button
                              className="text-[11px] text-neutral-500 transition-colors hover:text-neutral-200"
                              onClick={() =>
                                void moderateMessage(message.id, "recall")
                              }
                              type="button"
                            >
                              撤回
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </MessageContent>
                </Message>
              );
            })}
            {botTyping && <Marker>{`${CHAT_BOT_NAME}正在输入…`}</Marker>}
            {statusLabel !== null && (
              <Marker>
                {statusLabel}
                {status === "closed" && (
                  <button
                    className="ml-1 underline underline-offset-2 hover:text-neutral-300"
                    onClick={handleRetry}
                    type="button"
                  >
                    重新连接
                  </button>
                )}
              </Marker>
            )}
          </MessageScroller>

          <div
            className="shrink-0 border-t border-neutral-800 p-2.5"
            style={
              mobileDrawerOpen
                ? {
                    paddingBottom:
                      "calc(0.625rem + env(safe-area-inset-bottom))",
                  }
                : undefined
            }
          >
            {errorText && (
              <p className="mb-1.5 px-1 text-xs text-red-400">{errorText}</p>
            )}
            <div className="mb-1.5 flex items-center gap-1.5 px-0.5">
              <button
                aria-label="提及客服"
                className="shrink-0 rounded-full border border-neutral-700 px-2 py-0.5 text-[11px] text-neutral-300 transition-colors hover:border-neutral-500 hover:text-neutral-100"
                onClick={handleInsertBotMention}
                type="button"
              >
                {CHAT_BOT_MENTION}
              </button>
              <span className="truncate text-[11px] text-neutral-500">
                {`输入 ${CHAT_BOT_MENTION} 向客服提问`}
              </span>
            </div>
            <InputGroup>
              <InputGroupTextarea
                aria-label="聊天输入框"
                onChange={handleDraftChange}
                onKeyDown={handleDraftKeyDown}
                placeholder={
                  status === "connected"
                    ? `以 ${selfDisplayName || "我"} 的身份说点什么…（${CHAT_BOT_MENTION} 可咨询客服）`
                    : "连接中…"
                }
                ref={draftRef}
                rows={1}
                value={draft}
              />
              <InputGroupAddon>
                <div className="flex flex-col items-end gap-1">
                  {draft.length > 0 && (
                    <span
                      className={cn(
                        "text-[10px]",
                        draftLength > CHAT_MESSAGE_MAX_LENGTH
                          ? "text-red-400"
                          : "text-neutral-500",
                      )}
                    >
                      {`${draftLength}/${CHAT_MESSAGE_MAX_LENGTH}`}
                    </span>
                  )}
                  <Button
                    aria-label="发送消息"
                    disabled={
                      draft.trim().length === 0 || status !== "connected"
                    }
                    onClick={handleSend}
                    size="icon-sm"
                    type="button"
                  >
                    <Send size={15} />
                  </Button>
                </div>
              </InputGroupAddon>
            </InputGroup>
          </div>
        </>
      )}
    </>
  );

  return (
    <div
      className={cn("fixed z-40 flex flex-col gap-3", sideClass, className)}
      style={{ bottom: `${rootBottomPx}px` }}
      data-position={position}
      data-room={room}
      data-slot="chat-widget"
      data-drawer-open={mobileDrawerOpen ? "true" : undefined}
    >
      {open && !isMobile && (
        <section
          aria-label={heading}
          className="relative flex w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-100 shadow-2xl"
          style={{ height: panelHeight }}
        >
          {renderPanelBody()}
        </section>
      )}

      {mobileDrawerOpen &&
        createPortal(
          <>
            <button
              aria-label="关闭聊天"
              className="fixed inset-0 z-50 bg-black/60"
              onClick={() => setOpen(false)}
              type="button"
            />
            <section
              aria-label={heading}
              aria-modal="true"
              className="fixed inset-x-0 bottom-0 z-50 flex flex-col overflow-hidden rounded-t-2xl border-t border-neutral-800 bg-neutral-950 text-neutral-100 shadow-2xl"
              role="dialog"
              style={{
                height: CHAT_DRAWER_HEIGHT,
                overscrollBehavior: "contain",
              }}
            >
              {renderPanelBody()}
            </section>
          </>,
          document.body,
        )}

      <button
        aria-expanded={open}
        aria-label={open ? "收起聊天" : "打开聊天"}
        className="relative flex size-12 items-center justify-center rounded-full bg-neutral-100 text-neutral-900 shadow-lg transition-colors hover:bg-neutral-200 active:scale-95"
        onClick={toggleOpen}
        type="button"
      >
        {open ? <X size={20} /> : <MessageCircle size={22} />}
        {!open && unread > 0 && (
          <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[11px] font-medium leading-none text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
    </div>
  );
}
