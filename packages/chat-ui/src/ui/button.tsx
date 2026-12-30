import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "./utils";

/**
 * shadcn 风格 Button（vendor 进 chat-ui，包内自包含样式）：
 * 样式参考 https://ui.shadcn.com/docs/components/button 的精简版，不依赖 app 的 CSS 变量，
 * 统一使用 neutral 色阶以同时适配 web（深色 token）与 admin（硬编码 neutral）。
 */
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-neutral-100 text-neutral-900 hover:bg-neutral-200",
        secondary:
          "border border-neutral-700 bg-transparent text-neutral-200 hover:border-neutral-500",
        ghost: "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100",
        link: "rounded-none text-neutral-400 underline-offset-4 hover:text-neutral-100 hover:underline",
        destructive: "border border-red-900 text-red-400 hover:border-red-500",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 px-3 text-xs",
        lg: "h-10 px-5",
        icon: "size-9",
        "icon-sm": "size-7 p-1.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      className={cn(buttonVariants({ variant, size, className }))}
      data-slot="button"
      {...props}
    />
  );
}

export { Button, buttonVariants };
