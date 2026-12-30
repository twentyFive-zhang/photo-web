import { displayNameOf, type Invite, type InviteStatus } from "@photo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, Plus, Ticket, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { buildInviteRegisterUrl } from "@/lib/invite-link";
import { formatInviteTenant } from "@/lib/invite-tenant";
import { AdminShell } from "@/lib/shell";
import { InviteLinkDialog, InviteQrThumb } from "./invite-qr";

const STATUS_LABEL: Record<InviteStatus, string> = {
  UNUSED: "未使用",
  USED: "已使用 · 仍可用",
  EXPIRED: "已过期",
  REVOKED: "已撤销",
};

const STATUS_VARIANT: Record<
  InviteStatus,
  "default" | "success" | "warning" | "outline"
> = {
  UNUSED: "success",
  USED: "success",
  EXPIRED: "warning",
  REVOKED: "outline",
};

function formatTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString("zh-CN") : "—";
}

/** 邀请码管理（ADR 0008）：任意登录用户生成自己的；普通用户看自己的，超管看全部。 */
export function InvitesPage() {
  const queryClient = useQueryClient();
  const [linkDialog, setLinkDialog] = useState<{
    code: string;
    url: string;
    fresh: boolean;
  } | null>(null);

  const invitesQuery = useQuery({
    queryKey: ["invites"],
    queryFn: () => apiFetch<Invite[]>("/admin/invites"),
  });

  const createMutation = useMutation({
    mutationFn: () => apiFetch<Invite>("/admin/invites", { method: "POST" }),
    onSuccess: (invite) => {
      toast.success(`已生成邀请码 ${invite.code}`);
      setLinkDialog({
        code: invite.code,
        url: buildInviteRegisterUrl(window.location.origin, invite.code),
        fresh: true,
      });
      queryClient.invalidateQueries({ queryKey: ["invites"] });
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<Invite>(`/admin/invites/${id}/revoke`, { method: "POST" }),
    onSuccess: () => {
      toast.success("邀请码已撤销");
      queryClient.invalidateQueries({ queryKey: ["invites"] });
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const invites = invitesQuery.data ?? [];

  return (
    <AdminShell>
      <main className="mx-auto flex-1 w-full max-w-5xl space-y-6 p-4 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h1 className="flex items-center gap-2 text-2xl font-medium">
              <Ticket size={22} />
              邀请码
            </h1>
            <p className="text-sm text-neutral-500">
              7 天过期；每人同时最多 10
              张可用（未撤销且未过期）。一张邀请码可被多个新用户注册使用，可随时撤销。
            </p>
          </div>
          <Button
            disabled={createMutation.isPending}
            onClick={() => createMutation.mutate()}
            type="button"
          >
            <Plus size={15} />
            生成邀请码
          </Button>
        </div>

        {invitesQuery.isPending && <p className="text-neutral-400">加载中…</p>}
        {invites.length === 0 && !invitesQuery.isPending && (
          <p className="text-neutral-500">
            还没有邀请码，点「生成邀请码」创建一张。
          </p>
        )}

        {invites.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">邀请码</TableHead>
                <TableHead className="whitespace-nowrap">二维码</TableHead>
                <TableHead className="whitespace-nowrap">状态</TableHead>
                <TableHead className="whitespace-nowrap">创建人</TableHead>
                <TableHead className="whitespace-nowrap">已对应租户</TableHead>
                <TableHead className="whitespace-nowrap">过期时间</TableHead>
                <TableHead className="whitespace-nowrap">创建时间</TableHead>
                <TableHead className="whitespace-nowrap text-right">
                  操作
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invites.map((invite) => {
                const registerUrl = buildInviteRegisterUrl(
                  window.location.origin,
                  invite.code,
                );
                return (
                  <TableRow key={invite.id}>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <code className="font-mono tracking-widest text-neutral-100">
                          {invite.code}
                        </code>
                        <Button
                          aria-label={`复制邀请码 ${invite.code}`}
                          className="shrink-0"
                          onClick={async () => {
                            if (await copyText(invite.code)) {
                              toast.success("邀请码已复制");
                            } else {
                              toast.error("复制失败，请手动复制");
                            }
                          }}
                          size="icon"
                          type="button"
                          variant="ghost"
                        >
                          <Copy size={13} />
                        </Button>
                        <Button
                          asChild
                          className="shrink-0"
                          size="icon"
                          variant="ghost"
                        >
                          <a
                            aria-label={`打开邀请码 ${invite.code} 注册链接`}
                            href={registerUrl}
                            rel="noopener noreferrer"
                            target="_blank"
                          >
                            <ExternalLink size={13} />
                          </a>
                        </Button>
                      </div>
                    </TableCell>
                    <TableCell>
                      <InviteQrThumb
                        label={`查看邀请码 ${invite.code} 注册链接二维码`}
                        onClick={() =>
                          setLinkDialog({
                            code: invite.code,
                            url: registerUrl,
                            fresh: false,
                          })
                        }
                        url={registerUrl}
                      />
                    </TableCell>
                    <TableCell>
                      <Badge
                        className="whitespace-nowrap"
                        variant={STATUS_VARIANT[invite.status]}
                      >
                        {STATUS_LABEL[invite.status]}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-neutral-400">
                      {displayNameOf(
                        invite.createdByNickname,
                        invite.createdByUsername,
                      )}
                    </TableCell>
                    <TableCell className="max-w-64 text-neutral-400">
                      {invite.tenants.length === 0 ? (
                        "—"
                      ) : (
                        <div
                          className="flex flex-wrap gap-1"
                          title={invite.tenants
                            .map(
                              (tenant) =>
                                `${formatInviteTenant(tenant)} · ${formatTime(tenant.usedAt)}`,
                            )
                            .join("\n")}
                        >
                          {invite.tenants.map((tenant) => (
                            <Badge
                              className="max-w-full truncate"
                              key={tenant.name}
                              title={formatInviteTenant(tenant)}
                              variant="outline"
                            >
                              {formatInviteTenant(tenant)}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-neutral-400">
                      {formatTime(invite.expiresAt)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-neutral-400">
                      {formatTime(invite.createdAt)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {invite.status !== "REVOKED" && (
                        <Button
                          disabled={revokeMutation.isPending}
                          onClick={() => revokeMutation.mutate(invite.id)}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <XCircle size={13} />
                          撤销
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {linkDialog && (
          <InviteLinkDialog
            code={linkDialog.code}
            fresh={linkDialog.fresh}
            onClose={() => setLinkDialog(null)}
            url={linkDialog.url}
          />
        )}
      </main>
    </AdminShell>
  );
}
