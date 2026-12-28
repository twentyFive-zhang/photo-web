import type { PhotoDepth, PhotoParallax } from "@photo/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Cloud, FolderOpen, Settings, Star } from "lucide-react";
import type { ReactNode } from "react";
import { apiFetch } from "./api";

/** 后台页骨架：顶部导航（专辑 / 精选 / 网盘 / 站点设置）。 */
export function AdminShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="border-b border-neutral-800">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-8 sm:py-4">
          <nav className="flex gap-4 sm:gap-6">
            <Link
              className="flex items-center gap-1.5 text-sm text-neutral-300 hover:text-white"
              to="/albums"
            >
              <FolderOpen size={15} />
              专辑
            </Link>
            <Link
              className="flex items-center gap-1.5 text-sm text-neutral-400 hover:text-white"
              to="/featured"
            >
              <Star size={15} />
              精选
            </Link>
            <Link
              className="flex items-center gap-1.5 text-sm text-neutral-400 hover:text-white"
              to="/netdisk"
            >
              <Cloud size={15} />
              网盘
            </Link>
            <Link
              className="flex items-center gap-1.5 text-sm text-neutral-400 hover:text-white"
              to="/settings"
            >
              <Settings size={15} />
              站点设置
            </Link>
          </nav>
        </div>
      </header>
      {children}
    </div>
  );
}

/** GET /admin/albums/:id/photos 的行结构（成员照片行，sortOrder 为专辑内顺序）。 */
export interface AlbumPhotoRow {
  id: string;
  publicId: string;
  title: string | null;
  caption: string | null;
  width: number;
  height: number;
  exif: Record<string, unknown> | null;
  tags: { id: string; name: string }[];
  renditions: {
    variant: "THUMB" | "DISPLAY";
    format: string;
    key: string;
    width: number;
    height: number;
  }[];
  /** 深度图预计算记录（M1 起后台行带 depth；READY 且有 key 时用预计算深度图）。 */
  depth: PhotoDepth | null;
  /** 视差可调参数（恒为对象，值 null = 组件默认）。 */
  parallax: PhotoParallax;
  sortOrder: number;
}

export function useInvalidateAlbum(albumId: string) {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ["album", albumId] });
    queryClient.invalidateQueries({ queryKey: ["album-photos", albumId] });
    queryClient.invalidateQueries({ queryKey: ["albums"] });
    queryClient.invalidateQueries({ queryKey: ["featured"] });
  };
}

/** 当前精选的 photoId 集合。 */
export function useFeaturedIds() {
  const query = useQuery({
    queryKey: ["featured"],
    queryFn: () => apiFetch<{ photoId: string }[]>("/admin/featured"),
  });
  return new Set(query.data?.map((item) => item.photoId) ?? []);
}
