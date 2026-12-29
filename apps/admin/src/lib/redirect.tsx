import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

/** 路由 location.pathname 去掉末尾斜杠（basepath 已被 TanStack Router 剥离）。 */
export function normalizePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

/**
 * 幂等重定向（JIANGLIUER-539）。
 *
 * 不用 TanStack Router 的 `<Navigate>`：它每次渲染都会重新调用 `navigate`
 * （依赖 props 对象身份）。若所在守卫同时订阅了 location（如 `RequireAuth`），
 * 导航尚未提交时守卫重渲染就会再次 `navigate` 取消上一次导航，形成无限循环
 * 把页面卡死。这里按路由 location 的 pathname 判断，已在目标路径就不再跳。
 */
export function Redirect({ to }: { to: string }) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const atTarget = normalizePath(pathname) === normalizePath(to);

  useEffect(() => {
    if (!atTarget) {
      void navigate({ to, replace: true });
    }
  }, [atTarget, navigate, to]);

  return null;
}
