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
            {settings.socialLinks.map((link) =>
              link.url ? (
                <a
                  className="transition-colors hover:text-neutral-300"
                  href={link.url}
                  key={`${link.platform}:${link.username}`}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {link.label} · {link.username}
                </a>
              ) : (
                <span
                  className="text-neutral-500"
                  key={`${link.platform}:${link.username}`}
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
