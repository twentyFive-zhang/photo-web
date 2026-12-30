import type { ComponentProps } from "react";
import { cn } from "./utils";

/**
 * shadcn 风格 InputGroup（vendor 进 chat-ui）：输入框 + 右侧/左侧操作区组合容器，
 * 圆角外框 focus-within 高亮，内部 textarea 透明无边框。
 */
function InputGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex items-end gap-1.5 rounded-2xl border border-neutral-700 bg-neutral-900 p-1.5 transition-colors focus-within:border-neutral-500",
        className,
      )}
      data-slot="input-group"
      {...props}
    />
  );
}

function InputGroupTextarea({
  className,
  ...props
}: ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(
        "max-h-28 min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-neutral-100 outline-none placeholder:text-neutral-500 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      data-slot="input-group-textarea"
      {...props}
    />
  );
}

function InputGroupAddon({
  align = "inline-end",
  className,
  ...props
}: ComponentProps<"div"> & { align?: "inline-start" | "inline-end" }) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center",
        align === "inline-start" ? "order-first" : "order-last",
        className,
      )}
      data-slot="input-group-addon"
      {...props}
    />
  );
}

export { InputGroup, InputGroupAddon, InputGroupTextarea };
