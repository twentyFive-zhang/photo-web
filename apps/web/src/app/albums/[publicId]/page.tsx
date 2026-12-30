import type { PublicAlbum } from "@photo/shared";
import { UserRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { fetchApi } from "@/lib/fetch-api";
import { CopyLinkButton } from "./copy-link-button";
import { PhotoGallery } from "./photo-gallery";

type PageProps = { params: Promise<{ publicId: string }> };

async function loadAlbum(publicId: string): Promise<PublicAlbum | null> {
  try {
    return await fetchApi<PublicAlbum>(`/albums/${publicId}`);
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { publicId } = await params;
  const album = await loadAlbum(publicId);
  if (!album) {
    return { title: "专辑不存在" };
  }
  const ogImage = album.photos[0]?.renditions.find(
    (r) => r.variant === "DISPLAY",
  )?.url;
  return {
    title: album.title,
    description: album.description ?? `${album.title} — 江流儿的奇奇怪怪收集站`,
    openGraph: {
      title: album.title,
      description: album.description ?? undefined,
      images: ogImage ? [{ url: ogImage }] : undefined,
    },
  };
}

export default function AlbumDetailPage({ params }: PageProps) {
  return (
    <main className="mx-auto w-full flex-1 max-w-6xl space-y-8 px-6 py-16">
      <header className="space-y-3">
        <Link
          className="text-sm text-neutral-500 transition-colors hover:text-neutral-300"
          href="/albums"
        >
          ← 全部专辑
        </Link>
        {/* params 与 API 数据均为运行时数据，Suspense 内动态流式渲染 */}
        <Suspense fallback={<p className="text-neutral-500">加载中…</p>}>
          <AlbumContent params={params} />
        </Suspense>
      </header>
    </main>
  );
}

async function AlbumContent({
  params,
}: {
  params: Promise<{ publicId: string }>;
}) {
  const { publicId } = await params;
  await connection();
  const album = await loadAlbum(publicId);

  if (!album) {
    notFound();
  }

  return (
    <>
      <h1 className="text-4xl font-medium tracking-tight text-neutral-100">
        {album.title}
      </h1>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {album.author && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/30 bg-amber-300/10 px-3 py-1 text-sm">
            <UserRound aria-hidden="true" className="size-3.5 text-amber-300" />
            <span className="text-xs tracking-wide text-amber-300/80">
              作者
            </span>
            <span className="font-semibold text-amber-50">@{album.author}</span>
          </span>
        )}
        <p className="text-sm text-neutral-500">
          {album.photos.length} 张照片
          {album.publishedAt
            ? ` · ${new Date(album.publishedAt).toLocaleDateString("zh-CN")}`
            : ""}
        </p>
      </div>
      {album.description && (
        <p className="max-w-2xl whitespace-pre-wrap break-words text-neutral-400">
          {album.description}
        </p>
      )}
      {album.authorSocialLinks.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm uppercase tracking-[0.25em] text-neutral-500">
            其他平台
          </h2>
          <ul className="flex flex-wrap gap-x-8 gap-y-5">
            {album.authorSocialLinks.map((link) => (
              <li
                className="space-y-3"
                key={`${link.platform}:${link.username}:${link.url ?? ""}:${link.qrUrl ?? ""}`}
              >
                {link.url ? (
                  <a
                    className="text-neutral-300 underline decoration-neutral-700 underline-offset-4 hover:decoration-neutral-400"
                    href={link.url}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {link.label} · {link.username}
                  </a>
                ) : (
                  <span className="text-neutral-300">
                    {link.label} · {link.username}
                  </span>
                )}
                {link.qrUrl ? (
                  <div className="space-y-2">
                    {/* biome-ignore lint/performance/noImgElement: 二维码 URL 来自 API 存储（本地 /media），不走 next/image 优化 */}
                    <img
                      alt={`${link.label}二维码`}
                      className="w-48 rounded-xl border border-neutral-800"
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
        </section>
      )}
      <div>
        <CopyLinkButton />
      </div>

      <div className="pt-4">
        {album.photos.length === 0 ? (
          <p className="text-neutral-500">这个专辑还没有照片。</p>
        ) : (
          <PhotoGallery albumPublicId={album.publicId} photos={album.photos} />
        )}
      </div>
    </>
  );
}
