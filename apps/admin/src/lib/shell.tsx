import { ChatWidget } from "@photo/chat-ui";
import {
  displayNameOf,
  type PhotoDepth,
  type PhotoParallax,
} from "@photo/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Cloud,
  FolderOpen,
  Images,
  KeyRound,
  LogOut,
  MessagesSquare,
  Settings,
  Star,
  Ticket,
  UserRound,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiFetch } from "./api";
import { useAuth } from "./auth";
import { useDifyChatWidget } from "./use-dify-chat-widget";

/**
 * header 导航链接共用样式：未选中统一 neutral-400、仅 hover 变白；
 * 选中态由 TanStack Router `<Link>` 写入的 `data-status="active"` 驱动
 * （同时自动带 `aria-current="page"`），路径前缀匹配沿用 `<Link>` 默认语义
 * （如 `/albums/<albumId>` 时「专辑」保持选中）。padding 对所有 tab 恒定，切换不抖动。
 */
const NAV_LINK_CLASS =
  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-neutral-400 transition-colors hover:text-white data-[status=active]:bg-neutral-800 data-[status=active]:text-neutral-100 data-[status=active]:hover:text-neutral-100";

/**
 * 后台右下角两个悬浮球竖排（JIANGLIUER-575）：Dify 气泡贴角（bottom 1rem + 48px 高），
 * 聊天室球在其上方留 12px 间隙 → 聊天室球距底 = 1rem + 48px + 12px = 76px。
 * ChatWidget 默认 bottom-5（20px），故额外抬高 56px；右缘统一 1rem——ChatWidget 用
 * `sm:right-4` 覆盖自带的 `sm:right-6`，Dify 气泡靠 index.css 的
 * `--dify-chatbot-bubble-button-right: 1rem`。
 */
const CHAT_WIDGET_BOTTOM_OFFSET_PX = 56;

/**
 * 后台页骨架：顶部导航（按角色显示，ADR 0008）。
 * 超管：专辑 / 照片库 / 精选 / 网盘 / 用户管理 / 站点设置 / 邀请码 / 修改密码；
 * 普通租户：专辑 / 邀请码 / 修改密码。右侧当前显示名（昵称优先，点击进「个人资料」）+ 退出。
 * 已登录态全局挂载 Dify 悬浮聊天助手（ADR 0009）；登出后由登录页清理。
 */
export function AdminShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isSuperAdmin = user?.role === "super_admin";
  useDifyChatWidget(user);

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // 会话已失效也照常回登录页
    }
    // 不在这里直接 cleanupDifyChatWidget：登出瞬间 AdminShell 可能因缓存清理
    // 短暂重挂载并以旧 user 重跑 useDifyChatWidget，提前清理会让它重新注入脚本；
    // 清理统一交给登录页 effect（user 为空时）在路由落定后执行。
    queryClient.clear();
    toast.success("已退出登录");
    void navigate({ to: "/login" });
  }

  // pb-36（144px）为主内容底部安全间距：两悬浮球竖排约占右下 124px（76 + 48），
  // 滚动到底时最后一个可交互元素不被遮挡；padding 计入 min-h-dvh（border-box），短页不产生滚动条。
  return (
    <div className="flex min-h-dvh flex-col pb-36">
      <header className="shrink-0 border-b border-neutral-800">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-8 sm:py-4">
          <nav className="-mx-2.5 flex flex-wrap items-center gap-0.5 sm:gap-1">
            <Link className={NAV_LINK_CLASS} to="/albums">
              <FolderOpen size={15} />
              专辑
            </Link>
            {isSuperAdmin && (
              <>
                <Link className={NAV_LINK_CLASS} to="/photos">
                  <Images size={15} />
                  照片库
                </Link>
                <Link className={NAV_LINK_CLASS} to="/featured">
                  <Star size={15} />
                  精选
                </Link>
                <Link className={NAV_LINK_CLASS} to="/netdisk">
                  <Cloud size={15} />
                  网盘
                </Link>
                <Link className={NAV_LINK_CLASS} to="/users">
                  <Users size={15} />
                  用户管理
                </Link>
                <Link className={NAV_LINK_CLASS} to="/chat">
                  <MessagesSquare size={15} />
                  聊天管理
                </Link>
                <Link className={NAV_LINK_CLASS} to="/settings">
                  <Settings size={15} />
                  站点设置
                </Link>
              </>
            )}
            <Link className={NAV_LINK_CLASS} to="/invites">
              <Ticket size={15} />
              邀请码
            </Link>
            <Link className={NAV_LINK_CLASS} to="/change-password">
              <KeyRound size={15} />
              修改密码
            </Link>
          </nav>
          <div className="flex items-center gap-2 text-sm text-neutral-400">
            {user && (
              <>
                <Link
                  className={NAV_LINK_CLASS}
                  title={`个人资料（账号 ${user.username}）`}
                  to="/profile"
                >
                  <UserRound size={14} />
                  {displayNameOf(user.nickname, user.username)}
                </Link>
                {isSuperAdmin && <Badge variant="secondary">超管</Badge>}
                <Button
                  onClick={() => void handleLogout()}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <LogOut size={14} />
                  退出
                </Button>
              </>
            )}
          </div>
        </div>
      </header>
      {children}
      {user && (
        <ChatWidget
          apiBase=""
          bottomOffset={CHAT_WIDGET_BOTTOM_OFFSET_PX}
          className="sm:right-4"
          identity={{
            kind: "user",
            userId: user.id,
            displayName: displayNameOf(user.nickname, user.username),
            canModerate: isSuperAdmin,
          }}
          position="bottom-right"
          room="admin"
        />
      )}
    </div>
  );
}

/** GET /admin/albums/:id/photos 的行结构（成员照片行，sortOrder 为专辑内顺序）。 */
export interface AlbumPhotoRow {
  id: string;
  publicId: string;
  title: string | null;
  caption: string | null;
  tenantId: string;
  ownerUsername: string;
  ownerNickname: string | null;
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
