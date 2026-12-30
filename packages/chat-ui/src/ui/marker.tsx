import type { ComponentProps } from "react";
import { cn } from "./utils";

/**
 * shadcn 风格 Marker 行（vendor 进 chat-ui）：居中的弱化分割提示，
 * 用于日期分隔、系统提示（连接状态/清空）与「已撤回」。
 */
function Marker({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "my-2 flex items-center justify-center gap-2 px-2 text-center text-xs text-neutral-500",
        className,
      )}
      data-slot="marker"
      {...props}
    >
      <span aria-hidden="true" className="h-px w-6 shrink-0 bg-neutral-800" />
      <span className="min-w-0 break-words">{children}</span>
      <span aria-hidden="true" className="h-px w-6 shrink-0 bg-neutral-800" />
    </div>
  );
}

export { Marker };
