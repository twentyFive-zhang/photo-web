import type { ComponentProps } from "react";
import { cn } from "./utils";

/**
 * shadcn 风格 Message 组件族（vendor 进 chat-ui）：
 * Message 行（align start/end）→ MessageAvatar 首字母头像 + MessageContent（MessageMeta 昵称/时间 + Bubble）。
 */
function Message({
  align = "start",
  className,
  ...props
}: ComponentProps<"div"> & { align?: "start" | "end" }) {
  return (
    <div
      className={cn(
        "flex w-full gap-2 py-1",
        align === "end" ? "flex-row-reverse" : "flex-row",
        className,
      )}
      data-align={align}
      data-slot="message"
      {...props}
    />
  );
}

/** 首字母头像：取昵称首个 Unicode 码点（中文/emoji 各算 1 个字）。 */
function initialOf(name: string): string {
  const trimmed = name.trim();
  const first = [...trimmed][0];
  return first ? first.toUpperCase() : "?";
}

function MessageAvatar({
  name,
  className,
  ...props
}: ComponentProps<"span"> & { name: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-7 shrink-0 select-none items-center justify-center rounded-full bg-neutral-800 text-xs font-medium text-neutral-300",
        className,
      )}
      data-slot="message-avatar"
      {...props}
    >
      {initialOf(name)}
    </span>
  );
}

function MessageContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex min-w-0 flex-1 flex-col gap-1", className)}
      data-slot="message-content"
      {...props}
    />
  );
}

function MessageMeta({
  align = "start",
  className,
  ...props
}: ComponentProps<"div"> & { align?: "start" | "end" }) {
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 px-1 text-[11px] leading-none text-neutral-500",
        align === "end" && "flex-row-reverse",
        className,
      )}
      data-slot="message-meta"
      {...props}
    />
  );
}

export { Message, MessageAvatar, MessageContent, MessageMeta };
