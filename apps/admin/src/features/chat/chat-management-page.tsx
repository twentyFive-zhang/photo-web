import {
  CHAT_BANNED_WORD_MAX_LENGTH,
  CHAT_BANNED_WORDS_MAX,
  CHAT_BOT_DEFAULT_DAILY_LIMIT,
  type ChatAdminMessage,
  type ChatAdminMessagePage,
  type ChatBan,
  type ChatBannedWords,
  type ChatBotSettings,
  type ChatBotSettingsInput,
  chatBanInputSchema,
  chatBannedWordsInputSchema,
  chatBotSettingsInputSchema,
} from "@photo/shared";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Bot,
  Eraser,
  MessageSquareText,
  MessagesSquare,
  RefreshCw,
  ShieldAlert,
  Trash2,
  UserX,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import { AdminShell } from "@/lib/shell";
import { cn } from "@/lib/utils";

const MESSAGES_QUERY_KEY = ["admin-chat-messages"] as const;
const BANS_QUERY_KEY = ["admin-chat-bans"] as const;
const BANNED_WORDS_QUERY_KEY = ["admin-chat-banned-words"] as const;
const BOT_SETTINGS_QUERY_KEY = ["admin-chat-bot-settings"] as const;

type ConfirmState = { kind: "clear" } | { kind: "ban"; guestId: string } | null;

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN");
}

function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

/** 超管「聊天管理」：公开聊天室消息/封禁访客（guestId 黑名单）/敏感词表。 */
export function ChatManagementPage() {
  return (
    <AdminShell>
      <main className="mx-auto w-full max-w-5xl flex-1 space-y-6 p-4 sm:p-8">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-2xl font-medium">
            <MessagesSquare size={22} />
            聊天管理
          </h1>
          <p className="text-sm text-neutral-500">
            管理前台公开聊天室：删除消息、封禁访客、清空聊天室、维护敏感词表。
          </p>
        </div>
        <BotSettingsSection />
        <PublicMessagesSection />
        <BansSection />
        <BannedWordsSection />
      </main>
    </AdminShell>
  );
}

function BotSettingsSection() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: BOT_SETTINGS_QUERY_KEY,
    queryFn: () => apiFetch<ChatBotSettings>("/admin/chat/bot-settings"),
  });

  const saveMutation = useMutation({
    mutationFn: (input: ChatBotSettingsInput) =>
      apiFetch<ChatBotSettings>("/admin/chat/bot-settings", {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSuccess: (data) => {
      toast.success("客服设置已保存");
      queryClient.setQueryData(BOT_SETTINGS_QUERY_KEY, data);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const settings = settingsQuery.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5 text-base text-neutral-100">
          <Bot size={16} />
          客服设置
        </CardTitle>
        <CardDescription>
          聊天室「@客服」机器人（Dify 客服）：消息包含 @客服
          时触发回复。关闭总开关后不再回复；每日上限按当日客服消息数跨房间合计。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {settingsQuery.isPending && (
          <p className="text-sm text-neutral-400">加载中…</p>
        )}
        {settingsQuery.isError && (
          <p className="text-sm text-red-400">{settingsQuery.error.message}</p>
        )}
        {settings && (
          <BotSettingsForm
            initial={settings}
            key={`${settings.enabled}:${settings.dailyLimit}`}
            onSave={(input) => saveMutation.mutate(input)}
            saving={saveMutation.isPending}
          />
        )}
      </CardContent>
    </Card>
  );
}

function BotSettingsForm({
  initial,
  saving,
  onSave,
}: {
  initial: ChatBotSettings;
  saving: boolean;
  onSave: (input: ChatBotSettingsInput) => void;
}) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [dailyLimitText, setDailyLimitText] = useState(
    String(initial.dailyLimit),
  );
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    const trimmed = dailyLimitText.trim();
    if (!/^\d+$/.test(trimmed)) {
      setError("每日上限必须是正整数");
      return;
    }
    const parsed = chatBotSettingsInputSchema.safeParse({
      enabled,
      dailyLimit: Number(trimmed),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "客服设置格式不正确");
      return;
    }
    setError(null);
    onSave(parsed.data);
  }

  return (
    <form className="space-y-3" onSubmit={handleSubmit}>
      <label className="flex items-center gap-2 text-sm text-neutral-200">
        <input
          checked={enabled}
          className="size-4 accent-neutral-100"
          disabled={saving}
          onChange={(event) => setEnabled(event.target.checked)}
          type="checkbox"
        />
        开启聊天室客服（关闭后 @客服 不再回复）
      </label>
      <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-300">
        <label htmlFor="chat-bot-daily-limit">每日上限</label>
        <Input
          className="h-8 w-28"
          disabled={saving}
          id="chat-bot-daily-limit"
          inputMode="numeric"
          onChange={(event) => {
            setDailyLimitText(event.target.value);
            if (error) {
              setError(null);
            }
          }}
          value={dailyLimitText}
        />
        <span className="text-xs text-neutral-500">
          {`条/天（跨房间合计，默认 ${CHAT_BOT_DEFAULT_DAILY_LIMIT}）`}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={saving} size="sm" type="submit">
          {saving ? "保存中…" : "保存客服设置"}
        </Button>
        {error && <p className="text-xs text-red-400">{error}</p>}
      </div>
    </form>
  );
}

function PublicMessagesSection() {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState<ConfirmState>(null);

  const messagesQuery = useInfiniteQuery({
    queryKey: MESSAGES_QUERY_KEY,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ room: "public", limit: "50" });
      if (pageParam) {
        params.set("before", pageParam);
      }
      return apiFetch<ChatAdminMessagePage>(
        `/admin/chat/messages?${params.toString()}`,
      );
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextBefore ? lastPage.nextBefore : undefined,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/admin/chat/messages/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      toast.success("消息已删除");
      void queryClient.invalidateQueries({ queryKey: MESSAGES_QUERY_KEY });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const clearMutation = useMutation({
    mutationFn: () =>
      apiFetch<void>("/admin/chat/rooms/public/messages", {
        method: "DELETE",
      }),
    onSuccess: () => {
      toast.success("公开聊天室已清空");
      void queryClient.invalidateQueries({ queryKey: MESSAGES_QUERY_KEY });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const banMutation = useMutation({
    mutationFn: (guestId: string) =>
      apiFetch<ChatBan>("/admin/chat/bans", {
        method: "POST",
        body: JSON.stringify({ guestId }),
      }),
    onSuccess: () => {
      toast.success("已封禁该访客");
      void queryClient.invalidateQueries({ queryKey: BANS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: MESSAGES_QUERY_KEY });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const pages = messagesQuery.data?.pages ?? [];
  // pages 按「最新一页 → 更早」排列，页内为时间升序；反转后整体按时间升序展示
  const messages = [...pages].reverse().flatMap((page) => page.messages);

  async function handleConfirm(): Promise<void> {
    if (!confirm) {
      return;
    }
    if (confirm.kind === "clear") {
      await clearMutation.mutateAsync();
    } else {
      await banMutation.mutateAsync(confirm.guestId);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-1.5 text-base text-neutral-100">
              <MessageSquareText size={16} />
              公开聊天室消息
            </CardTitle>
            <CardDescription>
              前台匿名访客的聊天记录（按保留期自动清理）。可删除单条消息、封禁访客或清空整个公开聊天室。
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              disabled={messagesQuery.isFetching}
              onClick={() => void messagesQuery.refetch()}
              size="sm"
              type="button"
              variant="secondary"
            >
              <RefreshCw size={14} />
              刷新
            </Button>
            <Button
              onClick={() => setConfirm({ kind: "clear" })}
              size="sm"
              type="button"
              variant="destructive"
            >
              <Eraser size={14} />
              清空聊天室
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {messagesQuery.isPending && (
          <p className="text-sm text-neutral-400">加载中…</p>
        )}
        {messagesQuery.isError && (
          <p className="text-sm text-red-400">{messagesQuery.error.message}</p>
        )}
        {!messagesQuery.isPending &&
          !messagesQuery.isError &&
          messages.length === 0 && (
            <p className="text-sm text-neutral-500">暂无公开聊天室消息。</p>
          )}

        {messagesQuery.hasNextPage && (
          <div className="flex justify-center">
            <Button
              disabled={messagesQuery.isFetchingNextPage}
              onClick={() => void messagesQuery.fetchNextPage()}
              size="sm"
              type="button"
              variant="secondary"
            >
              {messagesQuery.isFetchingNextPage ? "加载中…" : "加载更早消息"}
            </Button>
          </div>
        )}

        {messages.length > 0 && (
          <ul className="divide-y divide-neutral-800">
            {messages.map((message) => (
              <AdminMessageRow
                deleting={
                  deleteMutation.isPending &&
                  deleteMutation.variables === message.id
                }
                key={message.id}
                message={message}
                onBan={() => {
                  if (message.guestId) {
                    setConfirm({ kind: "ban", guestId: message.guestId });
                  }
                }}
                onDelete={() => deleteMutation.mutate(message.id)}
              />
            ))}
          </ul>
        )}
      </CardContent>

      <ConfirmDialog
        danger
        description={
          confirm?.kind === "clear"
            ? "将公开聊天室内的全部消息标记为已删除，在线访客会立即看到聊天室被清空。此操作不可恢复。"
            : `封禁后该访客（guestId: ${confirm?.guestId ?? ""}）将被立即踢出，且无法再次进入公开聊天室；可随时解封。`
        }
        onConfirm={handleConfirm}
        onOpenChange={(open) => {
          if (!open) {
            setConfirm(null);
          }
        }}
        open={confirm !== null}
        title={confirm?.kind === "clear" ? "清空公开聊天室" : "封禁访客"}
        confirmText={confirm?.kind === "clear" ? "清空" : "封禁"}
      />
    </Card>
  );
}

function AdminMessageRow({
  message,
  deleting,
  onDelete,
  onBan,
}: {
  message: ChatAdminMessage;
  deleting: boolean;
  onDelete: () => void;
  onBan: () => void;
}) {
  return (
    <li className="flex items-start justify-between gap-3 py-3">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
          <span className="font-medium text-neutral-300">
            {message.senderName}
          </span>
          <Badge
            variant={
              message.senderKind === "guest"
                ? "outline"
                : message.senderKind === "bot"
                  ? "secondary"
                  : "default"
            }
          >
            {message.senderKind === "guest"
              ? "访客"
              : message.senderKind === "bot"
                ? "客服"
                : "用户"}
          </Badge>
          {message.deleted && <Badge variant="warning">已删除</Badge>}
          <span>{formatDateTime(message.createdAt)}</span>
          {message.guestId && (
            <span
              className="font-mono text-[11px] text-neutral-600"
              title={message.guestId}
            >
              {`guestId: ${shortId(message.guestId)}`}
            </span>
          )}
        </div>
        <p
          className={cn(
            "whitespace-pre-wrap break-words text-sm",
            message.deleted ? "text-neutral-600" : "text-neutral-200",
          )}
        >
          {message.deleted ? "消息已删除" : message.content}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {!message.deleted && (
          <Button
            disabled={deleting}
            onClick={onDelete}
            size="sm"
            type="button"
            variant="destructive"
          >
            <Trash2 size={13} />
            删除
          </Button>
        )}
        {!message.deleted && message.guestId && (
          <Button onClick={onBan} size="sm" type="button" variant="secondary">
            <UserX size={13} />
            封禁
          </Button>
        )}
      </div>
    </li>
  );
}

function BansSection() {
  const queryClient = useQueryClient();
  const [guestIdInput, setGuestIdInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const bansQuery = useQuery({
    queryKey: BANS_QUERY_KEY,
    queryFn: () => apiFetch<ChatBan[]>("/admin/chat/bans"),
  });

  const banMutation = useMutation({
    mutationFn: (guestId: string) =>
      apiFetch<ChatBan>("/admin/chat/bans", {
        method: "POST",
        body: JSON.stringify({ guestId }),
      }),
    onSuccess: () => {
      toast.success("已封禁该访客");
      setGuestIdInput("");
      void queryClient.invalidateQueries({ queryKey: BANS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: MESSAGES_QUERY_KEY });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const unbanMutation = useMutation({
    mutationFn: (guestId: string) =>
      apiFetch<void>(`/admin/chat/bans/${encodeURIComponent(guestId)}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      toast.success("已解封");
      void queryClient.invalidateQueries({ queryKey: BANS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: MESSAGES_QUERY_KEY });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    const parsed = chatBanInputSchema.safeParse({
      guestId: guestIdInput.trim(),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "guestId 格式不正确");
      return;
    }
    setError(null);
    banMutation.mutate(parsed.data.guestId);
  }

  const bans = bansQuery.data ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5 text-base text-neutral-100">
          <UserX size={16} />
          封禁访客
        </CardTitle>
        <CardDescription>
          按访客 guestId
          加入黑名单：被踢下线且无法再进入公开聊天室；解封后立即恢复。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={handleSubmit}
        >
          <Input
            aria-label="guestId"
            className="h-8 min-w-56 flex-1 font-mono text-xs"
            onChange={(event) => {
              setGuestIdInput(event.target.value);
              if (error) {
                setError(null);
              }
            }}
            placeholder="访客 guestId（UUID）"
            value={guestIdInput}
          />
          <Button
            disabled={banMutation.isPending || guestIdInput.trim().length === 0}
            size="sm"
            type="submit"
          >
            封禁
          </Button>
        </form>
        {error && <p className="text-xs text-red-400">{error}</p>}

        {bansQuery.isPending && (
          <p className="text-sm text-neutral-400">加载中…</p>
        )}
        {!bansQuery.isPending && bans.length === 0 && (
          <p className="text-sm text-neutral-500">暂无封禁记录。</p>
        )}
        {bans.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">guestId</TableHead>
                <TableHead className="whitespace-nowrap">封禁时间</TableHead>
                <TableHead className="whitespace-nowrap text-right">
                  操作
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bans.map((ban) => (
                <TableRow key={ban.guestId}>
                  <TableCell className="font-mono text-xs">
                    {ban.guestId}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-neutral-400">
                    {formatDateTime(ban.createdAt)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      disabled={
                        unbanMutation.isPending &&
                        unbanMutation.variables === ban.guestId
                      }
                      onClick={() => unbanMutation.mutate(ban.guestId)}
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      解封
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function BannedWordsSection() {
  const queryClient = useQueryClient();

  const wordsQuery = useQuery({
    queryKey: BANNED_WORDS_QUERY_KEY,
    queryFn: () => apiFetch<ChatBannedWords>("/admin/chat/banned-words"),
  });

  const saveMutation = useMutation({
    mutationFn: (words: string[]) =>
      apiFetch<ChatBannedWords>("/admin/chat/banned-words", {
        method: "PUT",
        body: JSON.stringify({ words }),
      }),
    onSuccess: (data) => {
      toast.success(`已保存 ${data.words.length} 个敏感词`);
      queryClient.setQueryData(BANNED_WORDS_QUERY_KEY, data);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const words = wordsQuery.data?.words ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5 text-base text-neutral-100">
          <ShieldAlert size={16} />
          敏感词
        </CardTitle>
        <CardDescription>
          {`默认空。消息命中敏感词时会被拒绝并提示用户；最多 ${CHAT_BANNED_WORDS_MAX} 个词、每个最长 ${CHAT_BANNED_WORD_MAX_LENGTH} 字，匹配忽略大小写。`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {wordsQuery.isPending ? (
          <p className="text-sm text-neutral-400">加载中…</p>
        ) : (
          <BannedWordsForm
            initialWords={words}
            key={words.join("\n")}
            onSave={(next) => saveMutation.mutate(next)}
            saving={saveMutation.isPending}
          />
        )}
      </CardContent>
    </Card>
  );
}

function BannedWordsForm({
  initialWords,
  saving,
  onSave,
}: {
  initialWords: string[];
  saving: boolean;
  onSave: (words: string[]) => void;
}) {
  const [text, setText] = useState(initialWords.join("\n"));
  const [error, setError] = useState<string | null>(null);
  const words = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    const parsed = chatBannedWordsInputSchema.safeParse({ words });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "敏感词格式不正确");
      return;
    }
    setError(null);
    onSave(parsed.data.words);
  }

  return (
    <form className="space-y-3" onSubmit={handleSubmit}>
      <Textarea
        aria-label="敏感词列表"
        className="min-h-40 font-mono text-xs"
        onChange={(event) => {
          setText(event.target.value);
          if (error) {
            setError(null);
          }
        }}
        placeholder={"每行一个敏感词，例如：\n加微信\nspam"}
        value={text}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-neutral-500">
          {`${words.length}/${CHAT_BANNED_WORDS_MAX} 个词`}
        </p>
        <Button disabled={saving} size="sm" type="submit">
          {saving ? "保存中…" : "保存敏感词"}
        </Button>
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}
    </form>
  );
}
