import type { Metadata } from "next";
import { Suspense } from "react";
import { SiteChatWidget } from "@/components/site-chat-widget";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Toaster } from "@/components/toaster";
import "./globals.css";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "江流儿的奇奇怪怪收集站",
    template: "%s | 江流儿的奇奇怪怪收集站",
  },
  description: "江流儿的奇奇怪怪收集站，收集奇奇怪怪的瞬间与物件。",
  openGraph: {
    type: "website",
    locale: "zh_CN",
    siteName: "江流儿的奇奇怪怪收集站",
    title: "江流儿的奇奇怪怪收集站",
    description: "江流儿的奇奇怪怪收集站，收集奇奇怪怪的瞬间与物件。",
    url: siteUrl,
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html className="dark" lang="zh-CN">
      <body className="flex min-h-dvh flex-col bg-neutral-950 text-neutral-100 antialiased">
        {/* 站点设置依赖运行时 API，Suspense 内流式渲染 */}
        <Suspense fallback={<div className="h-[57px]" />}>
          <SiteHeader />
        </Suspense>
        {children}
        <Suspense fallback={null}>
          <SiteFooter />
        </Suspense>
        <Toaster />
        <SiteChatWidget />
      </body>
    </html>
  );
}
