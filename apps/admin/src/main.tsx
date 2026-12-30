import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { AlbumDetailPage } from "./features/albums/album-detail-page";
import { AlbumsPage } from "./features/albums/albums-page";
import { ChangePasswordPage } from "./features/auth/change-password-page";
import { LoginPage } from "./features/auth/login-page";
import { ChatManagementPage } from "./features/chat/chat-management-page";
import { FeaturedPage } from "./features/featured/featured-page";
import { InvitesPage } from "./features/invites/invites-page";
import { NetdiskPage } from "./features/netdisk/netdisk-page";
import { PhotosPage } from "./features/photos/photos-page";
import { ProfilePage } from "./features/profile/profile-page";
import { SettingsPage } from "./features/settings/settings-page";
import { UsersPage } from "./features/users/users-page";
import { AuthProvider, useAuth } from "./lib/auth";
import { normalizePath, Redirect } from "./lib/redirect";
import "./index.css";

const queryClient = new QueryClient();

/** 登录守卫（ADR 0008）：未登录 → /login；首次登录强制改密前只允许 /change-password。 */
function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-neutral-400">
        加载中…
      </div>
    );
  }
  if (!user) {
    return <Redirect to="/login" />;
  }
  if (
    user.mustChangePassword &&
    normalizePath(location.pathname) !== normalizePath("/change-password")
  ) {
    return <Redirect to="/change-password" />;
  }
  return <>{children}</>;
}

/** 超管专属路由守卫：普通租户一律回专辑页。 */
function RequireSuperAdmin({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== "super_admin") {
    return <Redirect to="/albums" />;
  }
  return <>{children}</>;
}

const rootRoute = createRootRoute({
  component: () => (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  ),
  notFoundComponent: () => <Redirect to="/albums" />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => <Redirect to="/albums" />,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});

const authedLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: "authed",
  component: () => (
    <RequireAuth>
      <Outlet />
    </RequireAuth>
  ),
});

const changePasswordRoute = createRoute({
  getParentRoute: () => authedLayout,
  path: "/change-password",
  component: ChangePasswordPage,
});

const profileRoute = createRoute({
  getParentRoute: () => authedLayout,
  path: "/profile",
  component: ProfilePage,
});

const albumsRoute = createRoute({
  getParentRoute: () => authedLayout,
  path: "/albums",
  component: AlbumsPage,
});

const albumDetailRoute = createRoute({
  getParentRoute: () => authedLayout,
  path: "/albums/$albumId",
  component: AlbumDetailPage,
});

const invitesRoute = createRoute({
  getParentRoute: () => authedLayout,
  path: "/invites",
  component: InvitesPage,
});

const superLayout = createRoute({
  getParentRoute: () => authedLayout,
  id: "super",
  component: () => (
    <RequireSuperAdmin>
      <Outlet />
    </RequireSuperAdmin>
  ),
});

const photosRoute = createRoute({
  getParentRoute: () => superLayout,
  path: "/photos",
  component: PhotosPage,
  validateSearch: (search: Record<string, unknown>): { tenantId?: string } => ({
    tenantId:
      typeof search.tenantId === "string" && search.tenantId
        ? search.tenantId
        : undefined,
  }),
});

const usersRoute = createRoute({
  getParentRoute: () => superLayout,
  path: "/users",
  component: UsersPage,
});

const chatRoute = createRoute({
  getParentRoute: () => superLayout,
  path: "/chat",
  component: ChatManagementPage,
});

const featuredRoute = createRoute({
  getParentRoute: () => superLayout,
  path: "/featured",
  component: FeaturedPage,
});

const netdiskRoute = createRoute({
  getParentRoute: () => superLayout,
  path: "/netdisk",
  component: NetdiskPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => superLayout,
  path: "/settings",
  component: SettingsPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  authedLayout.addChildren([
    changePasswordRoute,
    profileRoute,
    albumsRoute,
    albumDetailRoute,
    invitesRoute,
    superLayout.addChildren([
      photosRoute,
      usersRoute,
      chatRoute,
      featuredRoute,
      netdiskRoute,
      settingsRoute,
    ]),
  ]),
]);

const router = createRouter({
  routeTree,
  basepath: "/admin",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      {/* 接口操作的成功/失败提示；移动端居中更易看到 */}
      <Toaster position="bottom-center" />
    </QueryClientProvider>
  </StrictMode>,
);
