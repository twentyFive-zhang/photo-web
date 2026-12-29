import { zodResolver } from "@hookform/resolvers/zod";
import { displayNameOf, type Photo, type UserSummary } from "@photo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Images, Pencil, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/confirm-dialog";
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
  const { tenantId } = useSearch({ from: "/authed/super/photos" });
  const [keyword, setKeyword] = useState("");
  const [editing, setEditing] = useState<Photo | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Photo | null>(null);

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

  const tenants = usersQuery.data ?? [];
  const selectedTenant = tenantId
    ? tenants.find((item) => item.tenantId === tenantId)
    : undefined;

  const photos = useMemo(() => {
    const list = photosQuery.data ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter(
      (photo) =>
        (photo.title ?? "").toLowerCase().includes(kw) ||
        photo.publicId.toLowerCase().includes(kw) ||
        photo.ownerUsername.toLowerCase().includes(kw) ||
        (photo.ownerNickname ?? "").toLowerCase().includes(kw),
    );
  }, [photosQuery.data, keyword]);

  function selectTenant(value: string) {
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

        {selectedTenant && (
          <p className="text-sm text-neutral-400">
            当前筛选：租户{" "}
            <span className="text-neutral-200">
              {displayNameOf(selectedTenant.nickname, selectedTenant.username)}
              {selectedTenant.nickname && `（${selectedTenant.username}）`}
            </span>
          </p>
        )}

        {photosQuery.isPending && <p className="text-neutral-400">加载中…</p>}
        {!photosQuery.isPending && photos.length === 0 && (
          <p className="text-neutral-500">该筛选下没有照片。</p>
        )}

        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {photos.map((photo) => {
            const url = thumbUrl(photo);
            return (
              <li
                className="group relative overflow-hidden rounded-xl border border-neutral-800"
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
                <Badge
                  className="absolute top-2 left-2"
                  title={photo.ownerUsername}
                  variant="secondary"
                >
                  {displayNameOf(photo.ownerNickname, photo.ownerUsername)}
                </Badge>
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
