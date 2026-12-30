"use client";

import type { PublicSocialLink } from "@photo/shared";
import { UserRound, XIcon } from "lucide-react";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";

type AuthorDrawerProps = {
  author: string;
  socialLinks: PublicSocialLink[];
  /** badge：详情页琥珀色作者徽章；inline：分享页元信息行内文本 */
  variant: "badge" | "inline";
};

export function AuthorDrawer({
  author,
  socialLinks,
  variant,
}: AuthorDrawerProps) {
  return (
    <Drawer direction="right">
      <DrawerTrigger asChild>
        {variant === "badge" ? (
          <button
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-amber-300/30 bg-amber-300/10 px-3 py-1 text-sm transition-colors hover:border-amber-300/60 hover:bg-amber-300/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
            type="button"
          >
            <UserRound aria-hidden="true" className="size-3.5 text-amber-300" />
            <span className="text-xs tracking-wide text-amber-300/80">
              作者
            </span>
            <span className="font-semibold text-amber-50">@{author}</span>
          </button>
        ) : (
          <button
            className="inline cursor-pointer rounded-sm text-neutral-500 underline-offset-4 transition-colors hover:text-neutral-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            type="button"
          >
            @{author}
          </button>
        )}
      </DrawerTrigger>
      <DrawerContent className="border-l border-border">
        <DrawerClose
          aria-label="关闭"
          className="absolute top-4 right-4 inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-800 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <XIcon aria-hidden="true" className="size-4" />
        </DrawerClose>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-5">
          <DrawerHeader className="space-y-1.5 p-0 pr-10 text-left">
            <span className="inline-flex items-center gap-1.5 text-xs tracking-wide text-neutral-500">
              <UserRound
                aria-hidden="true"
                className="size-3.5 text-amber-300"
              />
              作者
            </span>
            <DrawerTitle className="text-2xl font-medium tracking-tight text-neutral-100">
              {author}
            </DrawerTitle>
            <DrawerDescription className="sr-only">
              作者信息与社交平台
            </DrawerDescription>
          </DrawerHeader>
          <section className="space-y-3">
            <h2 className="text-sm uppercase tracking-[0.25em] text-neutral-500">
              社交平台
            </h2>
            {socialLinks.length === 0 ? (
              <p className="text-sm text-neutral-500">
                这位作者还没有填写社交平台。
              </p>
            ) : (
              <ul className="space-y-5">
                {socialLinks.map((link, index) => (
                  <li
                    className="space-y-3"
                    // biome-ignore lint/suspicious/noArrayIndexKey: 列表顺序与服务端输出一致且不支持手动重排；内容字段可能完全重复（如多条相同 other 链接），故用索引作 key
                    key={index}
                  >
                    {link.url ? (
                      <a
                        className="text-neutral-200 underline decoration-neutral-700 underline-offset-4 transition-colors hover:text-neutral-100 hover:decoration-neutral-400"
                        href={link.url}
                        rel="noopener noreferrer"
                        target="_blank"
                      >
                        {link.label} · {link.username}
                      </a>
                    ) : (
                      <span className="text-neutral-200">
                        {link.label} · {link.username}
                      </span>
                    )}
                    {link.qrUrl ? (
                      <div className="space-y-2">
                        {/* biome-ignore lint/performance/noImgElement: 二维码 URL 来自 API 存储（本地 /media），不走 next/image 优化 */}
                        <img
                          alt={`${link.label}二维码`}
                          className="w-48 max-w-full rounded-xl border border-neutral-800"
                          src={link.qrUrl}
                        />
                        <p className="text-sm text-neutral-500">
                          扫码添加 {link.label}
                        </p>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
