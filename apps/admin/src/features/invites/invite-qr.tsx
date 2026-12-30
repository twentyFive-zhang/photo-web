import { Copy, ExternalLink } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { copyText } from "@/lib/clipboard";

/** 本地（qrcode 库）生成二维码 data URL；url 变化时重新生成，不请求外部服务。 */
function useQrDataUrl(url: string, width: number): string | null {
  const [state, setState] = useState<{
    url: string;
    dataUrl: string;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { width, margin: 2 })
      .then((dataUrl) => {
        if (alive) setState({ url, dataUrl });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url, width]);

  // 仅在 dataUrl 与当前 url 匹配时返回，避免切换邀请码时短暂展示旧码。
  return state?.url === url ? state.dataUrl : null;
}

/** 列表行内的小尺寸二维码（白底）；点击可打开放大弹窗。 */
export function InviteQrThumb({
  url,
  label,
  onClick,
}: {
  url: string;
  label: string;
  onClick: () => void;
}) {
  const dataUrl = useQrDataUrl(url, 256);
  return (
    <button
      aria-label={label}
      className="block shrink-0 rounded-md bg-white p-1 transition-opacity hover:opacity-80"
      onClick={onClick}
      title="点击放大二维码"
      type="button"
    >
      {dataUrl ? (
        // biome-ignore lint/performance/noImgElement: data URL 由 qrcode 库本地生成，不走 next/image
        <img alt={label} className="size-14 max-w-none" src={dataUrl} />
      ) : (
        <span className="block size-14 shrink-0 animate-pulse rounded bg-neutral-200" />
      )}
    </button>
  );
}

/** 邀请码注册链接二维码弹窗：大图 + 链接文本 + 复制链接 / 直接打开。 */
export function InviteLinkDialog({
  code,
  url,
  fresh = false,
  onClose,
}: {
  code: string;
  url: string;
  /** 刚生成邀请码成功时展示：标题提示生成成功。 */
  fresh?: boolean;
  onClose: () => void;
}) {
  const dataUrl = useQrDataUrl(url, 512);
  const [copied, setCopied] = useState(false);

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {fresh ? "邀请码已生成" : `邀请码 ${code} 二维码`}
          </DialogTitle>
          <DialogDescription>
            扫码或分享链接，打开后自动进入邀请码注册并预填邀请码 {code}。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center gap-3">
          {dataUrl ? (
            // biome-ignore lint/performance/noImgElement: data URL 由 qrcode 库本地生成，不走 next/image
            <img
              alt={`邀请码 ${code} 的注册链接二维码`}
              className="w-56 rounded-lg bg-white p-2"
              src={dataUrl}
            />
          ) : (
            <div className="flex h-56 w-56 items-center justify-center text-sm text-neutral-600">
              生成中…
            </div>
          )}
          <a
            className="flex items-center gap-1 break-all text-center text-xs text-neutral-400 hover:text-neutral-200"
            href={url}
            rel="noopener noreferrer"
            target="_blank"
          >
            {url}
            <ExternalLink className="shrink-0" size={11} />
          </a>
          <div className="flex w-full gap-2">
            <Button
              className="flex-1"
              onClick={async () => {
                if (await copyText(url)) {
                  setCopied(true);
                  toast.success("注册链接已复制");
                  setTimeout(() => setCopied(false), 1500);
                } else {
                  toast.error("复制失败，请手动复制链接");
                }
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <Copy size={12} />
              {copied ? "已复制" : "复制链接"}
            </Button>
            <Button asChild className="flex-1" size="sm">
              <a href={url} rel="noopener noreferrer" target="_blank">
                <ExternalLink size={12} />
                打开链接
              </a>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
