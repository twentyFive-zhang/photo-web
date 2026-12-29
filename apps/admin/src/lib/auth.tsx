import type { AuthUser } from "@photo/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
} from "react";
import { apiFetch } from "./api";

export const AUTH_ME_QUERY_KEY = ["auth-me"] as const;

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  setUser: (user: AuthUser | null) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * 当前登录态（ADR 0008）：`GET /admin/auth/me` 作为唯一来源。
 * 登录/注册/改密成功后用 setUser 写入缓存；登出清空并让路由守卫跳回登录页。
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const meQuery = useQuery({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: () => apiFetch<AuthUser>("/admin/auth/me"),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const setUser = useCallback(
    (user: AuthUser | null) => {
      queryClient.setQueryData(AUTH_ME_QUERY_KEY, user);
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    await apiFetch<void>("/admin/auth/logout", { method: "POST" });
    queryClient.setQueryData(AUTH_ME_QUERY_KEY, null);
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: meQuery.data ?? null,
      isLoading: meQuery.isPending,
      setUser,
      logout,
    }),
    [meQuery.data, meQuery.isPending, setUser, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth 必须在 AuthProvider 内使用");
  }
  return context;
}
