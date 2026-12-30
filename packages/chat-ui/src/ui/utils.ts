import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** 包内自带 cn（与 web/admin 各自 lib/utils 保持一致），不依赖任一 app 的别名。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
