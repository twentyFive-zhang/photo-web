"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export type SiteNavItem = {
  href: string;
  label: string;
};

/** 当前路由是否命中该导航项：自身或子路径（如 /albums/<publicId>）。 */
function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** 前台顶部导航：按当前路由给选中项加高亮与 aria-current。 */
export function SiteNav({ items }: { items: readonly SiteNavItem[] }) {
  const pathname = usePathname();

  return (
    <nav className="flex gap-6">
      {items.map((item) => {
        const active = isActivePath(pathname, item.href);
        return (
          <Link
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative text-sm transition-colors",
              active
                ? "text-neutral-100"
                : "text-neutral-400 hover:text-neutral-100",
            )}
            href={item.href}
            key={item.href}
          >
            {active && (
              <span
                aria-hidden="true"
                className="absolute -inset-x-2.5 -inset-y-1 -z-10 rounded-md bg-neutral-800"
              />
            )}
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
