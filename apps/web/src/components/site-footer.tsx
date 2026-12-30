import { loadSettings } from "@/lib/settings";

export async function SiteFooter() {
  const settings = await loadSettings();
  const year = 2026; // 静态年份，避免预渲染不稳定值

  return (
    <footer className="border-t border-neutral-800/80">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-6 py-8 text-sm text-neutral-500 sm:flex-row sm:items-center sm:justify-between">
        <p>
          © {year} {settings.siteName}
          {" · "}
          <a
            className="transition-colors hover:text-neutral-300"
            href="https://beian.miit.gov.cn/"
            rel="noopener noreferrer"
            target="_blank"
          >
            浙ICP备2026113732号
          </a>
        </p>
        {settings.socialLinks.length > 0 && (
          <div className="flex flex-wrap gap-4">
            {settings.socialLinks.map((link, index) =>
              link.url ? (
                <a
                  className="transition-colors hover:text-neutral-300"
                  href={link.url}
                  // biome-ignore lint/suspicious/noArrayIndexKey: 列表顺序与服务端输出一致且不支持手动重排；内容字段可能完全重复（如多条相同 other 链接），故用索引作 key
                  key={index}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {link.label} · {link.username}
                </a>
              ) : (
                <span
                  className="text-neutral-500"
                  // biome-ignore lint/suspicious/noArrayIndexKey: 列表顺序与服务端输出一致且不支持手动重排；内容字段可能完全重复（如多条相同 other 链接），故用索引作 key
                  key={index}
                >
                  {link.label} · {link.username}
                </span>
              ),
            )}
          </div>
        )}
      </div>
    </footer>
  );
}
