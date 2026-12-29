import { zodResolver } from "@hookform/resolvers/zod";
import {
  type BatchRebuildDepthMode,
  type BatchRebuildDepthResult,
  displayNameOf,
  type Photo,
  type UserSummary,
} from "@photo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Images,
  Pencil,
  RefreshCcw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DepthBadge } from "@/components/depth-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { useAuth } from "@/lib/auth";
import { createDepthPollTimer, summarizeDepths } from "@/lib/depth-poll";
import {
  batchSelectionAction,
  buildBatchDepthToast,
  sliceDepthBatch,
  withDepthBatchOverflow,
} from "@/lib/depth-toast";
import { AdminShell } from "@/lib/shell";

const ALL_TENANTS = "__all__";

const photoEditSchema = z.object({
  title: z.string().max(200),
  caption: z.string().max(2000),
  tags: z.string(),
});
type PhotoEditValues = z.infer<typeof photoEditSchema>;

function thumbUrl(photo: Photo): string | null {
  const thumb = photo.renditions.find((r) => r.variant === "THUMB");
  return thumb ? mediaUrl(thumb.key) : null;
}

/**
 * 超管照片库（ADR 0008）：显示全部租户照片（所有者标识 + 租户筛选），
 * 可改任意租户照片的元数据/标签、删除照片。
 */
export function PhotosPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isSuperAdmin = user?.role === "super_admin";
  const { tenantId } = useSearch({ from: "/authed/super/photos" });
  const [keyword, setKeyword] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Photo | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Photo | null>(null);
  const depthPollTimer = useMemo(() => createDepthPollTimer(), []);

  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: () => apiFetch<UserSummary[]>("/admin/users"),
  });

  const photosQuery = useQuery({
    queryKey: ["photos", tenantId ?? "all"],
    queryFn: () =>
      apiFetch<Photo[]>(
        tenantId
          ? `/admin/photos?tenantId=${encodeURIComponent(tenantId)}`
          : "/admin/photos",
      ),
    // 深度图在途时 2s 轮询本身就是重试：关掉 react-query 内部重试避免请求放大，
    // 连续失败 3 次退避 60s 探测，全部终态自动停止（见 lib/depth-poll.ts）。
    retry: false,
    refetchInterval: (query) => depthPollTimer(query.state),
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["photos"] });

  const deleteMutation = useMutation({
    mutationFn: (photoId: string) =>
      apiFetch<void>(`/admin/photos/${photoId}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("照片已删除，网盘文件保留原位");
      void invalidate();
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  interface DepthBatchVariables {
    mode: BatchRebuildDepthMode;
    photoIds: string[];
    overflow: number;
    fromSelection: boolean;
  }

  /** 批量深度入队：始终显式带当前范围目标 photoIds（绝不发无 scope 请求）。 */
  const batchDepthMutation = useMutation({
    mutationFn: ({ mode, photoIds }: DepthBatchVariables) =>
      apiFetch<BatchRebuildDepthResult>("/admin/photos/rebuild-depth/batch", {
        method: "POST",
        body: JSON.stringify({ photoIds, mode }),
      }),
    onSuccess: (result, variables) => {
      const toastResult = withDepthBatchOverflow(result, variables.overflow);
      const { level, message } = buildBatchDepthToast(toastResult);
      if (level === "success") {
        toast.success(message);
      } else if (level === "error") {
        toast.error(message);
      } else {
        toast(message);
      }
      if (variables.fromSelection) {
        const action = batchSelectionAction(
          variables.photoIds,
          result,
          variables.overflow,
        );
        if (action.type === "clear") {
          setSelected(new Set());
        } else if (action.type === "remove" && action.ids.length > 0) {
          setSelected((current) => {
            const next = new Set(current);
            for (const id of action.ids) {
              next.delete(id);
            }
            return next;
          });
        }
      }
      void invalidate();
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const tenants = usersQuery.data ?? [];
  const selectedTenant = tenantId
    ? tenants.find((item) => item.tenantId === tenantId)
    : undefined;

  const allPhotos = useMemo(() => photosQuery.data ?? [], [photosQuery.data]);

  const photos = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return allPhotos;
    return allPhotos.filter(
      (photo) =>
        (photo.title ?? "").toLowerCase().includes(kw) ||
        photo.publicId.toLowerCase().includes(kw) ||
        photo.ownerUsername.toLowerCase().includes(kw) ||
        (photo.ownerNickname ?? "").toLowerCase().includes(kw),
    );
  }, [allPhotos, keyword]);

  const selectedIds = useMemo(
    () =>
      photos.filter((photo) => selected.has(photo.id)).map((photo) => photo.id),
    [photos, selected],
  );
  const allSelected = photos.length > 0 && selectedIds.length === photos.length;
  const someSelected = selectedIds.length > 0 && !allSelected;

  const depthSummary = summarizeDepths(allPhotos);
  const depthPendingCount = depthSummary.missing + depthSummary.failed;
  const depthPercent =
    depthSummary.total > 0
      ? Math.round((depthSummary.ready / depthSummary.total) * 100)
      : 0;

  function enqueueDepthBatch(
    mode: BatchRebuildDepthMode,
    ids: string[],
    fromSelection: boolean,
  ) {
    if (ids.length === 0) return;
    const { photoIds, overflow } = sliceDepthBatch(ids);
    batchDepthMutation.mutate({ mode, photoIds, overflow, fromSelection });
  }

  function depthTargetIds(mode: "pending" | "failed"): string[] {
    if (mode === "failed") {
      return allPhotos
        .filter((photo) => photo.depth?.status === "FAILED")
        .map((photo) => photo.id);
    }
    return allPhotos
      .filter(
        (photo) => photo.depth === null || photo.depth.status === "FAILED",
      )
      .map((photo) => photo.id);
  }

  function toggleSelect(photoId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(photoId)) {
        next.delete(photoId);
      } else {
        next.add(photoId);
      }
      return next;
    });
  }

  function toggleSelectAll() {
    setSelected((current) => {
      const next = new Set(current);
      if (allSelected) {
        for (const photo of photos) {
          next.delete(photo.id);
        }
      } else {
        for (const photo of photos) {
          next.add(photo.id);
        }
      }
      return next;
    });
  }

  function selectTenant(value: string) {
    setSelected(new Set());
    void navigate({
      to: "/photos",
      search: value === ALL_TENANTS ? {} : { tenantId: value },
      replace: true,
    });
  }

  return (
    <AdminShell>
      <main className="mx-auto flex-1 w-full max-w-6xl space-y-6 p-4 sm:p-8">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-2xl font-medium">
            <Images size={22} />
            照片库
          </h1>
          <p className="text-sm text-neutral-500">
            显示全部租户的照片；可改元数据/标签、删除任意租户照片。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <Search
              className="absolute top-1/2 left-2.5 -translate-y-1/2 text-neutral-500"
              size={14}
            />
            <Input
              className="pl-8"
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="按标题、publicId 或所有者搜索"
              value={keyword}
            />
          </div>
          <div className="w-56">
            <Select
              onValueChange={selectTenant}
              value={tenantId ?? ALL_TENANTS}
            >
              <SelectTrigger>
                <SelectValue placeholder="全部租户" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_TENANTS}>全部租户</SelectItem>
                {tenants.map((item) => (
                  <SelectItem key={item.tenantId} value={item.tenantId}>
                    {item.nickname
                      ? `${item.nickname}（${item.username}）`
                      : item.username}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {photos.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex cursor-pointer items-center gap-1.5 text-sm text-neutral-400">
              <input
                aria-label="全选当前列表"
                checked={allSelected}
                className="h-4 w-4 accent-white"
                onChange={toggleSelectAll}
                ref={(element) => {
                  if (element) element.indeterminate = someSelected;
                }}
                type="checkbox"
              />
              全选当前列表
            </label>
            {selectedIds.length > 0 && (
              <>
                <span className="text-sm text-neutral-400">
                  已选 {selectedIds.length} 张
                </span>
                {isSuperAdmin && (
                  <Button
                    disabled={batchDepthMutation.isPending}
                    onClick={() => enqueueDepthBatch("all", selectedIds, true)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <RotateCcw size={13} />
                    重算深度（{selectedIds.length}）
                  </Button>
                )}
                <Button
                  onClick={() => setSelected(new Set())}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <X size={13} />
                  清空选择
                </Button>
              </>
            )}
          </div>
        )}

        {selectedTenant && (
          <p className="text-sm text-neutral-400">
            当前筛选：租户{" "}
            <span className="text-neutral-200">
              {displayNameOf(selectedTenant.nickname, selectedTenant.username)}
              {selectedTenant.nickname && `（${selectedTenant.username}）`}
            </span>
          </p>
        )}

        {/* 深度图整体进度面板（M5）：当前租户筛选范围有未就绪照片时才显示；全部就绪或空列表隐藏 */}
        {depthSummary.ready < depthSummary.total && (
          <div className="space-y-2 rounded-2xl border border-neutral-800 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-300">
                <span>深度图进度</span>
                <span className="text-neutral-500">
                  {depthSummary.ready}/{depthSummary.total} 就绪
                </span>
              </div>
              {isSuperAdmin && depthPendingCount > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    disabled={batchDepthMutation.isPending}
                    onClick={() =>
                      enqueueDepthBatch(
                        "pending",
                        depthTargetIds("pending"),
                        false,
                      )
                    }
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <RefreshCcw size={12} />
                    {depthPendingCount === depthSummary.failed &&
                    depthSummary.missing === 0
                      ? `重试失败（${depthPendingCount}）`
                      : `回填深度（${depthPendingCount}）`}
                  </Button>
                  {depthSummary.failed > 0 && depthSummary.missing > 0 && (
                    <Button
                      disabled={batchDepthMutation.isPending}
                      onClick={() =>
                        enqueueDepthBatch(
                          "failed",
                          depthTargetIds("failed"),
                          false,
                        )
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <RotateCcw size={12} />
                      重试失败（{depthSummary.failed}）
                    </Button>
                  )}
                </div>
              )}
            </div>
            <div
              aria-label="深度图就绪进度"
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={depthPercent}
              className="h-1.5 overflow-hidden rounded-full bg-neutral-800"
              role="progressbar"
            >
              <div
                className="h-full rounded-full bg-neutral-300 transition-all"
                style={{ width: `${depthPercent}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500">
              {depthSummary.queued > 0 && (
                <span>排队 {depthSummary.queued}</span>
              )}
              {depthSummary.processing > 0 && (
                <span>计算中 {depthSummary.processing}</span>
              )}
              {depthSummary.failed > 0 && (
                <span className="text-red-300">失败 {depthSummary.failed}</span>
              )}
              {depthSummary.missing > 0 && (
                <span>未生成 {depthSummary.missing}</span>
              )}
            </div>
          </div>
        )}

        {photosQuery.isPending && <p className="text-neutral-400">加载中…</p>}
        {photosQuery.isError && photosQuery.data === undefined && (
          <div className="flex flex-wrap items-center gap-3 text-sm text-red-400">
            <span>
              照片加载失败：{photosQuery.error?.message ?? "未知错误"}
            </span>
            <Button
              disabled={photosQuery.isFetching}
              onClick={() => {
                void photosQuery.refetch();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <RotateCcw size={12} />
              重试
            </Button>
          </div>
        )}
        {!photosQuery.isPending &&
          !(photosQuery.isError && photosQuery.data === undefined) &&
          photos.length === 0 && (
            <p className="text-neutral-500">该筛选下没有照片。</p>
          )}

        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {photos.map((photo) => {
            const url = thumbUrl(photo);
            const isSelected = selected.has(photo.id);
            return (
              <li
                className={`group relative overflow-hidden rounded-xl border ${
                  isSelected ? "border-white" : "border-neutral-800"
                }`}
                key={photo.id}
              >
                {url ? (
                  // biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化
                  <img
                    alt={photo.title ?? "照片"}
                    className="aspect-square w-full object-cover"
                    src={url}
                  />
                ) : (
                  <div className="flex aspect-square items-center justify-center text-neutral-600">
                    无预览
                  </div>
                )}

                {/* 选择框 */}
                <label className="absolute top-2 left-2 flex cursor-pointer items-center">
                  <input
                    aria-label={`选择 ${photo.title ?? photo.publicId}`}
                    checked={isSelected}
                    className="h-4 w-4 accent-white"
                    onChange={() => toggleSelect(photo.id)}
                    type="checkbox"
                  />
                </label>

                {/* 右上角徽标堆叠：所有者 + 深度图状态 */}
                <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
                  <Badge title={photo.ownerUsername} variant="secondary">
                    {displayNameOf(photo.ownerNickname, photo.ownerUsername)}
                  </Badge>
                  <DepthBadge depth={photo.depth} />
                </div>
                <div className="space-y-1 border-t border-neutral-800 p-2">
                  <p className="truncate text-sm text-neutral-200">
                    {photo.title ?? "未命名"}
                  </p>
                  <p className="truncate text-xs text-neutral-500">
                    {photo.publicId}
                  </p>
                  {photo.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {photo.tags.map((tag) => (
                        <Badge key={tag.id} variant="outline">
                          {tag.name}
                        </Badge>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-1.5 pt-1">
                    <Button
                      onClick={() => setEditing(photo)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Pencil size={12} />
                      编辑
                    </Button>
                    <Button
                      disabled={deleteMutation.isPending}
                      onClick={() => setDeleteTarget(photo)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      <Trash2 size={12} />
                      删除
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>

        {editing && (
          <PhotoEditDialog
            key={editing.id}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              void invalidate();
            }}
            photo={editing}
          />
        )}

        {deleteTarget && (
          <ConfirmDialog
            danger
            confirmText="删除"
            description={`将删除这张照片（所有者 ${displayNameOf(deleteTarget.ownerNickname, deleteTarget.ownerUsername)}）的站内索引，网盘文件原地保留并回到待导入清单。`}
            onConfirm={() => deleteMutation.mutateAsync(deleteTarget.id)}
            onOpenChange={(open) => {
              if (!open) setDeleteTarget(null);
            }}
            open
            title="删除照片"
          />
        )}
      </main>
    </AdminShell>
  );
}

function PhotoEditDialog({
  photo,
  onClose,
  onSaved,
}: {
  photo: Photo;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<PhotoEditValues>({
    resolver: zodResolver(photoEditSchema),
    defaultValues: {
      title: photo.title ?? "",
      caption: photo.caption ?? "",
      tags: photo.tags.map((tag) => tag.name).join(" "),
    },
  });

  const mutation = useMutation({
    mutationFn: async (values: PhotoEditValues) => {
      await apiFetch(`/admin/photos/${photo.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: values.title.trim() || null,
          caption: values.caption.trim() || null,
        }),
      });
      await apiFetch(`/admin/photos/${photo.id}/tags`, {
        method: "PUT",
        body: JSON.stringify({
          names: values.tags.split(/\s+/).filter(Boolean),
        }),
      });
    },
    onSuccess: () => {
      toast.success("照片已保存");
      onSaved();
    },
    onError: (err: Error) => {
      setServerError(err.message);
    },
  });

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            编辑照片 <span className="text-neutral-500">{photo.publicId}</span>
            <span className="ml-2 text-xs text-neutral-500">
              所有者 {displayNameOf(photo.ownerNickname, photo.ownerUsername)}
            </span>
          </DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => {
              setServerError(null);
              mutation.mutate(values);
            })}
          >
            <FormField
              control={form.control}
              name="title"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>标题</FormLabel>
                  <FormControl>
                    <Input maxLength={200} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="tags"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>标签（空格分隔）</FormLabel>
                  <FormControl>
                    <Input placeholder="风景 街拍" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="caption"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>说明</FormLabel>
                  <FormControl>
                    <Textarea maxLength={2000} rows={3} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {serverError && (
              <p className="text-sm text-red-400">{serverError}</p>
            )}
            <DialogFooter>
              <Button onClick={onClose} type="button" variant="ghost">
                取消
              </Button>
              <Button disabled={mutation.isPending} type="submit">
                {mutation.isPending ? "保存中…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
