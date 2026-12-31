import { zodResolver } from "@hookform/resolvers/zod";
import {
  type Album,
  type BatchRebuildDepthInput,
  type BatchRebuildDepthResult,
  displayNameOf,
  formatExifLine,
  type ResolvedPhotoParallax,
} from "@photo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  ChevronDown,
  ChevronUp,
  Crown,
  EyeOff,
  Globe,
  ImageMinus,
  ImagePlus,
  Images,
  Pencil,
  QrCode,
  RefreshCcw,
  RotateCcw,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DepthBadge } from "@/components/depth-badge";
import { ParallaxViewer } from "@/components/parallax-viewer";
import { PhotoLightbox } from "@/components/photo-lightbox";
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
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, mediaUrl } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { createDepthPollTimer, summarizeDepths } from "@/lib/depth-poll";
import { buildBatchDepthToast } from "@/lib/depth-toast";
import {
  AdminShell,
  type AlbumPhotoRow,
  useFeaturedIds,
  useInvalidateAlbum,
} from "@/lib/shell";
import { AlbumAddPhotosDialog } from "./album-add-photos-dialog";
import { ImportJobBanner } from "./import-job-banner";
import { QrDialog } from "./qr-dialog";

const photoEditSchema = z.object({
  title: z.string().max(200),
  caption: z.string().max(2000),
  tags: z.string(),
});
type PhotoEditValues = z.infer<typeof photoEditSchema>;

const editAlbumSchema = z.object({
  title: z.string().trim().min(1, "标题不能为空").max(200, "标题最长 200 字"),
  description: z.string().max(2000, "描述最长 2000 字"),
});
type EditAlbumValues = z.infer<typeof editAlbumSchema>;
/** PATCH /admin/albums/:id 的标题/描述载荷；描述留空归一化为 null 清空。 */
type EditAlbumInput = { title: string; description: string | null };

function thumbUrl(photo: AlbumPhotoRow): string | null {
  const thumb = photo.renditions.find((r) => r.variant === "THUMB");
  return thumb ? mediaUrl(thumb.key) : null;
}

export function AlbumDetailPage() {
  const { albumId } = useParams({ from: "/authed/albums/$albumId" });

  return (
    <AdminShell>
      <AlbumDetail albumId={albumId} />
    </AdminShell>
  );
}

function AlbumDetail({ albumId }: { albumId: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isSuperAdmin = user?.role === "super_admin";
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<AlbumPhotoRow | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const [parallax, setParallax] = useState<{
    photoId: string;
    src: string;
    alt: string;
    title: string | null;
    caption: string | null;
    exif: string | null;
    width: number;
    height: number;
  } | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchRemoveOpen, setBatchRemoveOpen] = useState(false);
  const [deletePhotoId, setDeletePhotoId] = useState<string | null>(null);
  const [deleteAlbumOpen, setDeleteAlbumOpen] = useState(false);

  const invalidate = useInvalidateAlbum(albumId);
  const depthPollTimer = useMemo(() => createDepthPollTimer(), []);

  const albumQuery = useQuery({
    queryKey: ["album", albumId],
    queryFn: () => apiFetch<Album>(`/admin/albums/${albumId}`),
  });

  const photosQuery = useQuery({
    queryKey: ["album-photos", albumId],
    queryFn: () => apiFetch<AlbumPhotoRow[]>(`/admin/albums/${albumId}/photos`),
    // 深度图在途时 2s 轮询本身就是重试：关掉 react-query 内部重试避免请求放大，
    // 连续失败 3 次退避 60s 探测，全部终态自动停止（见 depth-poll.ts）。
    retry: false,
    refetchInterval: (query) => depthPollTimer(query.state),
  });

  const featuredIds = useFeaturedIds();

  const fail = (err: Error) => {
    setError(err.message);
    toast.error(err.message);
  };

  /** 上传到照片库（不进专辑；上传后用「添加照片」挑进专辑）。 */
  const uploadMutation = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        const form = new FormData();
        form.append("file", file);
        await apiFetch("/admin/photos/upload", {
          method: "POST",
          body: form,
        });
      }
      return files.length;
    },
    onSuccess: (count) => {
      toast.success(`已上传 ${count} 张到照片库（用「添加照片」挑进本专辑）`);
      invalidate();
    },
    onError: fail,
  });

  /** 删除照片 = 移除索引（网盘文件原地保留，回到待导入状态）。 */
  const deleteMutation = useMutation({
    mutationFn: (photoId: string) =>
      apiFetch<void>(`/admin/photos/${photoId}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("照片已删除，网盘文件保留原位");
      invalidate();
    },
    onError: fail,
  });

  /** 删除专辑 = 站内下架（成员关系解除，照片保留在照片库）。 */
  const deleteAlbumMutation = useMutation({
    mutationFn: () =>
      apiFetch<void>(`/admin/albums/${albumId}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("专辑已删除，照片保留在照片库");
      invalidate();
      navigate({ to: "/albums" });
    },
    onError: fail,
  });

  const batchDeleteMutation = useMutation({
    mutationFn: (photoIds: string[]) =>
      apiFetch<{ deleted: number }>("/admin/photos/batch-delete", {
        method: "POST",
        body: JSON.stringify({ photoIds }),
      }),
    onSuccess: ({ deleted }) => {
      toast.success(`已删除 ${deleted} 张照片，网盘文件保留原位`);
      setSelected(new Set());
      invalidate();
    },
    onError: fail,
  });

  /** 批量移出专辑：只拆成员关系，照片保留在照片库。 */
  const batchRemoveMutation = useMutation({
    mutationFn: (photoIds: string[]) =>
      apiFetch<void>(`/admin/albums/${albumId}/photos/remove`, {
        method: "POST",
        body: JSON.stringify({ photoIds }),
      }),
    onSuccess: () => {
      toast.success("已移出专辑（照片保留在照片库）");
      setSelected(new Set());
      invalidate();
    },
    onError: fail,
  });

  const reorderMutation = useMutation({
    mutationFn: (photoIds: string[]) =>
      apiFetch<void>(`/admin/albums/${albumId}/photos/reorder`, {
        method: "POST",
        body: JSON.stringify({ photoIds }),
      }),
    onSuccess: () => {
      toast.success("排序已保存");
      invalidate();
    },
    onError: fail,
  });

  const coverMutation = useMutation({
    mutationFn: (coverPhotoId: string) =>
      apiFetch<Album>(`/admin/albums/${albumId}`, {
        method: "PATCH",
        body: JSON.stringify({ coverPhotoId }),
      }),
    onSuccess: () => {
      toast.success("封面已设置");
      invalidate();
    },
    onError: fail,
  });

  const visibilityMutation = useMutation({
    mutationFn: (visibility: "PUBLIC" | "UNLISTED") =>
      apiFetch<Album>(`/admin/albums/${albumId}`, {
        method: "PATCH",
        body: JSON.stringify({ visibility }),
      }),
    onSuccess: (album) => {
      toast.success(
        album.visibility === "PUBLIC" ? "专辑已公开" : "专辑已设为仅链接可见",
      );
      invalidate();
    },
    onError: fail,
  });

  /** 编辑专辑标题/描述：纯站内更新，成功后立即更新缓存并失效相关查询。 */
  const editAlbumMutation = useMutation({
    mutationFn: (input: EditAlbumInput) =>
      apiFetch<Album>(`/admin/albums/${albumId}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["album", albumId], updated);
      toast.success("专辑已保存");
      setEditOpen(false);
      invalidate();
    },
    onError: fail,
  });

  /** 轮换分享 token：旧分享链接立即失效（公开链接不受影响）。 */
  const rotateShareTokenMutation = useMutation({
    mutationFn: () =>
      apiFetch<Album>(`/admin/albums/${albumId}/share-token`, {
        method: "POST",
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["album", albumId], updated);
      toast.success("分享链接已轮换，旧链接已失效");
      invalidate();
    },
    onError: fail,
  });

  const addFeaturedMutation = useMutation({
    mutationFn: (photoId: string) =>
      apiFetch("/admin/featured", {
        method: "PUT",
        body: JSON.stringify({ photoIds: [...featuredIds, photoId] }),
      }),
    onSuccess: () => {
      toast.success("已加入精选");
      invalidate();
    },
    onError: fail,
  });

  const photos = photosQuery.data ?? [];
  const depthSummary = summarizeDepths(photos);
  const depthPendingCount = depthSummary.missing + depthSummary.failed;
  const depthPercent =
    depthSummary.total > 0
      ? Math.round((depthSummary.ready / depthSummary.total) * 100)
      : 0;
  const parallaxPhoto = parallax
    ? (photos.find((photo) => photo.id === parallax.photoId) ?? null)
    : null;
  const memberIds = useMemo(
    () => new Set(photos.map((photo) => photo.id)),
    [photos],
  );

  // 照片被删后关闭视差查看器（invalidate 后 photos 不再含该照片）
  useEffect(() => {
    if (parallax && !parallaxPhoto) {
      setParallax(null);
    }
  }, [parallax, parallaxPhoto]);

  /** 从网盘重建展示变体（本地 thumb/display 丢失或损坏时修复，ADR 0005）。 */
  const rebuildMutation = useMutation({
    mutationFn: (photoId: string) =>
      apiFetch(`/admin/photos/${photoId}/rebuild-renditions`, {
        method: "POST",
      }),
    onSuccess: () => {
      toast.success("已从网盘重建变体");
      invalidate();
    },
    onError: fail,
  });

  /** 灯箱数据：DISPLAY 大图（1600px，无则 null，点击时跳过打开）。 */
  const lightboxPhotos = photos.map((photo) => {
    const display = photo.renditions.find((r) => r.variant === "DISPLAY");
    return {
      url: display ? mediaUrl(display.key) : null,
      title: photo.title,
      caption: photo.caption,
    };
  });

  function move(photoId: string, delta: -1 | 1) {
    const index = photos.findIndex((photo) => photo.id === photoId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= photos.length) return;
    const next = [...photos];
    [next[index], next[target]] = [next[target], next[index]];
    reorderMutation.mutate(next.map((photo) => photo.id));
  }

  /** 重算深度图：强制新代入队 parallax-depth（M1 已有接口）。 */
  const rebuildDepthMutation = useMutation({
    mutationFn: (photoId: string) =>
      apiFetch(`/admin/photos/${photoId}/rebuild-depth`, {
        method: "POST",
      }),
    onSuccess: () => {
      toast.success("已入队重算深度图");
      invalidate();
    },
    onError: fail,
  });

  /** 批量回填/重试/重算深度图（M4）：返回计数允许部分成功，成功后轮询自动接管。 */
  const batchDepthMutation = useMutation({
    mutationFn: (input: BatchRebuildDepthInput) =>
      apiFetch<BatchRebuildDepthResult>("/admin/photos/rebuild-depth/batch", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: (result, input) => {
      const { level, message } = buildBatchDepthToast(result);
      if (level === "success") {
        toast.success(message);
      } else if (level === "error") {
        toast.error(message);
      } else {
        toast(message);
      }
      // 选中照片批量重算全部入队成功（无失败无剩余）时清空选择；有失败或剩余保留便于重试/再点
      if (
        input.photoIds !== undefined &&
        result.failed === 0 &&
        result.remaining === 0
      ) {
        setSelected(new Set());
      }
      invalidate();
    },
    onError: fail,
  });

  /** 保存照片视差参数；null = 恢复应用默认（JSONB 清空）。 */
  const saveParallaxMutation = useMutation({
    mutationFn: ({
      photoId,
      params,
    }: {
      photoId: string;
      params: ResolvedPhotoParallax | null;
    }) =>
      apiFetch(`/admin/photos/${photoId}`, {
        method: "PATCH",
        body: JSON.stringify({ parallax: params }),
      }),
    onSuccess: (_data, { params }) => {
      toast.success(params === null ? "已恢复默认参数" : "视差参数已保存");
      invalidate();
    },
    onError: fail,
  });

  function openParallax(photo: AlbumPhotoRow) {
    const display = photo.renditions.find((r) => r.variant === "DISPLAY");
    if (!display) return;
    setParallax({
      photoId: photo.id,
      src: mediaUrl(display.key),
      alt: photo.title ?? "照片",
      title: photo.title,
      caption: photo.caption,
      exif: formatExifLine(photo.exif),
      width: display.width,
      height: display.height,
    });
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

  function handleFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    setError(null);
    uploadMutation.mutate(files);
  }

  const album = albumQuery.data;

  return (
    <main className="mx-auto flex-1 w-full max-w-6xl space-y-6 p-4 sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1 break-words">
          <Link
            className="text-sm text-neutral-500 hover:text-white"
            to="/albums"
          >
            ← 全部专辑
          </Link>
          <h1 className="text-2xl font-medium">{album?.title ?? "加载中…"}</h1>
          {album?.description && (
            <p className="max-w-2xl whitespace-pre-wrap break-words text-sm text-neutral-400">
              {album.description}
            </p>
          )}
          {album && (
            <p className="text-sm text-neutral-500">
              {album.visibility === "PUBLIC" ? "公开" : "仅链接"} ·{" "}
              {album.photoCount} 张照片 · 封面：
              {album.coverPhotoId ? "手动设置" : "第一张"}
              {isSuperAdmin && (
                <>
                  {" "}
                  · 所有者：
                  <span className="text-neutral-300">
                    {displayNameOf(album.ownerNickname, album.ownerUsername)}
                  </span>
                </>
              )}
            </p>
          )}
        </div>
        {album && (
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <Button
              onClick={() => setEditOpen(true)}
              type="button"
              variant="outline"
            >
              <Pencil size={15} />
              编辑
            </Button>
            <Button
              onClick={() => setShowQr(true)}
              type="button"
              variant="outline"
            >
              <QrCode size={15} />
              二维码
            </Button>
            <Button
              disabled={visibilityMutation.isPending}
              onClick={() =>
                visibilityMutation.mutate(
                  album.visibility === "PUBLIC" ? "UNLISTED" : "PUBLIC",
                )
              }
              type="button"
              variant={album.visibility === "PUBLIC" ? "outline" : "default"}
            >
              {album.visibility === "PUBLIC" ? (
                <>
                  <EyeOff size={15} />
                  取消公开
                </>
              ) : (
                <>
                  <Globe size={15} />
                  发布（公开）
                </>
              )}
            </Button>
            <Button
              disabled={deleteAlbumMutation.isPending}
              onClick={() => setDeleteAlbumOpen(true)}
              type="button"
              variant="ghost"
            >
              <Trash2 size={15} />
              删除专辑
            </Button>
          </div>
        )}
      </div>

      {/* 最近导入任务进度横幅（导入只入照片库，完成后到这里挑图） */}
      <ImportJobBanner />

      {/* 上传 + 挑图 + 批量操作工具栏 */}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() => setShowPicker(true)}
          type="button"
          variant="default"
        >
          <Images size={15} />
          添加照片
        </Button>

        <Button asChild className="border-dashed" variant="outline">
          <label className="cursor-pointer">
            <ImagePlus size={15} />
            {uploadMutation.isPending ? "上传中…" : "上传到照片库"}
            <input
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              multiple
              onChange={handleFilesSelected}
              ref={fileInputRef}
              type="file"
            />
          </label>
        </Button>

        {selected.size > 0 && (
          <>
            <span className="text-sm text-neutral-400">
              已选 {selected.size} 张
            </span>
            <Button
              disabled={batchRemoveMutation.isPending}
              onClick={() => setBatchRemoveOpen(true)}
              type="button"
              variant="outline"
            >
              <ImageMinus size={15} />
              移出专辑
            </Button>
            {isSuperAdmin && (
              <Button
                disabled={batchDepthMutation.isPending}
                onClick={() =>
                  batchDepthMutation.mutate({
                    photoIds: [...selected],
                    mode: "all",
                  })
                }
                type="button"
                variant="outline"
              >
                <RotateCcw size={15} />
                重算深度
              </Button>
            )}
            <Button
              disabled={batchDeleteMutation.isPending}
              onClick={() => setBatchDeleteOpen(true)}
              type="button"
              variant="destructive"
            >
              <Trash2 size={15} />
              删除照片
            </Button>
            <Button
              onClick={() => setSelected(new Set())}
              type="button"
              variant="ghost"
            >
              <X size={14} />
              清除选择
            </Button>
          </>
        )}
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}

      {/* 深度图整体进度面板（M4）：有未就绪照片（排队/计算中/失败/未生成）时才显示；全部就绪或空专辑隐藏。只读进度对登录用户可见，批量操作仅超管 */}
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
                    batchDepthMutation.mutate({ albumId, mode: "pending" })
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
                      batchDepthMutation.mutate({ albumId, mode: "failed" })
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
            {depthSummary.queued > 0 && <span>排队 {depthSummary.queued}</span>}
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

      {album && (
        <QrDialog
          album={album}
          onOpenChange={setShowQr}
          onRotateShareToken={() => rotateShareTokenMutation.mutateAsync()}
          open={showQr}
          rotating={rotateShareTokenMutation.isPending}
        />
      )}

      {album && editOpen && (
        <EditAlbumDialog
          initialDescription={album.description}
          initialTitle={album.title}
          key={album.id}
          onClose={() => setEditOpen(false)}
          onSave={(input) => editAlbumMutation.mutate(input)}
          pending={editAlbumMutation.isPending}
        />
      )}

      <AlbumAddPhotosDialog
        albumId={albumId}
        albumTenantId={album?.tenantId ?? user?.tenantId ?? ""}
        memberIds={memberIds}
        onChanged={invalidate}
        onOpenChange={setShowPicker}
        open={showPicker}
      />

      <ConfirmDialog
        danger
        confirmText="删除"
        description={`将删除选中的 ${selected.size} 张照片的站内索引，网盘文件原地保留并回到待导入清单。`}
        onConfirm={() => batchDeleteMutation.mutateAsync([...selected])}
        onOpenChange={setBatchDeleteOpen}
        open={batchDeleteOpen}
        title="删除照片"
      />

      <ConfirmDialog
        confirmText="移出"
        description={`将选中的 ${selected.size} 张照片移出本专辑（只拆成员关系，照片保留在照片库）。`}
        onConfirm={() => batchRemoveMutation.mutateAsync([...selected])}
        onOpenChange={setBatchRemoveOpen}
        open={batchRemoveOpen}
        title="移出专辑"
      />

      {deletePhotoId !== null && (
        <ConfirmDialog
          danger
          confirmText="删除"
          description="将删除这张照片的站内索引，网盘文件原地保留并回到待导入清单；重新导入即可恢复。"
          onConfirm={() => deleteMutation.mutateAsync(deletePhotoId)}
          onOpenChange={(open) => {
            if (!open) setDeletePhotoId(null);
          }}
          open
          title="删除照片"
        />
      )}

      {album && (
        <ConfirmDialog
          danger
          confirmText="删除"
          description={`专辑与分享链接将一并下架，成员关系解除；${album.photoCount} 张照片保留在照片库，网盘文件不动，不可恢复专辑本身。`}
          onConfirm={() => deleteAlbumMutation.mutateAsync()}
          onOpenChange={setDeleteAlbumOpen}
          open={deleteAlbumOpen}
          title={`删除专辑「${album.title}」`}
        />
      )}

      {/* 大图灯箱 */}
      {viewing !== null && (
        <PhotoLightbox
          index={viewing}
          photos={lightboxPhotos}
          onClose={() => setViewing(null)}
          onNavigate={setViewing}
        />
      )}

      {/* 视差渲染全屏查看器（未就绪走在线预览，可调参并保存） */}
      {parallax && parallaxPhoto && (
        <ParallaxViewer
          alt={parallax.alt}
          caption={parallax.caption}
          depthError={parallaxPhoto.depth?.error ?? null}
          depthSrc={
            parallaxPhoto.depth?.status === "READY" && parallaxPhoto.depth.key
              ? mediaUrl(parallaxPhoto.depth.key)
              : null
          }
          depthStatus={parallaxPhoto.depth?.status ?? null}
          exif={parallax.exif}
          onClose={() => setParallax(null)}
          onRebuildDepth={
            isSuperAdmin
              ? () => rebuildDepthMutation.mutate(parallaxPhoto.id)
              : undefined
          }
          onSaveParams={async (params) => {
            await saveParallaxMutation.mutateAsync({
              photoId: parallaxPhoto.id,
              params,
            });
          }}
          params={parallaxPhoto.parallax ?? null}
          rebuildPending={rebuildDepthMutation.isPending}
          savePending={saveParallaxMutation.isPending}
          src={parallax.src}
          height={parallax.height}
          title={parallax.title}
          width={parallax.width}
        />
      )}

      {/* 照片编辑面板 */}
      {editing && (
        <PhotoEditPanel
          key={editing.id}
          onCancel={() => setEditing(null)}
          photo={editing}
          onSaved={() => {
            setEditing(null);
            invalidate();
          }}
        />
      )}

      {photosQuery.isPending && <p className="text-neutral-400">加载中…</p>}
      {photosQuery.isError && photos.length === 0 && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-red-400">
          <span>照片加载失败：{photosQuery.error?.message ?? "未知错误"}</span>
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
      {photos.length === 0 &&
        !photosQuery.isPending &&
        !photosQuery.isError && (
          <p className="text-neutral-500">
            还没有成员照片，点「添加照片」从照片库、本机或网盘添加。
          </p>
        )}

      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {photos.map((photo, index) => {
          const url = thumbUrl(photo);
          const display = photo.renditions.find((r) => r.variant === "DISPLAY");
          const canParallax = display !== undefined;
          const isSelected = selected.has(photo.id);
          const isCover = album?.coverPhotoId === photo.id;
          return (
            <li
              className={`group relative overflow-hidden rounded-xl border ${
                isSelected ? "border-white" : "border-neutral-800"
              }`}
              key={photo.id}
            >
              {url ? (
                <button
                  className="block w-full cursor-zoom-in"
                  onClick={() => {
                    if (lightboxPhotos[index].url) setViewing(index);
                  }}
                  type="button"
                >
                  {/* biome-ignore lint/performance/noImgElement: 图 URL 来自 API rendition（本地 /media），不走 next/image 优化 */}
                  <img
                    alt={photo.title ?? "照片"}
                    className="aspect-square w-full object-cover"
                    src={url}
                  />
                </button>
              ) : (
                <div className="flex aspect-square items-center justify-center text-neutral-600">
                  无预览
                </div>
              )}

              {/* 选择框 */}
              <label className="absolute top-2 left-2 flex cursor-pointer items-center">
                <input
                  checked={isSelected}
                  className="h-4 w-4 accent-white"
                  onChange={() => toggleSelect(photo.id)}
                  type="checkbox"
                />
              </label>

              {/* 右上角徽标堆叠：封面/所有者 + 深度图状态；限宽避让左上角选择框，
                  长昵称截断不撑出卡片、不挡选择框点击 */}
              <div className="absolute top-2 right-2 flex max-w-[calc(100%-2.5rem)] flex-col items-end gap-1">
                {isCover && <Badge variant="secondary">封面</Badge>}
                {isSuperAdmin && !isCover && (
                  <Badge
                    className="max-w-full"
                    title={photo.ownerUsername}
                    variant="secondary"
                  >
                    <span className="min-w-0 truncate">
                      {displayNameOf(photo.ownerNickname, photo.ownerUsername)}
                    </span>
                  </Badge>
                )}
                <DepthBadge depth={photo.depth} />
              </div>

              {/* 操作按钮：手机无常显 hover，小屏直接展示（紧凑尺寸，320px 下不遮挡选择框） */}
              <div className="absolute inset-x-0 bottom-0 flex flex-wrap gap-0.5 bg-black/70 p-1 sm:hidden sm:group-hover:flex">
                <Button
                  aria-label="上移"
                  className="rounded border border-neutral-600"
                  disabled={index === 0}
                  onClick={() => move(photo.id, -1)}
                  size="icon-sm"
                  type="button"
                  variant="outline"
                >
                  <ChevronUp size={12} />
                </Button>
                <Button
                  aria-label="下移"
                  className="rounded border border-neutral-600"
                  disabled={index === photos.length - 1}
                  onClick={() => move(photo.id, 1)}
                  size="icon-sm"
                  type="button"
                  variant="outline"
                >
                  <ChevronDown size={12} />
                </Button>
                <Button
                  aria-label="编辑"
                  className="rounded border border-neutral-600"
                  onClick={() => setEditing(photo)}
                  size="icon-sm"
                  type="button"
                  variant="outline"
                >
                  <Pencil size={12} />
                </Button>
                {canParallax && (
                  <Button
                    aria-label="视差渲染"
                    className="rounded border border-neutral-600"
                    onClick={() => openParallax(photo)}
                    size="icon-sm"
                    type="button"
                    variant="outline"
                  >
                    <Sparkles size={12} />
                  </Button>
                )}
                <Button
                  aria-label="设封面"
                  className="rounded border border-neutral-600"
                  disabled={isCover}
                  onClick={() => coverMutation.mutate(photo.id)}
                  size="icon-sm"
                  type="button"
                  variant="outline"
                >
                  <Crown size={12} />
                </Button>
                {isSuperAdmin && photo.tenantId === user?.tenantId && (
                  <Button
                    aria-label="入精选"
                    className="rounded border border-neutral-600"
                    disabled={featuredIds.has(photo.id)}
                    onClick={() => addFeaturedMutation.mutate(photo.id)}
                    size="icon-sm"
                    type="button"
                    variant="outline"
                  >
                    <Star size={12} />
                  </Button>
                )}
                {isSuperAdmin && (
                  <Button
                    aria-label="从网盘重建变体"
                    className="rounded border border-neutral-600"
                    disabled={rebuildMutation.isPending}
                    onClick={() => rebuildMutation.mutate(photo.id)}
                    size="icon-sm"
                    type="button"
                    variant="outline"
                  >
                    <RefreshCcw size={12} />
                  </Button>
                )}
                <Button
                  aria-label="移出专辑"
                  className="rounded border border-neutral-600"
                  disabled={batchRemoveMutation.isPending}
                  onClick={() => batchRemoveMutation.mutate([photo.id])}
                  size="icon-sm"
                  type="button"
                  variant="outline"
                >
                  <ImageMinus size={12} />
                </Button>
                <Button
                  aria-label="删除"
                  className="rounded border border-neutral-600"
                  disabled={deleteMutation.isPending}
                  onClick={() => setDeletePhotoId(photo.id)}
                  size="icon-sm"
                  type="button"
                  variant="outline"
                >
                  <Trash2 size={12} />
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </main>
  );
}

function EditAlbumDialog({
  initialTitle,
  initialDescription,
  onClose,
  onSave,
  pending,
}: {
  initialTitle: string;
  initialDescription: string | null;
  onClose: () => void;
  onSave: (input: EditAlbumInput) => void;
  pending: boolean;
}) {
  const form = useForm<EditAlbumValues>({
    resolver: zodResolver(editAlbumSchema),
    defaultValues: {
      title: initialTitle,
      description: initialDescription ?? "",
    },
  });

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          form.setFocus("title");
        }}
      >
        <DialogHeader>
          <DialogTitle>编辑专辑</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => {
              onSave({
                title: values.title.trim(),
                description: values.description.trim() || null,
              });
            })}
          >
            <FormField
              control={form.control}
              name="title"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>专辑标题</FormLabel>
                  <FormControl>
                    <Input maxLength={200} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>专辑描述</FormLabel>
                  <FormControl>
                    <Textarea
                      maxLength={2000}
                      placeholder="可选，最多 2000 字；留空则清除描述"
                      rows={4}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button onClick={onClose} type="button" variant="ghost">
                取消
              </Button>
              <Button disabled={pending} type="submit">
                {pending ? "保存中…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

function PhotoEditPanel({
  photo,
  onSaved,
  onCancel,
}: {
  photo: AlbumPhotoRow;
  onSaved: () => void;
  onCancel: () => void;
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

  const updateMutation = useMutation({
    mutationFn: (input: { title: string | null; caption: string | null }) =>
      apiFetch(`/admin/photos/${photo.id}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
  });

  const tagsMutation = useMutation({
    mutationFn: (names: string[]) =>
      apiFetch(`/admin/photos/${photo.id}/tags`, {
        method: "PUT",
        body: JSON.stringify({ names }),
      }),
  });

  const saving = updateMutation.isPending || tagsMutation.isPending;

  return (
    <Form {...form}>
      <form
        className="space-y-4 rounded-2xl border border-neutral-800 p-5"
        onSubmit={form.handleSubmit(async (values) => {
          setServerError(null);
          try {
            await Promise.all([
              updateMutation.mutateAsync({
                title: values.title.trim() || null,
                caption: values.caption.trim() || null,
              }),
              tagsMutation.mutateAsync(
                values.tags.split(/\s+/).filter(Boolean),
              ),
            ]);
            toast.success("照片已保存");
            onSaved();
          } catch {
            setServerError("保存失败，请重试");
            toast.error("保存失败，请重试");
          }
        })}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-neutral-300">
            编辑照片 <span className="text-neutral-600">{photo.publicId}</span>
          </h2>
          <Button onClick={onCancel} type="button" variant="ghost">
            取消
          </Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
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
        </div>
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
        {serverError && <p className="text-sm text-red-400">{serverError}</p>}
        <Button disabled={saving} type="submit">
          保存
        </Button>
      </form>
    </Form>
  );
}
