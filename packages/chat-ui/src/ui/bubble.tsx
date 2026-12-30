import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "./utils";

/**
 * shadcn 风格聊天气泡（vendor 进 chat-ui）：
 * default = 自己的消息（浅色底深色字，靠右）；secondary = 别人的消息（深色底浅色字，靠左）。
 * 正文以纯文本渲染（whitespace-pre-wrap 保留换行，HTML 由 React 自动转义）。
 */
const bubbleVariants = cva(
  "max-w-[min(80%,20rem)] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm leading-relaxed",
  {
    variants: {
      variant: {
        default: "bg-neutral-100 text-neutral-900",
        secondary: "bg-neutral-800 text-neutral-100",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Bubble({
  className,
  variant,
  ...props
}: ComponentProps<"div"> & VariantProps<typeof bubbleVariants>) {
  return (
    <div
      className={cn(bubbleVariants({ variant, className }))}
      data-slot="bubble"
      {...props}
    />
  );
}

export { Bubble, bubbleVariants };
