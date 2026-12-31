import "reflect-metadata";
import { describe, expect, test } from "bun:test";
import {
  type ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { BaiduController } from "../baidu/baidu.controller.js";
import { FeaturedController } from "../featured/featured.controller.js";
import { ImportController } from "../import/import.controller.js";
import { NetdiskController } from "../netdisk/netdisk.controller.js";
import { ParallaxController } from "../parallax/parallax.controller.js";
import { PhotoController } from "../photo/photo.controller.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import { SettingsController } from "../settings/settings.controller.js";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import {
  ALLOW_PENDING_PASSWORD_CHANGE_KEY,
  AllowPendingPasswordChange,
  type AuthedRequest,
  IS_PUBLIC_KEY,
  Public,
  readCookie,
  SUPER_ADMIN_KEY,
  SuperAdmin,
} from "./current-user.js";
import type { SessionService } from "./session.service.js";
import { UserController } from "./user.controller.js";

/** AuthGuard 单测 + 装饰器元数据断言（ADR 0008 安全约束）。 */

class DemoController {
  @Public()
  publicRoute(): void {}

  @AllowPendingPasswordChange()
  pendingRoute(): void {}

  @SuperAdmin()
  superRoute(): void {}

  normalRoute(): void {}
}

interface FakeUserRow {
  id: string;
  username: string;
  role: "super_admin" | "user";
  mustChangePassword: boolean;
  disabled: boolean;
  tenantId: string;
  tenant: { name: string; nickname: string | null; deletedAt: Date | null };
}

const BASE_USER: FakeUserRow = {
  id: "user-1",
  username: "alice",
  role: "user",
  mustChangePassword: false,
  disabled: false,
  tenantId: "tenant-1",
  tenant: { name: "alice", nickname: "爱丽丝", deletedAt: null },
};

function makeContext(options: {
  path: string;
  handler: (this: unknown, ...args: never[]) => unknown;
  cls: object;
  cookie?: string;
}): { context: ExecutionContext; request: AuthedRequest } {
  const request = {
    originalUrl: options.path,
    url: options.path,
    headers: options.cookie ? { cookie: options.cookie } : {},
  } as AuthedRequest;
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => options.handler,
    getClass: () => options.cls,
  } as unknown as ExecutionContext;
  return { context, request };
}

function makeGuard(options: {
  user?: FakeUserRow | null;
  session?: { userId: string } | null;
  destroyError?: Error;
}) {
  const destroyed: string[] = [];
  const prisma = {
    user: {
      findUnique: async () => options.user ?? null,
    },
  } as unknown as PrismaService;
  const sessions = {
    get: async () => options.session ?? null,
    destroy: async (sid: string) => {
      if (options.destroyError) {
        throw options.destroyError;
      }
      destroyed.push(sid);
    },
  } as unknown as SessionService;
  const guard = new AuthGuard(new Reflector(), prisma, sessions);
  return { guard, destroyed };
}

describe("AuthGuard", () => {
  test("非 /api/admin 路径直接放行（公开站与 /media 不受影响）", async () => {
    const { guard, destroyed } = makeGuard({});
    const { context } = makeContext({
      path: "/api/albums",
      handler: DemoController.prototype.normalRoute,
      cls: DemoController,
    });
    expect(await guard.canActivate(context)).toBe(true);
    expect(destroyed).toEqual([]);
  });

  test("@Public 路由免登录放行", async () => {
    const { guard, destroyed } = makeGuard({});
    const { context } = makeContext({
      path: "/api/admin/demo/public",
      handler: DemoController.prototype.publicRoute,
      cls: DemoController,
    });
    expect(await guard.canActivate(context)).toBe(true);
    expect(destroyed).toEqual([]);
  });

  test("无 cookie → 401 未登录", async () => {
    const { guard } = makeGuard({});
    const { context } = makeContext({
      path: "/api/admin/photos",
      handler: DemoController.prototype.normalRoute,
      cls: DemoController,
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(guard.canActivate(context)).rejects.toThrow("未登录");
  });

  test("session 不存在 → 401 未登录或会话已过期（query 不影响拦截）", async () => {
    const { guard } = makeGuard({ session: null });
    const { context } = makeContext({
      path: "/api/admin/photos?tenantId=x",
      handler: DemoController.prototype.normalRoute,
      cls: DemoController,
      cookie: "photo_sid=stale",
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      "未登录或会话已过期",
    );
  });

  test("用户不存在或租户已删除 → 销毁 session 并 401", async () => {
    const missing = makeGuard({ session: { userId: "user-1" }, user: null });
    const missingCtx = makeContext({
      path: "/api/admin/photos",
      handler: DemoController.prototype.normalRoute,
      cls: DemoController,
      cookie: "photo_sid=sid-1",
    });
    await expect(missing.guard.canActivate(missingCtx.context)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(missing.destroyed).toEqual(["sid-1"]);

    const deletedTenant = makeGuard({
      session: { userId: "user-1" },
      user: {
        ...BASE_USER,
        tenant: { name: "alice", nickname: null, deletedAt: new Date() },
      },
    });
    const deletedCtx = makeContext({
      path: "/api/admin/photos",
      handler: DemoController.prototype.normalRoute,
      cls: DemoController,
      cookie: "photo_sid=sid-2",
    });
    await expect(
      deletedTenant.guard.canActivate(deletedCtx.context),
    ).rejects.toThrow(UnauthorizedException);
    expect(deletedTenant.destroyed).toEqual(["sid-2"]);
  });

  test("禁用用户持有未失效 session → 销毁 session 并 403 账号已被禁用", async () => {
    const { guard, destroyed } = makeGuard({
      session: { userId: "user-1" },
      user: { ...BASE_USER, disabled: true },
    });
    const { context } = makeContext({
      path: "/api/admin/photos",
      handler: DemoController.prototype.normalRoute,
      cls: DemoController,
      cookie: "photo_sid=sid-3",
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(guard.canActivate(context)).rejects.toThrow("账号已被禁用");
    // 两次调用都会加上销毁记录
    expect(destroyed.length).toBeGreaterThanOrEqual(1);
  });

  test("mustChangePassword：普通路由 403 请先修改初始密码；放行路由挂载 authUser", async () => {
    const { guard } = makeGuard({
      session: { userId: "user-1" },
      user: { ...BASE_USER, mustChangePassword: true },
    });

    const blocked = makeContext({
      path: "/api/admin/photos",
      handler: DemoController.prototype.normalRoute,
      cls: DemoController,
      cookie: "photo_sid=sid-4",
    });
    await expect(guard.canActivate(blocked.context)).rejects.toThrow(
      "请先修改初始密码",
    );

    const allowed = makeContext({
      path: "/api/admin/demo/pending",
      handler: DemoController.prototype.pendingRoute,
      cls: DemoController,
      cookie: "photo_sid=sid-4",
    });
    expect(await guard.canActivate(allowed.context)).toBe(true);
    expect(allowed.request.authUser).toEqual({
      id: "user-1",
      username: "alice",
      nickname: "爱丽丝",
      role: "user",
      mustChangePassword: true,
      tenantId: "tenant-1",
      tenantName: "alice",
      sessionId: "sid-4",
    });
  });

  test("@SuperAdmin：普通用户 403 仅超级管理员可操作；超管放行", async () => {
    const normal = makeGuard({
      session: { userId: "user-1" },
      user: BASE_USER,
    });
    const normalCtx = makeContext({
      path: "/api/admin/demo/super",
      handler: DemoController.prototype.superRoute,
      cls: DemoController,
      cookie: "photo_sid=sid-5",
    });
    await expect(normal.guard.canActivate(normalCtx.context)).rejects.toThrow(
      "仅超级管理员可操作",
    );

    const superAdmin = makeGuard({
      session: { userId: "user-1" },
      user: { ...BASE_USER, role: "super_admin" },
    });
    const superCtx = makeContext({
      path: "/api/admin/demo/super",
      handler: DemoController.prototype.superRoute,
      cls: DemoController,
      cookie: "photo_sid=sid-6",
    });
    expect(await superAdmin.guard.canActivate(superCtx.context)).toBe(true);
    expect(superCtx.request.authUser?.role).toBe("super_admin");
  });

  test("合法请求挂载 authUser 并放行", async () => {
    const { guard, destroyed } = makeGuard({
      session: { userId: "user-1" },
      user: BASE_USER,
    });
    const { context, request } = makeContext({
      path: "/api/admin/photos",
      handler: DemoController.prototype.normalRoute,
      cls: DemoController,
      cookie: "other=1; photo_sid=sid-7; foo=bar",
    });
    expect(await guard.canActivate(context)).toBe(true);
    expect(destroyed).toEqual([]);
    expect(request.authUser?.sessionId).toBe("sid-7");
    expect(request.authUser?.tenantId).toBe("tenant-1");
  });

  test("@SuperAdmin 同样作用于类级别（整个控制器）", async () => {
    @SuperAdmin()
    class SuperOnlyController {
      route(): void {}
    }
    const { guard } = makeGuard({
      session: { userId: "user-1" },
      user: BASE_USER,
    });
    const { context } = makeContext({
      path: "/api/admin/super-only",
      handler: SuperOnlyController.prototype.route,
      cls: SuperOnlyController,
      cookie: "photo_sid=sid-8",
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      "仅超级管理员可操作",
    );
  });
});

describe("readCookie", () => {
  test("解析指定 cookie，忽略空值与不完整头", () => {
    expect(readCookie("a=1; photo_sid=abc; b=2", "photo_sid")).toBe("abc");
    expect(readCookie("photo_sid=; a=1", "photo_sid")).toBeUndefined();
    expect(readCookie(undefined, "photo_sid")).toBeUndefined();
    expect(readCookie("other=1", "photo_sid")).toBeUndefined();
  });
});

describe("装饰器元数据（ADR 0008 路由白名单与角色约束）", () => {
  test("免登录白名单恰好 4 个：login / verify-invite / register / baidu callback", () => {
    const controllers = [
      AuthController,
      BaiduController,
      FeaturedController,
      ImportController,
      NetdiskController,
      PhotoController,
      ParallaxController,
      SettingsController,
      UserController,
    ];
    const publicRoutes: string[] = [];
    for (const controller of controllers) {
      const descriptors = Object.getOwnPropertyDescriptors(
        controller.prototype,
      );
      for (const [name, descriptor] of Object.entries(descriptors)) {
        if (name === "constructor") {
          continue;
        }
        const handler = descriptor.value;
        if (
          typeof handler === "function" &&
          Reflect.getMetadata(IS_PUBLIC_KEY, handler) === true
        ) {
          publicRoutes.push(`${controller.name}.${name}`);
        }
      }
    }
    expect(publicRoutes.sort()).toEqual([
      "AuthController.login",
      "AuthController.register",
      "AuthController.verifyInvite",
      "BaiduController.callback",
    ]);
  });

  test("登录限速 @Throttle：5 次 / 60 秒", () => {
    const handler = AuthController.prototype.login;
    expect(Reflect.getMetadata("THROTTLER:LIMITdefault", handler)).toBe(5);
    expect(Reflect.getMetadata("THROTTLER:TTLdefault", handler)).toBe(60_000);
  });

  test("待改密放行仅 me / change-password / logout", () => {
    for (const method of ["me", "changePassword", "logout"] as const) {
      expect(
        Reflect.getMetadata(
          ALLOW_PENDING_PASSWORD_CHANGE_KEY,
          AuthController.prototype[method],
        ),
      ).toBe(true);
    }
    expect(
      Reflect.getMetadata(
        ALLOW_PENDING_PASSWORD_CHANGE_KEY,
        AuthController.prototype.login,
      ),
    ).toBeUndefined();
    // 改昵称不属于待改密放行范围：首次改密前不可用
    expect(
      Reflect.getMetadata(
        ALLOW_PENDING_PASSWORD_CHANGE_KEY,
        AuthController.prototype.updateProfile,
      ),
    ).toBeUndefined();
  });

  test("超管专属：settings / baidu / netdisk / import / users 控制器整体；featured 全量替换与移出、照片重建与深度重算单路由", () => {
    for (const controller of [
      SettingsController,
      BaiduController,
      NetdiskController,
      ImportController,
      UserController,
    ]) {
      expect(Reflect.getMetadata(SUPER_ADMIN_KEY, controller)).toBe(true);
    }
    // featured：只有全量替换/重排（set）与移出（remove）仅超管；列表（list）与单张加入（add）对所有登录用户开放（JIANGLIUER-578）
    expect(
      Reflect.getMetadata(SUPER_ADMIN_KEY, FeaturedController.prototype.set),
    ).toBe(true);
    expect(
      Reflect.getMetadata(SUPER_ADMIN_KEY, FeaturedController.prototype.remove),
    ).toBe(true);
    expect(
      Reflect.getMetadata(SUPER_ADMIN_KEY, FeaturedController.prototype.list),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(SUPER_ADMIN_KEY, FeaturedController.prototype.add),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(SUPER_ADMIN_KEY, FeaturedController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        SUPER_ADMIN_KEY,
        PhotoController.prototype.rebuildRenditions,
      ),
    ).toBe(true);
    expect(
      Reflect.getMetadata(
        SUPER_ADMIN_KEY,
        ParallaxController.prototype.rebuildDepth,
      ),
    ).toBe(true);
    expect(
      Reflect.getMetadata(
        SUPER_ADMIN_KEY,
        ParallaxController.prototype.rebuildDepthBatch,
      ),
    ).toBe(true);
    expect(
      Reflect.getMetadata(SUPER_ADMIN_KEY, ParallaxController.prototype.stats),
    ).toBe(true);
    // 专辑与照片日常接口对所有登录角色开放（无类级超管限制）
    expect(
      Reflect.getMetadata(SUPER_ADMIN_KEY, PhotoController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(SUPER_ADMIN_KEY, ParallaxController),
    ).toBeUndefined();
  });
});
