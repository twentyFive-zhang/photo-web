import { zodResolver } from "@hookform/resolvers/zod";
import {
  type NetdiskManagedFiles,
  type NetdiskScanTriggered,
  type NetdiskStatus,
  type ParallaxStats,
  type SiteSetting,
  SOCIAL_PLATFORMS,
  type SocialLink,
  type SocialQrUploadResult,
  socialLinkSchema,
} from "@photo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Cloud,
  Inbox,
  KeyRound,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Settings as SettingsIcon,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, mediaUrl } from "@/lib/api";
import { AdminShell } from "@/lib/shell";

const basicSettingsSchema = z.object({
  siteName: z.string().min(1, "站点名不能为空").max(100),
  siteDescription: z.string().max(500),
  about: z.string().max(20000),
  contactEmail: z.union([z.email("邮箱格式不正确"), z.literal("")]),
});
type BasicSettingsValues = z.infer<typeof basicSettingsSchema>;

const socialLinksFormSchema = z.object({
  links: z.array(socialLinkSchema).max(20),
});
type SocialLinksFormInput = z.input<typeof socialLinksFormSchema>;
type SocialLinksFormValues = z.output<typeof socialLinksFormSchema>;

export function SettingsPage() {
  return (
    <AdminShell>
      <SettingsForm />
    </AdminShell>
  );
}

function SettingsForm() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiFetch<SiteSetting>("/admin/settings"),
  });

  const updateMutation = useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiFetch<SiteSetting>("/admin/settings", {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      toast.success("站点设置已保存");
      queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: (err) => {
      setError(err.message);
      toast.error(err.message);
    },
  });

  const qrMutation = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiFetch<SiteSetting>("/admin/settings/qr", {
        method: "PUT",
        body: form,
      });
    },
    onSuccess: () => {
      toast.success("微信二维码已更新");
      queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: (err) => {
      setError(err.message);
      toast.error(err.message);
    },
  });

  if (settingsQuery.isPending) {
    return <p className="p-8 text-neutral-400">加载中…</p>;
  }
  const settings = settingsQuery.data;
  if (!settings) return null;

  return (
    <main className="mx-auto flex-1 w-full max-w-3xl space-y-8 p-4 sm:p-8">
      <h1 className="flex items-center gap-2 text-2xl font-medium">
        <SettingsIcon size={22} />
        站点设置
      </h1>
      {error && <p className="text-sm text-red-400">{error}</p>}

      <BasicSection
        key={`basic-${settings.updatedAt}`}
        settings={settings}
        onSave={(input) => updateMutation.mutate(input)}
        saving={updateMutation.isPending}
      />
      <SocialLinksSection
        key={`social-${settings.updatedAt}`}
        initial={settings.socialLinks}
        onSave={(socialLinks) => updateMutation.mutate({ socialLinks })}
        saving={updateMutation.isPending}
      />
      <QrSection
        qrUrl={settings.wechatQrKey ? mediaUrl(settings.wechatQrKey) : null}
        onUpload={qrMutation.mutate}
        uploading={qrMutation.isPending}
      />
      <NetdiskSection
        onToggleDailyScan={(netdiskDailyScan) =>
          updateMutation.mutate({ netdiskDailyScan })
        }
      />
      <PendingImportSection />
      <ManagedFilesSection />
      <ParallaxStatsSection />
    </main>
  );
}

function NetdiskSection({
  onToggleDailyScan,
}: {
  onToggleDailyScan: (dailyScan: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["netdisk-status"];

  const statusQuery = useQuery({
    queryKey,
    queryFn: () => apiFetch<NetdiskStatus>("/admin/netdisk/status"),
    refetchInterval: (query) => {
      const status = query.state.data;
      if (status?.scanReport?.status === "RUNNING") return 3000;
      if (status && status.syncedCount < status.totalPhotos) return 5000;
      return false;
    },
  });

  const scanMutation = useMutation({
    mutationFn: () =>
      apiFetch<NetdiskScanTriggered>("/admin/netdisk/scan", {
        method: "POST",
      }),
    onSuccess: () => {
      toast.success("扫描已开始");
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(err.message),
  });

  const pushAllMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ queued: number }>("/admin/netdisk/push-all", {
        method: "POST",
      }),
    onSuccess: (data) => {
      toast.success(`已入队 ${data.queued} 张照片推送`);
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(err.message),
  });

  /** 推送失败照片重推（暂存原件仍在本地，可重试；母本丢失不可重推）。 */
  const repushMutation = useMutation({
    mutationFn: (photoIds: string[]) =>
      apiFetch<{ queued: number }>("/admin/netdisk/push-failures/repush", {
        method: "POST",
        body: JSON.stringify({ photoIds }),
      }),
    onSuccess: (data) => {
      toast.success(`已入队 ${data.queued} 张照片重推`);
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(err.message),
  });

  const dismissFailureMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/admin/netdisk/push-failures/${id}/dismiss`, {
        method: "POST",
      }),
    onSuccess: () => {
      toast.success("已忽略，网盘侧未处理");
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(err.message),
  });

  const disconnectMutation = useMutation({
    mutationFn: () =>
      apiFetch<void>("/admin/baidu/disconnect", { method: "POST" }),
    onSuccess: () => {
      toast.success("已断开百度网盘");
      queryClient.invalidateQueries({ queryKey: ["baidu-status"] });
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(err.message),
  });

  const status = statusQuery.data;
  const report = status?.scanReport;
  const pushing =
    status !== undefined && status.syncedCount < status.totalPhotos;

  const [pushAllOpen, setPushAllOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <Cloud size={15} />
          百度网盘镜像同步
        </CardTitle>
      </CardHeader>
      <CardContent>
        {!status ? (
          <p className="text-sm text-neutral-500">加载中…</p>
        ) : !status.appConfigured ? (
          <p className="text-sm text-neutral-500">
            尚未配置百度应用（.env 缺 BAIDU_* 凭证），见 docs/PROJECT.md
            申请步骤。
          </p>
        ) : !status.connected ? (
          <div className="space-y-2">
            <p className="text-sm text-neutral-500">未连接网盘。</p>
            <Button asChild>
              <a href="/api/admin/baidu/authorize">连接百度网盘</a>
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-neutral-400">
              已连接 · 已同步 {status.syncedCount} / {status.totalPhotos} 张
              {pushing && "（推送中…）"}
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                disabled={
                  scanMutation.isPending || report?.status === "RUNNING"
                }
                onClick={() => scanMutation.mutate()}
                type="button"
                variant="outline"
              >
                <RefreshCw size={14} />
                {report?.status === "RUNNING" ? "扫描中…" : "立即检查网盘"}
              </Button>
              <Button
                disabled={pushAllMutation.isPending || pushing}
                onClick={() => setPushAllOpen(true)}
                type="button"
                variant="outline"
              >
                <UploadCloud size={14} />
                全量推送
              </Button>
              <Button
                disabled={disconnectMutation.isPending}
                onClick={() => setDisconnectOpen(true)}
                type="button"
                variant="ghost"
              >
                断开连接
              </Button>
            </div>

            <label className="flex items-center gap-2 text-sm text-neutral-400">
              <input
                checked={status.dailyScan}
                className="accent-white"
                onChange={(event) => onToggleDailyScan(event.target.checked)}
                type="checkbox"
              />
              每日凌晨自动扫描网盘增量
            </label>

            {report && report.status !== "RUNNING" && (
              <div className="rounded-lg border border-neutral-800 p-3 text-sm text-neutral-400">
                <p>
                  上次扫描（{new Date(report.scannedAt).toLocaleString()}）：
                  {report.status === "FAILED"
                    ? `失败 — ${report.error}`
                    : `待导入 ${report.pendingCount} 个，路径缓存刷新 ${report.pathsRefreshed} 条，母本丢失 ${report.masterLost.length} 张`}
                </p>
                {report.masterLost.length > 0 && (
                  <div className="mt-2 space-y-1.5 rounded-lg border border-red-900/60 bg-red-950/30 p-3">
                    <p className="font-medium text-red-400">
                      母本丢失（{report.masterLost.length}
                      ）—
                      网盘侧副本已被删除，本地也不再保存原件（母版唯一权威在网盘），无法自动恢复：
                    </p>
                    <p className="text-neutral-500">
                      请人工检查网盘回收站，或确认后删除站内照片并重新上传母本。
                    </p>
                    {report.masterLost.map((photo) => (
                      <div
                        className="flex flex-wrap items-center gap-2 text-sm text-red-300/90"
                        key={photo.photoId}
                      >
                        <span className="truncate">
                          {photo.filename}（{photo.publicId}）
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {status.pushFailures.length > 0 && (
              <div className="space-y-2 rounded-lg border border-red-900/60 p-3">
                <p className="text-sm text-red-400">
                  推送失败（重试 3 次耗尽，网盘上没有这些文件）：
                </p>
                {status.pushFailures.map((item) => (
                  <div
                    className="flex flex-wrap items-center gap-2 text-sm text-neutral-400"
                    key={item.id}
                  >
                    <span className="flex-1 truncate">
                      {item.filename}
                      <span className="ml-1 text-neutral-500">
                        {new Date(item.attemptedAt).toLocaleString()}{" "}
                        {item.errno !== null ? `errno ${item.errno} · ` : ""}
                        {item.error}
                      </span>
                    </span>
                    <Button
                      disabled={repushMutation.isPending}
                      onClick={() => repushMutation.mutate([item.photoId])}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <RotateCcw size={13} />
                      重推
                    </Button>
                    <Button
                      disabled={dismissFailureMutation.isPending}
                      onClick={() => dismissFailureMutation.mutate(item.id)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      忽略
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        confirmText="推送"
        description={`将 ${status ? status.totalPhotos - status.syncedCount : 0} 张未同步照片推送到网盘镜像？`}
        onConfirm={() => pushAllMutation.mutateAsync()}
        onOpenChange={setPushAllOpen}
        open={pushAllOpen}
        title="全量推送"
      />
      <ConfirmDialog
        confirmText="断开"
        description="断开后上传不再自动推送，确定？"
        onConfirm={() => disconnectMutation.mutateAsync()}
        onOpenChange={setDisconnectOpen}
        open={disconnectOpen}
        title="断开网盘连接"
      />
    </Card>
  );
}

/**
 * 待导入清单卡片（JIANGLIUER-102 归档卡片语义替换，ADR 0006）：
 * 下行扫描发现的未索引网盘图片在此陈列，可单个/整批导入为照片
 * （只登记进照片库，不进任何专辑；专辑组成在专辑编辑页挑图）。
 * 站内删除的照片网盘文件保留原位，回到这份清单；重新导入即恢复。
 */
function PendingImportSection() {
  const queryClient = useQueryClient();

  const statusQuery = useQuery({
    queryKey: ["netdisk-status"],
    queryFn: () => apiFetch<NetdiskStatus>("/admin/netdisk/status"),
  });

  const fsidsQuery = useQuery({
    queryKey: ["netdisk-synced-fsids"],
    queryFn: () => apiFetch<{ fsids: string[] }>("/admin/netdisk/synced-fsids"),
  });

  const importMutation = useMutation({
    mutationFn: (fsIds: string[]) => {
      const report = statusQuery.data?.scanReport;
      const entries = (report?.pendingFiles ?? [])
        .filter((file) => fsIds.includes(file.fsId))
        .map((file) => ({
          fsId: Number(file.fsId),
          path: file.path,
          serverFilename: file.filename,
          isDir: false,
          size: file.size,
        }));
      return apiFetch<unknown>("/admin/imports/baidu", {
        method: "POST",
        body: JSON.stringify({ entries }),
      });
    },
    onSuccess: (_data, fsIds) => {
      toast.success(`已创建导入任务（${fsIds.length} 项），照片进入照片库`);
      queryClient.invalidateQueries({ queryKey: ["import-jobs"] });
      queryClient.invalidateQueries({ queryKey: ["netdisk-synced-fsids"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const report = statusQuery.data?.scanReport;
  const syncedIds = new Set(fsidsQuery.data?.fsids ?? []);
  const files = (report?.pendingFiles ?? []).filter(
    (file) => !syncedIds.has(file.fsId),
  );
  const allPending = files.map((file) => file.fsId);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <Inbox size={15} />
          待导入清单
        </CardTitle>
      </CardHeader>
      <CardContent>
        {statusQuery.isPending || fsidsQuery.isPending ? (
          <p className="text-sm text-neutral-500">加载中…</p>
        ) : !report || report.status === "RUNNING" ? (
          <p className="text-sm text-neutral-500">
            {report?.status === "RUNNING"
              ? "扫描进行中…"
              : "还没有扫描报告——先在上方「立即检查网盘」触发一次扫描。"}
          </p>
        ) : files.length === 0 ? (
          <p className="text-sm text-neutral-500">
            暂无待导入文件。站内删除照片后，其网盘文件会回到这里；重新导入即恢复为照片。
          </p>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-neutral-400">
                源文件库中未被索引的图片共 {report.pendingCount} 个
                {report.pendingCount > report.pendingFiles.length &&
                  `（明细展示前 ${report.pendingFiles.length} 个）`}
                ，以下 {files.length} 个尚未导入：
              </p>
              <Button
                disabled={
                  importMutation.isPending ||
                  allPending.length === 0 ||
                  allPending.length > 500
                }
                onClick={() => importMutation.mutate(allPending)}
                size="sm"
                type="button"
              >
                全部导入（≤500）
              </Button>
            </div>
            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-lg border border-neutral-800 p-3">
              {files.map((file) => (
                <div
                  className="flex flex-wrap items-center gap-2 text-sm text-neutral-400"
                  key={file.fsId}
                >
                  <span className="flex-1 truncate font-mono text-xs">
                    {file.path}
                  </span>
                  <Button
                    disabled={importMutation.isPending}
                    onClick={() => importMutation.mutate([file.fsId])}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    导入
                  </Button>
                </div>
              ))}
            </div>
            <p className="text-xs text-neutral-600">
              导入只把文件登记为照片（不进任何专辑）；组成专辑请到专辑编辑页「添加照片」。
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * 托管文件卡片（ADR 0004 直接管理通道，语义不变）：
 * 网盘管理页直接上传的任意格式文件登记展示；解除托管后文件回到待导入清单。
 */
function ManagedFilesSection() {
  const queryClient = useQueryClient();
  const queryKey = ["netdisk-managed"];

  const managedQuery = useQuery({
    queryKey,
    queryFn: () => apiFetch<NetdiskManagedFiles>("/admin/netdisk/managed"),
  });

  const unmanageMutation = useMutation({
    mutationFn: (paths: string[]) =>
      apiFetch<{ removed: number }>("/admin/netdisk/managed/unmanage", {
        method: "POST",
        body: JSON.stringify({ paths }),
      }),
    onSuccess: ({ removed }) => {
      toast.success(
        `已解除 ${removed} 条托管登记，文件回到待导入状态（下次扫描进入待导入清单）`,
      );
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ["netdisk-status"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const [unmanageTarget, setUnmanageTarget] = useState<string | null>(null);

  const entries = managedQuery.data?.entries ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <KeyRound size={15} />
          托管文件（非照片直传）
        </CardTitle>
      </CardHeader>
      <CardContent>
        {managedQuery.isPending ? (
          <p className="text-sm text-neutral-500">加载中…</p>
        ) : entries.length === 0 ? (
          <p className="text-sm text-neutral-500">
            暂无托管文件。在网盘管理页直接上传的任意格式文件会登记在这里（不属于照片流程）。
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-neutral-400">
              {entries.length}{" "}
              个托管文件：不属于照片流程，扫描跳过、前台不可见。
            </p>
            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-lg border border-neutral-800 p-3">
              {entries.map((entry) => (
                <div
                  className="flex flex-wrap items-center gap-2 text-sm text-neutral-400"
                  key={entry.fsId}
                >
                  <span className="flex-1 truncate font-mono text-xs">
                    {entry.path}
                  </span>
                  <span className="text-xs text-neutral-500">
                    {new Date(entry.uploadedAt).toLocaleString()}
                  </span>
                  <Button
                    disabled={unmanageMutation.isPending}
                    onClick={() => setUnmanageTarget(entry.path)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    解除托管
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {unmanageTarget !== null && (
          <ConfirmDialog
            confirmText="解除托管"
            description={`解除后该文件不再被扫描跳过，将进入待导入清单（可导入为照片）。确定解除 ${unmanageTarget} 的托管？`}
            onConfirm={() => unmanageMutation.mutateAsync([unmanageTarget])}
            onOpenChange={(open) => {
              if (!open) setUnmanageTarget(null);
            }}
            open
            title="解除托管"
          />
        )}
      </CardContent>
    </Card>
  );
}

/** 字节数 → 易读占用（KB / MB，保留一位小数）。 */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

/**
 * 深度预计算可观测性卡片（JIANGLIUER-528 M4）：深度库存量与占用、队列深度、
 * 最近执行耗时/成功率/最近失败（内存窗口，重启清零）。仅超管设置页渲染。
 * 队列/DB 仍有在途任务时每 5s 轮询，空闲即停；队列不可用时降级显示「队列不可用」。
 */
function ParallaxStatsSection() {
  const queryKey = ["parallax-stats"];

  const statsQuery = useQuery({
    queryKey,
    queryFn: () => apiFetch<ParallaxStats>("/admin/photos/parallax/stats"),
    retry: false,
    refetchInterval: (query) => {
      const stats = query.state.data;
      if (!stats) return false;
      const queuePending = stats.queue
        ? stats.queue.waiting + stats.queue.active + stats.queue.delayed
        : 0;
      const depthPending = stats.depth.queued + stats.depth.processing;
      return queuePending + depthPending > 0 ? 5000 : false;
    },
  });

  const stats = statsQuery.data;
  const recent = stats?.recent;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <Activity size={15} />
          深度任务状态
        </CardTitle>
      </CardHeader>
      <CardContent>
        {statsQuery.isPending ? (
          <p className="text-sm text-neutral-500">加载中…</p>
        ) : statsQuery.isError && !stats ? (
          <div className="space-y-2">
            <p className="text-sm text-neutral-500">
              加载失败：{statsQuery.error?.message ?? "未知错误"}
            </p>
            <Button
              disabled={statsQuery.isFetching}
              onClick={() => {
                void statsQuery.refetch();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshCw size={13} />
              刷新
            </Button>
          </div>
        ) : stats ? (
          <div className="space-y-4 text-sm text-neutral-400">
            {statsQuery.isError && (
              <p className="text-xs text-red-400">
                刷新失败，保留上次数据：
                {statsQuery.error?.message ?? "未知错误"}
              </p>
            )}
            <div className="flex justify-end">
              <Button
                disabled={statsQuery.isFetching}
                onClick={() => {
                  void statsQuery.refetch();
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <RefreshCw size={13} />
                {statsQuery.isFetching ? "刷新中…" : "刷新"}
              </Button>
            </div>
            <div className="space-y-1">
              <p>
                深度图：总数 {stats.depth.total} · 就绪 {stats.depth.ready} ·
                排队 {stats.depth.queued} · 计算中 {stats.depth.processing} ·
                失败 {stats.depth.failed} · 占用{" "}
                {formatBytes(stats.depth.bytes)}
              </p>
              <p>
                {stats.queue
                  ? `队列：等待 ${stats.queue.waiting} · 处理中 ${stats.queue.active} · 延迟 ${stats.queue.delayed}`
                  : "队列不可用"}
              </p>
            </div>
            <div className="space-y-1">
              <p>
                最近执行：
                {recent && recent.total > 0
                  ? `共 ${recent.total} 次 · 成功 ${recent.succeeded} · 失败 ${recent.failed} · 成功率 ${
                      recent.successRate === null
                        ? "—"
                        : `${Math.round(recent.successRate * 100)}%`
                    } · 平均 ${
                      recent.avgDurationMs === null
                        ? "—"
                        : `${recent.avgDurationMs} ms`
                    } · P95 ${
                      recent.p95DurationMs === null
                        ? "—"
                        : `${recent.p95DurationMs} ms`
                    }`
                  : "服务启动后尚无执行记录"}
              </p>
              {recent?.lastFailure && (
                <p className="text-neutral-500">
                  最近失败：{new Date(recent.lastFailure.at).toLocaleString()} ·{" "}
                  {recent.lastFailure.photoId} · {recent.lastFailure.error}
                </p>
              )}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function BasicSection({
  settings,
  onSave,
  saving,
}: {
  settings: SiteSetting;
  onSave: (input: BasicSettingsValues) => void;
  saving: boolean;
}) {
  const form = useForm<BasicSettingsValues>({
    resolver: zodResolver(basicSettingsSchema),
    defaultValues: {
      siteName: settings.siteName,
      siteDescription: settings.siteDescription,
      about: settings.about,
      contactEmail: settings.contactEmail ?? "",
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>基本信息</CardTitle>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => onSave(values))}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="siteName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>站点名</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="contactEmail"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>联系邮箱</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="未填则前台不显示"
                        type="email"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <FormField
              control={form.control}
              name="siteDescription"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>站点简介</FormLabel>
                  <FormControl>
                    <Input
                      placeholder="一句话介绍（首页与分享卡片用）"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="about"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>关于页正文（空行分段）</FormLabel>
                  <FormControl>
                    <Textarea rows={6} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button disabled={saving} type="submit">
              保存
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

/** 删除尚未保存引用的平台二维码对象（孤儿清理；服务端会跳过已被保存引用的 key）。 */
function deleteSocialQrRequest(qrKey: string): Promise<void> {
  return apiFetch<void>("/admin/settings/social-qr", {
    method: "DELETE",
    body: JSON.stringify({ qrKey }),
    keepalive: true,
  });
}

function SocialLinksSection({
  initial,
  onSave,
  saving,
}: {
  initial: SocialLink[];
  onSave: (links: SocialLink[]) => void;
  saving: boolean;
}) {
  const form = useForm<SocialLinksFormInput, unknown, SocialLinksFormValues>({
    resolver: zodResolver(socialLinksFormSchema),
    defaultValues: {
      links: initial.map((link) => ({ ...link, qrKey: link.qrKey ?? null })),
    },
  });
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "links",
  });
  /** 本会话上传、尚未（确认）保存的二维码 key；替换/移除/卸载时清理，避免孤儿对象。 */
  const uploadedKeysRef = useRef<Set<string>>(new Set());
  const unmountedRef = useRef(false);

  const deleteUploadedQr = (qrKey: string | null | undefined) => {
    if (!qrKey || !uploadedKeysRef.current.has(qrKey)) return;
    uploadedKeysRef.current.delete(qrKey);
    void deleteSocialQrRequest(qrKey).catch(() => undefined);
  };

  useEffect(() => {
    const uploadedKeys = uploadedKeysRef.current;
    return () => {
      unmountedRef.current = true;
      const keys = [...uploadedKeys];
      uploadedKeys.clear();
      for (const qrKey of keys) {
        // 已保存的 key 服务端会跳过删除；未保存的在这里兜底清理
        void deleteSocialQrRequest(qrKey).catch(() => undefined);
      }
    };
  }, []);

  const uploadQrMutation = useMutation({
    mutationFn: ({ file }: { index: number; file: File }) => {
      const body = new FormData();
      body.append("file", file);
      return apiFetch<SocialQrUploadResult>("/admin/settings/social-qr", {
        method: "PUT",
        body,
      });
    },
    onSuccess: (result, { index }) => {
      if (unmountedRef.current) {
        // 上传返回前页面已卸载/保存完成：刚上传的对象未被引用的直接清理
        void deleteSocialQrRequest(result.qrKey).catch(() => undefined);
        return;
      }
      const links = form.getValues("links");
      if (index >= links.length) {
        // 等待上传期间该行已被删除：直接清理刚上传的对象
        void deleteSocialQrRequest(result.qrKey).catch(() => undefined);
        return;
      }
      const previousKey = links[index]?.qrKey;
      form.setValue(`links.${index}.qrKey`, result.qrKey, {
        shouldDirty: true,
      });
      uploadedKeysRef.current.add(result.qrKey);
      deleteUploadedQr(previousKey);
      toast.success("平台二维码已上传，保存后生效");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>社交平台</CardTitle>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => onSave(values.links))}
          >
            {fields.length === 0 && (
              <p className="text-sm text-neutral-500">还没有添加。</p>
            )}
            {fields.map((field, index) => (
              <div
                className="flex flex-wrap items-start gap-3 rounded-lg border border-neutral-800 p-3"
                key={field.id}
              >
                <FormField
                  control={form.control}
                  name={`links.${index}.platform`}
                  render={({ field: platformField }) => (
                    <FormItem className="w-36">
                      <Select
                        onValueChange={platformField.onChange}
                        value={platformField.value}
                      >
                        <FormControl>
                          <SelectTrigger aria-label="平台">
                            <SelectValue placeholder="平台" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {SOCIAL_PLATFORMS.map((platform) => (
                            <SelectItem key={platform.key} value={platform.key}>
                              {platform.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`links.${index}.username`}
                  render={({ field: usernameField }) => (
                    <FormItem className="min-w-40 flex-1">
                      <FormControl>
                        <Input
                          placeholder="平台用户名 / ID"
                          {...usernameField}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`links.${index}.qrKey`}
                  render={({ field: qrField }) => {
                    const qrKey = qrField.value;
                    const uploading =
                      uploadQrMutation.isPending &&
                      uploadQrMutation.variables?.index === index;
                    return (
                      <FormItem>
                        <div className="flex items-center gap-2">
                          {qrKey ? (
                            // biome-ignore lint/performance/noImgElement: 二维码走本地 /media，不走 next/image 优化
                            <img
                              alt="平台二维码"
                              className="h-16 w-16 rounded-lg border border-neutral-800 object-cover"
                              src={mediaUrl(qrKey)}
                            />
                          ) : (
                            <div className="flex h-16 w-16 items-center justify-center rounded-lg bg-neutral-900 px-1 text-center text-[10px] leading-tight text-neutral-600">
                              无二维码
                            </div>
                          )}
                          <div className="flex flex-col gap-1.5">
                            <Button
                              asChild
                              className="border-dashed"
                              size="sm"
                              variant="outline"
                            >
                              <label className="cursor-pointer">
                                {uploading
                                  ? "上传中…"
                                  : qrKey
                                    ? "更换二维码"
                                    : "上传二维码"}
                                <input
                                  accept="image/png,image/jpeg,image/webp"
                                  className="hidden"
                                  disabled={uploading}
                                  onChange={(event) => {
                                    const file = event.target.files?.[0];
                                    event.target.value = "";
                                    if (file) {
                                      uploadQrMutation.mutate({ index, file });
                                    }
                                  }}
                                  type="file"
                                />
                              </label>
                            </Button>
                            {qrKey ? (
                              <Button
                                disabled={uploading}
                                onClick={() => {
                                  const currentKey = qrField.value;
                                  qrField.onChange(null);
                                  deleteUploadedQr(currentKey);
                                }}
                                size="sm"
                                type="button"
                                variant="ghost"
                              >
                                移除二维码
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        <FormMessage />
                      </FormItem>
                    );
                  }}
                />
                <Button
                  aria-label="删除此平台"
                  className="mt-0"
                  disabled={uploadQrMutation.isPending}
                  onClick={() => {
                    const qrKey = form.getValues(`links.${index}.qrKey`);
                    remove(index);
                    deleteUploadedQr(qrKey);
                  }}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap gap-3">
              <Button
                disabled={fields.length >= 20}
                onClick={() =>
                  append({
                    platform: SOCIAL_PLATFORMS[0].key,
                    username: "",
                    qrKey: null,
                  })
                }
                type="button"
                variant="outline"
              >
                <Plus size={15} />
                添加一条
              </Button>
              <Button disabled={saving} type="submit">
                保存
              </Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

function QrSection({
  qrUrl,
  onUpload,
  uploading,
}: {
  qrUrl: string | null;
  onUpload: (file: File) => void;
  uploading: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <QrCode size={15} />
          微信二维码
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-4">
          {qrUrl ? (
            // biome-ignore lint/performance/noImgElement: 二维码走本地 /media，不走 next/image 优化
            <img
              alt="微信二维码"
              className="w-32 rounded-lg border border-neutral-800"
              src={qrUrl}
            />
          ) : (
            <div className="flex h-32 w-32 items-center justify-center rounded-lg bg-neutral-900 text-xs text-neutral-600">
              未上传
            </div>
          )}
          <Button asChild className="border-dashed" variant="outline">
            <label className="cursor-pointer">
              {uploading ? "上传中…" : "上传二维码"}
              <input
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) onUpload(file);
                }}
                type="file"
              />
            </label>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
