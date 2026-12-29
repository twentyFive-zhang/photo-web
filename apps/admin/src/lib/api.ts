export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const LOGIN_PATH = "/admin/login";

/**
 * 401 时不整页跳登录页的接口：
 * - `/admin/auth/login`：登录失败由表单自行展示错误；
 * - `/admin/auth/me`：初始登录态探测，未登录交给路由守卫做客户端重定向
 *   （整页 assign 与路由 history 竞争，JIANGLIUER-539）。
 */
const SILENT_401_PATHS = new Set(["/admin/auth/login", "/admin/auth/me"]);

/**
 * 统一 API 客户端：走 vite proxy（/api → API），同源 cookie 携带 session
 * （ADR 0008 内置登录）。除登录与登录态探测接口外收到 401 时跳回登录页。
 */
export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const isFormData = init?.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    ...(isFormData
      ? {}
      : { headers: { "content-type": "application/json", ...init?.headers } }),
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const data = res.headers.get("content-type")?.includes("application/json")
    ? await res.json()
    : null;

  if (!res.ok) {
    // 登录失败/未登录探测的 401 由页面自行处理；其他接口 401 = 会话失效 → 回登录页
    if (
      res.status === 401 &&
      !SILENT_401_PATHS.has(path) &&
      !window.location.pathname.replace(/\/+$/, "").endsWith("/login")
    ) {
      window.location.assign(LOGIN_PATH);
    }
    const message =
      (data as { message?: string } | null)?.message ??
      `请求失败（HTTP ${res.status}）`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

/** rendition key → 本地媒体 URL（dev 走 vite proxy，生产同域 /media）。 */
export function mediaUrl(key: string): string {
  return `/media/${key}`;
}
