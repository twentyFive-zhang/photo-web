import type { PhotoDepth } from "@photo/shared";
import { Badge } from "@/components/ui/badge";

/** 深度图状态徽标（后台专辑/照片库共用；depth=null 显示「未生成」）。 */
export function DepthBadge({ depth }: { depth: PhotoDepth | null }) {
  if (depth === null) {
    return (
      <Badge title="深度图未生成" variant="outline">
        未生成
      </Badge>
    );
  }
  switch (depth.status) {
    case "READY":
      return (
        <Badge title="深度图已就绪" variant="success">
          就绪
        </Badge>
      );
    case "QUEUED":
      return <Badge title="深度图排队中">排队中</Badge>;
    case "PROCESSING":
      return (
        <Badge
          aria-label={depth.error ? `深度图计算中：${depth.error}` : undefined}
          className="bg-blue-900/60 text-blue-300"
          title={depth.error ?? "深度图计算中"}
        >
          计算中
        </Badge>
      );
    case "FAILED":
      return (
        <Badge
          aria-label={depth.error ? `深度图失败：${depth.error}` : undefined}
          className="bg-red-900/60 text-red-300"
          title={depth.error ?? "深度图生成失败"}
        >
          失败
        </Badge>
      );
  }
}
