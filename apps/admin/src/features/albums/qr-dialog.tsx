import type { Album } from "@photo/shared";
import { Copy, Download, ExternalLink, RefreshCw } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { copyText } from "@/lib/clipboard";

/**
 * 二维码里用的前台地址：
 * 1. 优先 VITE_PUBLIC_BASE_URL（生产环境配 https://jiangliuer.com）；
 * 2. 未设置时用当前访问的 hostname 拼 web 端口（dev 需显式 `vite --host`
 *    后经局域网 IP 打开后台，才能生成手机可扫的局域网码）。
 */
function webBaseUrl(): string {
  const configured = import.meta.env.VITE_PUBLIC_BASE_URL;
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  return `http://${window.location.hostname}:3000`;
}

function downloadDataUrl(dataUrl: string, filename: string) {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = filename;
  link.click();
}

function QrCard({
  label,
  url,
  filename,
}: {
  label: string;
  url: string;
  filename: string;
}) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { width: 512, margin: 2 })
      .then((url) => {
        if (alive) setDataUrl(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url]);

  return (
    <Card className="flex-1">
      <CardContent className="space-y-3 text-center">
        <h3 className="text-sm font-medium text-neutral-300">{label}</h3>
        {dataUrl ? (
          // biome-ignore lint/performance/noImgElement: data URL 由 qrcode 库本地生成，不走 next/image
          <img
            alt={`${label}二维码`}
            className="mx-auto w-48 rounded-lg bg-white p-2"
            src={dataUrl}
          />
        ) : (
          <div className="flex h-48 items-center justify-center text-sm text-neutral-600">
            生成中…
          </div>
        )}
        <a
          className="flex items-center justify-center gap-1 text-xs break-all text-neutral-500 hover:text-neutral-300"
          href={url}
          rel="noopener noreferrer"
          target="_blank"
        >
          {url}
          <ExternalLink size={11} className="shrink-0" />
        </a>
        <div className="flex justify-center gap-2">
          <Button
            onClick={async () => {
              if (await copyText(url)) {
                setCopied(true);
                toast.success("链接已复制");
                setTimeout(() => setCopied(false), 1500);
              } else {
                toast.error("复制失败，请手动长按链接复制");
              }
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <Copy size={12} />
            {copied ? "已复制" : "复制链接"}
          </Button>
          <Button
            disabled={!dataUrl}
            onClick={() => dataUrl && downloadDataUrl(dataUrl, filename)}
            size="sm"
            type="button"
            variant="outline"
          >
            <Download size={12} />
            下载 PNG
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function QrDialog({
  album,
  open,
  onOpenChange,
  onRotateShareToken,
  rotating = false,
}: {
  album: Album;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 轮换分享 token（旧分享链接立即失效）；缺省不显示轮换入口。 */
  onRotateShareToken?: () => Promise<unknown> | void;
  rotating?: boolean;
}) {
  const [confirmRotate, setConfirmRotate] = useState(false);
  const base = webBaseUrl();
  const publicUrl = `${base}/albums/${album.publicId}`;
  const shareUrl = `${base}/s/${album.shareToken}`;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>专辑二维码</DialogTitle>
          <DialogDescription>
            手机连同一 Wi-Fi 后扫码打开；地址 = 前台地址（
            {import.meta.env.VITE_PUBLIC_BASE_URL
              ? "VITE_PUBLIC_BASE_URL"
              : "当前访问域名"}
            ）。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4 sm:flex-row">
          <QrCard
            filename={`album-${album.publicId}-public.png`}
            label="公开链接"
            url={publicUrl}
          />
          <QrCard
            filename={`album-${album.publicId}-share.png`}
            label="分享链接（仅链接可见）"
            url={shareUrl}
          />
        </div>
        {onRotateShareToken && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-800 p-3 text-xs text-neutral-500">
            <span>
              轮换分享链接后，旧分享链接立即失效（公开链接不受影响）。
            </span>
            <Button
              disabled={rotating}
              onClick={() => setConfirmRotate(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshCw size={12} />
              {rotating ? "轮换中…" : "轮换分享链接"}
            </Button>
          </div>
        )}
        {confirmRotate && (
          <ConfirmDialog
            danger
            confirmText="轮换"
            description="旧分享链接将立即失效，已分享出去的链接和二维码都会打不开；之后可重新复制或下载新的分享链接。"
            onConfirm={async () => {
              await onRotateShareToken?.();
            }}
            onOpenChange={(next) => {
              if (!next) setConfirmRotate(false);
            }}
            open
            title="轮换分享链接"
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
