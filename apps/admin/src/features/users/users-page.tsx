import type { UserSummary } from "@photo/shared";
import { MIN_PASSWORD_LENGTH } from "@photo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Ban,
  CheckCircle2,
  Images,
  KeyRound,
  Trash2,
  Users,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { AdminShell } from "@/lib/shell";

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN");
}

/** 用户/租户管理（仅超管，ADR 0008）：禁用/启用、重置密码、删除、查看其照片。 */
export function UsersPage() {
  const queryClient = useQueryClient();
  const { user: current } = useAuth();
  const [resetTarget, setResetTarget] = useState<UserSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UserSummary | null>(null);

  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: () => apiFetch<UserSummary[]>("/admin/users"),
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["users"] });

  const toggleDisabledMutation = useMutation({
    mutationFn: (target: UserSummary) =>
      apiFetch<UserSummary>(`/admin/users/${target.id}`, {
        method: "PATCH",
        body: JSON.stringify({ disabled: !target.disabled }),
      }),
    onSuccess: (updated) => {
      toast.success(
        updated.disabled
          ? `已禁用 ${updated.username}，其登录会话已失效`
          : `已启用 ${updated.username}`,
      );
      void invalidate();
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const users = usersQuery.data ?? [];

  return (
    <AdminShell>
      <main className="mx-auto flex-1 w-full max-w-6xl space-y-6 p-4 sm:p-8">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-2xl font-medium">
            <Users size={22} />
            用户管理
          </h1>
          <p className="text-sm text-neutral-500">
            每个注册用户对应一个独立租户；禁用后立即踢下线且无法登录，数据保留。
          </p>
        </div>

        {usersQuery.isPending && <p className="text-neutral-400">加载中…</p>}

        {users.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>用户名</TableHead>
                <TableHead>角色 / 状态</TableHead>
                <TableHead>照片 / 专辑</TableHead>
                <TableHead>创建时间</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((item) => {
                const isSelf = item.id === current?.id;
                return (
                  <TableRow key={item.id}>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-neutral-100">
                          {item.username}
                        </span>
                        {isSelf && <Badge variant="outline">我</Badge>}
                      </div>
                      {item.nickname && (
                        <p className="mt-0.5 text-xs text-neutral-400">
                          昵称：{item.nickname}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={
                            item.role === "super_admin"
                              ? "secondary"
                              : "default"
                          }
                        >
                          {item.role === "super_admin" ? "超管" : "租户"}
                        </Badge>
                        {item.disabled && (
                          <Badge variant="warning">已禁用</Badge>
                        )}
                        {item.mustChangePassword && (
                          <Badge variant="outline">待改密</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-neutral-400">
                      {item.photoCount} 张 / {item.albumCount} 个
                    </TableCell>
                    <TableCell className="text-neutral-400">
                      {formatTime(item.createdAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Button asChild size="sm" variant="outline">
                          <Link
                            search={{ tenantId: item.tenantId }}
                            to="/photos"
                          >
                            <Images size={13} />
                            查看其照片
                          </Link>
                        </Button>
                        {!isSelf && (
                          <>
                            <Button
                              disabled={toggleDisabledMutation.isPending}
                              onClick={() =>
                                toggleDisabledMutation.mutate(item)
                              }
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              {item.disabled ? (
                                <>
                                  <CheckCircle2 size={13} />
                                  启用
                                </>
                              ) : (
                                <>
                                  <Ban size={13} />
                                  禁用
                                </>
                              )}
                            </Button>
                            <Button
                              onClick={() => setResetTarget(item)}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              <KeyRound size={13} />
                              重置密码
                            </Button>
                            <Button
                              onClick={() => setDeleteTarget(item)}
                              size="sm"
                              type="button"
                              variant="destructive"
                            >
                              <Trash2 size={13} />
                              删除
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        {resetTarget && (
          <ResetPasswordDialog
            target={resetTarget}
            onClose={() => setResetTarget(null)}
            onDone={() => {
              setResetTarget(null);
              void invalidate();
            }}
          />
        )}

        {deleteTarget && (
          <DeleteUserDialog
            target={deleteTarget}
            onClose={() => setDeleteTarget(null)}
            onDone={() => {
              setDeleteTarget(null);
              void invalidate();
            }}
          />
        )}
      </main>
    </AdminShell>
  );
}

function ResetPasswordDialog({
  target,
  onClose,
  onDone,
}: {
  target: UserSummary;
  onClose: () => void;
  onDone: () => void;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      apiFetch<UserSummary>(`/admin/users/${target.id}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ password }),
      }),
    onSuccess: () => {
      toast.success(
        `已重置 ${target.username} 的密码，其登录会话已失效，下次登录需修改密码`,
      );
      onDone();
    },
    onError: (err: Error) => {
      setError(err.message);
    },
  });

  const valid = password.length >= MIN_PASSWORD_LENGTH;

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>重置密码：{target.username}</DialogTitle>
          <DialogDescription>
            设置一个新密码（至少 {MIN_PASSWORD_LENGTH}{" "}
            位）。重置后该用户所有登录会话立即失效，
            下次登录时会被要求修改密码。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="reset-password">新密码</Label>
          <Input
            autoComplete="new-password"
            id="reset-password"
            onChange={(event) => setPassword(event.target.value)}
            placeholder={`至少 ${MIN_PASSWORD_LENGTH} 位`}
            type="password"
            value={password}
          />
          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>
        <DialogFooter>
          <Button onClick={onClose} type="button" variant="ghost">
            取消
          </Button>
          <Button
            disabled={!valid || mutation.isPending}
            onClick={() => {
              setError(null);
              mutation.mutate();
            }}
            type="button"
          >
            {mutation.isPending ? "重置中…" : "确认重置"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteUserDialog({
  target,
  onClose,
  onDone,
}: {
  target: UserSummary;
  onClose: () => void;
  onDone: () => void;
}) {
  const [confirmText, setConfirmText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      apiFetch<void>(`/admin/users/${target.id}`, {
        method: "DELETE",
        body: JSON.stringify({ confirmUsername: confirmText }),
      }),
    onSuccess: () => {
      toast.success(
        `已删除用户 ${target.username}（网盘文件保留，用户名永久占用）`,
      );
      onDone();
    },
    onError: (err: Error) => {
      setError(err.message);
    },
  });

  const matched = confirmText.trim().toLowerCase() === target.username;

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>删除用户：{target.username}</DialogTitle>
          <DialogDescription>
            将永久删除该用户的账号、租户、{target.photoCount} 张照片与{" "}
            {target.albumCount} 个专辑的站内记录及本地变体；网盘文件原样保留，
            用户名「{target.username}」永久占用不可复用。此操作不可恢复。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="delete-confirm">
            请输入用户名{" "}
            <code className="text-neutral-200">{target.username}</code>{" "}
            以确认删除
          </Label>
          <Input
            autoComplete="off"
            id="delete-confirm"
            onChange={(event) => setConfirmText(event.target.value)}
            placeholder={target.username}
            value={confirmText}
          />
          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>
        <DialogFooter>
          <Button onClick={onClose} type="button" variant="ghost">
            取消
          </Button>
          <Button
            disabled={!matched || mutation.isPending}
            onClick={() => {
              setError(null);
              mutation.mutate();
            }}
            type="button"
            variant="destructive"
          >
            {mutation.isPending ? "删除中…" : "永久删除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
