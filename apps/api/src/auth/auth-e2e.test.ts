import "reflect-metadata";
import { describe, expect, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service.js";
import { StorageService } from "../storage/storage.service.js";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { InviteController } from "./invite.controller.js";
import { InviteService } from "./invite.service.js";
import { hashPassword, verifyPassword } from "./password.util.js";
import { SessionService } from "./session.service.js";
import { UserController } from "./user.controller.js";
import { UserService } from "./user.service.js";

/**
 * ADR 0008 鉴权/邀请码/用户管理 HTTP 端到端测试：
 * 真 Nest 应用（真路由 + 真 AuthGuard + 真 ThrottlerGuard + 真控制器/服务），
 * 只把 Prisma / Redis session / Storage 换成内存假体，不碰数据库与 Redis。
 * 覆盖：bootstrap、登录/cookie/登出、限速 5 次/分钟/IP、强制改密与踢其他 session、
 * 邀请码生命周期（生成/校验/一码多人/过期/撤销/上限/归属）、两步注册、租户隔离的用户管理、
 * 超管专属路由 403、禁用/重置密码/删除（用户名永久占位）。
 */

interface FakeTenant {
  id: string;
  name: string;
  nickname: string | null;
  socialLinks: unknown;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeUser {
  id: string;
  username: string;
  passwordHash: string;
  role: "super_admin" | "user";
  mustChangePassword: boolean;
  disabled: boolean;
  tenantId: string;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeInvite {
  id: string;
  code: string;
  createdById: string;
  revokedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

interface FakeRedemption {
  id: string;
  inviteId: string;
  userId: string | null;
  tenantId: string;
  usedAt: Date;
}

interface FakePhotoRow {
  tenantId: string;
  originalKey: string;
  publicId: string;
  renditions: { key: string }[];
}

interface FindArgs {
  where?: Record<string, unknown>;
  data?: Record<string, unknown>;
  include?: Record<string, unknown>;
  select?: Record<string, unknown>;
  orderBy?: Record<string, unknown>;
}

function p2002(): never {
  throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "6.19.3",
  });
}

function dateGt(actual: Date, condition: unknown): boolean {
  return condition instanceof Date
    ? actual.getTime() > condition.getTime()
    : true;
}

/** 内存版 Prisma 子集：仅实现鉴权/邀请码/用户管理链路用到的查询。 */
class InMemoryPrisma {
  tenants: FakeTenant[] = [];
  users: FakeUser[] = [];
  invites: FakeInvite[] = [];
  redemptions: FakeRedemption[] = [];
  photos: FakePhotoRow[] = [];
  albums: { id: string; tenantId: string }[] = [];
  tags: { id: string; tenantId: string }[] = [];
  private seq = 0;

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.seq}`;
  }

  seedTenant(
    name: string,
    opts: { deletedAt?: Date | null; nickname?: string | null } = {},
  ): FakeTenant {
    const now = new Date();
    const tenant: FakeTenant = {
      id: this.nextId("tenant"),
      name,
      nickname: opts.nickname ?? null,
      socialLinks: null,
      deletedAt: opts.deletedAt ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.tenants.push(tenant);
    return tenant;
  }

  async seedUser(input: {
    username: string;
    password: string;
    role?: "super_admin" | "user";
    mustChangePassword?: boolean;
    disabled?: boolean;
    tenantId?: string;
  }): Promise<FakeUser> {
    const tenant = input.tenantId
      ? this.tenants.find((item) => item.id === input.tenantId)
      : this.seedTenant(input.username);
    if (!tenant) {
      throw new Error(`tenant not found: ${input.tenantId}`);
    }
    const now = new Date();
    const user: FakeUser = {
      id: this.nextId("user"),
      username: input.username,
      passwordHash: await hashPassword(input.password),
      role: input.role ?? "user",
      mustChangePassword: input.mustChangePassword ?? false,
      disabled: input.disabled ?? false,
      tenantId: tenant.id,
      createdAt: now,
      updatedAt: now,
    };
    this.users.push(user);
    return user;
  }

  private hydrateUser(user: FakeUser, include?: Record<string, unknown>) {
    if (!include?.tenant) {
      return { ...user };
    }
    const tenant = this.tenants.find((item) => item.id === user.tenantId);
    return {
      ...user,
      tenant: {
        name: tenant?.name ?? "",
        nickname: tenant?.nickname ?? null,
        socialLinks: tenant?.socialLinks ?? null,
        deletedAt: tenant?.deletedAt ?? null,
      },
    };
  }

  private hydrateInvite(invite: FakeInvite) {
    const creator = this.users.find((item) => item.id === invite.createdById);
    const nicknameOf = (user: FakeUser | undefined) =>
      this.tenants.find((item) => item.id === user?.tenantId)?.nickname ?? null;
    const redemptions = this.redemptions
      .filter((item) => item.inviteId === invite.id)
      .sort((a, b) => a.usedAt.getTime() - b.usedAt.getTime())
      .map((redemption) => {
        const tenant = this.tenants.find(
          (item) => item.id === redemption.tenantId,
        );
        return {
          ...redemption,
          tenant: {
            name: tenant?.name ?? "",
            nickname: tenant?.nickname ?? null,
          },
        };
      });
    return {
      ...invite,
      createdBy: {
        username: creator?.username ?? "",
        tenant: { nickname: nicknameOf(creator) },
      },
      redemptions,
    };
  }

  tenant = {
    upsert: async (args: FindArgs) => {
      const name = args.where?.name as string;
      const existing = this.tenants.find((item) => item.name === name);
      if (existing) {
        return { ...existing };
      }
      const data = args.data ?? args.where ?? { name };
      return this.seedTenant((data.name as string) ?? name);
    },
    findUnique: async (args: FindArgs) => {
      const where = args.where ?? {};
      const tenant = where.id
        ? this.tenants.find((item) => item.id === where.id)
        : this.tenants.find((item) => item.name === where.name);
      return tenant ? { ...tenant } : null;
    },
    create: async (args: FindArgs) => {
      const data = args.data ?? {};
      const name = data.name as string;
      if (this.tenants.some((item) => item.name === name)) {
        p2002();
      }
      return this.seedTenant(name, {
        nickname: (data.nickname as string | null | undefined) ?? null,
      });
    },
    update: async (args: FindArgs) => {
      const where = args.where ?? {};
      const tenant = this.tenants.find((item) => item.id === where.id);
      if (!tenant) {
        throw new Error("tenant not found");
      }
      Object.assign(tenant, args.data ?? {}, { updatedAt: new Date() });
      return { ...tenant };
    },
  };

  user = {
    count: async () => this.users.length,
    findUnique: async (args: FindArgs) => {
      const where = args.where ?? {};
      const user = where.id
        ? this.users.find((item) => item.id === where.id)
        : this.users.find((item) => item.username === where.username);
      return user ? this.hydrateUser(user, args.include) : null;
    },
    findMany: async (args: FindArgs = {}) => {
      const list = [...this.users].sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
      );
      return list.map((user) => this.hydrateUser(user, args.include));
    },
    create: async (args: FindArgs) => {
      const data = args.data ?? {};
      const username = data.username as string;
      if (this.users.some((item) => item.username === username)) {
        p2002();
      }
      const now = new Date();
      const user: FakeUser = {
        id: this.nextId("user"),
        username,
        passwordHash: data.passwordHash as string,
        role: (data.role as FakeUser["role"]) ?? "user",
        mustChangePassword: Boolean(data.mustChangePassword ?? false),
        disabled: Boolean(data.disabled ?? false),
        tenantId: data.tenantId as string,
        createdAt: now,
        updatedAt: now,
      };
      this.users.push(user);
      return this.hydrateUser(user, args.include);
    },
    update: async (args: FindArgs) => {
      const where = args.where ?? {};
      const user = this.users.find((item) => item.id === where.id);
      if (!user) {
        throw new Error("user not found");
      }
      Object.assign(user, args.data ?? {}, { updatedAt: new Date() });
      return this.hydrateUser(user, args.include);
    },
    deleteMany: async (args: FindArgs) => {
      const where = args.where ?? {};
      const removedIds = this.users
        .filter((item) =>
          where.tenantId ? item.tenantId === where.tenantId : false,
        )
        .map((item) => item.id);
      this.users = this.users.filter((item) => !removedIds.includes(item.id));
      // 模拟 DB 外键：用户被删 → 其创建的邀请码级联删除（兑换记录随之级联）；
      // 其作为兑换人的记录 userId 置空（SetNull），租户行保留 → 仍可展示租户名
      const removedInviteIds = this.invites
        .filter((item) => removedIds.includes(item.createdById))
        .map((item) => item.id);
      this.invites = this.invites.filter(
        (item) => !removedInviteIds.includes(item.id),
      );
      this.redemptions = this.redemptions.filter(
        (item) => !removedInviteIds.includes(item.inviteId),
      );
      for (const redemption of this.redemptions) {
        if (redemption.userId && removedIds.includes(redemption.userId)) {
          redemption.userId = null;
        }
      }
      return { count: removedIds.length };
    },
  };

  inviteCode = {
    count: async (args: FindArgs) => {
      const where = args.where ?? {};
      return this.invites.filter((invite) => {
        if (where.createdById && invite.createdById !== where.createdById) {
          return false;
        }
        if (where.revokedAt === null && invite.revokedAt !== null) {
          return false;
        }
        const expiresAt = where.expiresAt as { gt?: Date } | undefined;
        if (expiresAt?.gt && !dateGt(invite.expiresAt, expiresAt.gt)) {
          return false;
        }
        return true;
      }).length;
    },
    findUnique: async (args: FindArgs) => {
      const where = args.where ?? {};
      const invite = where.id
        ? this.invites.find((item) => item.id === where.id)
        : this.invites.find((item) => item.code === where.code);
      return invite ? this.hydrateInvite(invite) : null;
    },
    findMany: async (args: FindArgs = {}) => {
      const where = args.where ?? {};
      return this.invites
        .filter((invite) =>
          where.createdById ? invite.createdById === where.createdById : true,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((invite) => this.hydrateInvite(invite));
    },
    create: async (args: FindArgs) => {
      const data = args.data ?? {};
      const code = data.code as string;
      if (this.invites.some((item) => item.code === code)) {
        p2002();
      }
      const invite: FakeInvite = {
        id: this.nextId("invite"),
        code,
        createdById: data.createdById as string,
        revokedAt: (data.revokedAt as Date | undefined) ?? null,
        expiresAt: data.expiresAt as Date,
        createdAt: new Date(),
      };
      this.invites.push(invite);
      return this.hydrateInvite(invite);
    },
    update: async (args: FindArgs) => {
      const where = args.where ?? {};
      const invite = this.invites.find((item) => item.id === where.id);
      if (!invite) {
        throw new Error("invite not found");
      }
      Object.assign(invite, args.data ?? {});
      return this.hydrateInvite(invite);
    },
  };

  inviteRedemption = {
    create: async (args: FindArgs) => {
      const data = args.data ?? {};
      const inviteId = data.inviteId as string;
      const userId = (data.userId as string | undefined) ?? null;
      const tenantId = data.tenantId as string;
      if (
        userId !== null &&
        this.redemptions.some(
          (item) => item.inviteId === inviteId && item.userId === userId,
        )
      ) {
        p2002();
      }
      if (
        this.redemptions.some(
          (item) => item.inviteId === inviteId && item.tenantId === tenantId,
        )
      ) {
        p2002();
      }
      const redemption: FakeRedemption = {
        id: this.nextId("redemption"),
        inviteId,
        userId,
        tenantId,
        usedAt: (data.usedAt as Date | undefined) ?? new Date(),
      };
      this.redemptions.push(redemption);
      return { ...redemption };
    },
  };

  photo = {
    groupBy: async () => {
      const counts = new Map<string, number>();
      for (const photo of this.photos) {
        counts.set(photo.tenantId, (counts.get(photo.tenantId) ?? 0) + 1);
      }
      return [...counts.entries()].map(([tenantId, count]) => ({
        tenantId,
        _count: { _all: count },
      }));
    },
    count: async (args: FindArgs = {}) => {
      const where = args.where ?? {};
      return this.photos.filter((photo) =>
        where.tenantId ? photo.tenantId === where.tenantId : true,
      ).length;
    },
    findMany: async (args: FindArgs = {}) => {
      const where = args.where ?? {};
      return this.photos
        .filter((photo) =>
          where.tenantId ? photo.tenantId === where.tenantId : true,
        )
        .map((photo) => ({
          ...photo,
          renditions: [...photo.renditions],
        }));
    },
    deleteMany: async (args: FindArgs) => {
      const where = args.where ?? {};
      const before = this.photos.length;
      this.photos = this.photos.filter((photo) =>
        where.tenantId ? photo.tenantId !== where.tenantId : false,
      );
      return { count: before - this.photos.length };
    },
  };

  album = {
    groupBy: async () => {
      const counts = new Map<string, number>();
      for (const album of this.albums) {
        counts.set(album.tenantId, (counts.get(album.tenantId) ?? 0) + 1);
      }
      return [...counts.entries()].map(([tenantId, count]) => ({
        tenantId,
        _count: { _all: count },
      }));
    },
    count: async (args: FindArgs = {}) => {
      const where = args.where ?? {};
      return this.albums.filter((album) =>
        where.tenantId ? album.tenantId === where.tenantId : true,
      ).length;
    },
    deleteMany: async (args: FindArgs) => {
      const where = args.where ?? {};
      const before = this.albums.length;
      this.albums = this.albums.filter((album) =>
        where.tenantId ? album.tenantId !== where.tenantId : false,
      );
      return { count: before - this.albums.length };
    },
  };

  tag = {
    deleteMany: async (args: FindArgs) => {
      const where = args.where ?? {};
      const before = this.tags.length;
      this.tags = this.tags.filter((tag) =>
        where.tenantId ? tag.tenantId !== where.tenantId : false,
      );
      return { count: before - this.tags.length };
    },
  };

  $transaction = async <T>(
    fn: (tx: InMemoryPrisma) => Promise<T>,
  ): Promise<T> => fn(this);
}

/** 内存 session：接口与 SessionService 一致。 */
class MemorySessionService {
  sessions = new Map<string, { userId: string; createdAt: string }>();
  private seq = 0;

  async create(userId: string): Promise<string> {
    this.seq += 1;
    const sid = `sid-${this.seq}`;
    this.sessions.set(sid, { userId, createdAt: new Date().toISOString() });
    return sid;
  }

  async get(sid: string) {
    return this.sessions.get(sid) ?? null;
  }

  async destroy(sid: string) {
    this.sessions.delete(sid);
  }

  async destroyUserSessions(userId: string, exceptSid?: string) {
    let count = 0;
    for (const [sid, data] of this.sessions) {
      if (data.userId === userId && sid !== exceptSid) {
        this.sessions.delete(sid);
        count += 1;
      }
    }
    return count;
  }
}

class MemoryStorage {
  deletedKeys: string[] = [];
  puts: Array<{ key: string; data: Buffer }> = [];
  files: Array<{ key: string; lastModified: Date }> = [];
  async put(key: string, data: Buffer) {
    this.puts.push({ key, data });
  }
  async list() {
    return this.files;
  }
  publicUrl(key: string) {
    return `/media/${key}`;
  }
  async deleteMany(keys: string[]) {
    this.deletedKeys.push(...keys);
  }
}

interface TestResponse {
  status: number;
  data: unknown;
  cookie: string | null;
  setCookie: string;
}

async function createApp(
  fake: InMemoryPrisma,
  sessions = new MemorySessionService(),
  storage = new MemoryStorage(),
) {
  const config = {
    get: (key: string) => (key === "NODE_ENV" ? "test" : undefined),
  };

  @Module({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
    controllers: [AuthController, InviteController, UserController],
    providers: [
      AuthService,
      InviteService,
      UserService,
      { provide: PrismaService, useValue: fake },
      { provide: SessionService, useValue: sessions },
      { provide: StorageService, useValue: storage },
      { provide: ConfigService, useValue: config },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_GUARD, useClass: AuthGuard },
    ],
  })
  class TestAppModule {}

  const app = await NestFactory.create(TestAppModule, { logger: false });
  app.setGlobalPrefix("api");
  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}/api`;

  async function call(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      cookie?: string | null;
    } = {},
  ): Promise<TestResponse> {
    const rawBody = options.body;
    const isFormData = rawBody instanceof FormData;
    let body: BodyInit | undefined;
    if (isFormData) {
      body = rawBody;
    } else if (rawBody !== undefined) {
      body = JSON.stringify(rawBody);
    }
    const headers: Record<string, string> = {};
    if (rawBody !== undefined && !isFormData) {
      headers["content-type"] = "application/json";
    }
    if (options.cookie) {
      headers.cookie = options.cookie;
    }
    const res = await fetch(`${base}${path}`, {
      method: options.method ?? "GET",
      headers,
      body,
    });
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [res.headers.get("set-cookie") ?? ""];
    const setCookie = setCookies.join("\n");
    const match = /photo_sid=([^;]*)/.exec(setCookie);
    const cookie = match?.[1] ? `photo_sid=${match[1]}` : null;
    return { status: res.status, data, cookie, setCookie };
  }

  return { app, base, call, fake, sessions, storage };
}

function authUser(data: unknown) {
  return data as {
    id: string;
    username: string;
    nickname: string | null;
    role: string;
    mustChangePassword: boolean;
    tenantId: string;
    tenantName: string;
  };
}

describe("启动 bootstrap（ADR 0008）", () => {
  test("User 表为空：创建主租户 admin 超管（admin/123456、scrypt、强制改密）", async () => {
    const fake = new InMemoryPrisma();
    const { app, call } = await createApp(fake);

    const admin = fake.users.find((user) => user.username === "admin");
    expect(admin).toBeDefined();
    expect(admin?.role).toBe("super_admin");
    expect(admin?.mustChangePassword).toBe(true);
    expect(await verifyPassword("123456", admin?.passwordHash ?? "")).toBe(
      true,
    );
    expect(fake.tenants.find((t) => t.id === admin?.tenantId)?.name).toBe(
      "admin",
    );

    const login = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "123456" },
    });
    expect(login.status).toBe(200);
    expect(authUser(login.data).mustChangePassword).toBe(true);

    await app.close();
  });

  test("User 表非空：不覆盖、不重置已有账号", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "existing-pass",
      role: "super_admin",
      mustChangePassword: false,
      tenantId: tenant.id,
    });
    const { app } = await createApp(fake);

    expect(fake.users).toHaveLength(1);
    expect(
      await verifyPassword("existing-pass", fake.users[0].passwordHash),
    ).toBe(true);
    expect(await verifyPassword("123456", fake.users[0].passwordHash)).toBe(
      false,
    );
    expect(fake.users[0].mustChangePassword).toBe(false);

    await app.close();
  });
});

describe("登录 / 会话 cookie / 登出 / 限速", () => {
  test("未登录访问受保护接口 401；公开接口免登录可访问", async () => {
    const fake = new InMemoryPrisma();
    fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "secret123",
      role: "super_admin",
      tenantId: fake.tenants[0].id,
    });
    const { app, call } = await createApp(fake);

    expect((await call("/admin/auth/me")).status).toBe(401);
    expect((await call("/admin/invites")).status).toBe(401);
    expect((await call("/admin/users")).status).toBe(401);
    expect(
      (await call("/admin/auth/me", { cookie: "photo_sid=forged" })).status,
    ).toBe(401);

    // 公开接口：无 cookie 不返回 401（校验失败为 400）
    const verify = await call("/admin/auth/verify-invite", {
      method: "POST",
      body: { code: "NOPE0000" },
    });
    expect(verify.status).toBe(400);

    await app.close();
  });

  test("登录成功种 httpOnly SameSite=Lax cookie；大小写不敏感；错误提示不泄漏；登出清 session", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "secret123",
      role: "super_admin",
      tenantId: tenant.id,
    });
    await fake.seedUser({
      username: "disabled_user",
      password: "secret123",
      disabled: true,
    });
    const { app, call } = await createApp(fake);

    const wrong = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "wrong-pass" },
    });
    expect(wrong.status).toBe(401);
    expect((wrong.data as { message: string }).message).toBe(
      "用户名或密码错误",
    );

    const unknown = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "nobody", password: "wrong-pass" },
    });
    expect(unknown.status).toBe(401);
    expect((unknown.data as { message: string }).message).toBe(
      "用户名或密码错误",
    );

    const disabled = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "disabled_user", password: "secret123" },
    });
    expect(disabled.status).toBe(403);
    expect((disabled.data as { message: string }).message).toBe("账号已被禁用");

    // 用户名大小写不敏感
    const login = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "  ADMIN ", password: "secret123" },
    });
    expect(login.status).toBe(200);
    expect(login.cookie).not.toBeNull();
    expect(login.setCookie).toContain("HttpOnly");
    expect(login.setCookie).toContain("SameSite=Lax");
    expect(authUser(login.data).username).toBe("admin");

    const me = await call("/admin/auth/me", { cookie: login.cookie });
    expect(me.status).toBe(200);
    expect(authUser(me.data).role).toBe("super_admin");

    const logout = await call("/admin/auth/logout", {
      method: "POST",
      cookie: login.cookie,
    });
    expect(logout.status).toBe(204);
    expect(logout.setCookie).toContain("photo_sid=;");

    // session 已销毁：旧 cookie 不再可用
    const meAfter = await call("/admin/auth/me", { cookie: login.cookie });
    expect(meAfter.status).toBe(401);

    await app.close();
  });

  test("登录限速：同 IP 1 分钟内第 6 次请求返回 429", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "secret123",
      role: "super_admin",
      tenantId: tenant.id,
    });
    const { app, call } = await createApp(fake);

    for (let i = 0; i < 5; i++) {
      const attempt = await call("/admin/auth/login", {
        method: "POST",
        body: { username: "admin", password: "wrong-pass" },
      });
      expect(attempt.status).toBe(401);
    }
    const limited = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "secret123" },
    });
    expect(limited.status).toBe(429);

    // 限速只作用于登录接口：其他受保护接口不受影响
    const invites = await call("/admin/invites");
    expect(invites.status).toBe(401);

    await app.close();
  });
});

describe("首次登录强制改密", () => {
  test("改密前只放行 me/change-password/logout，其余 403；改密成功踢其他 session 保留当前", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "oldpass1",
      role: "super_admin",
      mustChangePassword: true,
      tenantId: tenant.id,
    });
    const { app, call } = await createApp(fake);

    const login1 = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "oldpass1" },
    });
    expect(login1.status).toBe(200);
    expect(authUser(login1.data).mustChangePassword).toBe(true);
    const cookie1 = login1.cookie;
    expect(cookie1).not.toBeNull();

    // 第二个 session（改密后应被踢掉）
    const login2 = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "oldpass1" },
    });
    expect(login2.status).toBe(200);
    const cookie2 = login2.cookie;
    expect(cookie2).not.toBeNull();

    // me 放行；其他接口 403
    expect((await call("/admin/auth/me", { cookie: cookie1 })).status).toBe(
      200,
    );
    const blocked = await call("/admin/invites", { cookie: cookie1 });
    expect(blocked.status).toBe(403);
    expect((blocked.data as { message: string }).message).toBe(
      "请先修改初始密码",
    );
    expect((await call("/admin/users", { cookie: cookie1 })).status).toBe(403);

    // 旧密码错误 400
    const wrongOld = await call("/admin/auth/change-password", {
      method: "POST",
      cookie: cookie1,
      body: { oldPassword: "nope", newPassword: "newpass1" },
    });
    expect(wrongOld.status).toBe(400);
    expect((wrongOld.data as { message: string }).message).toBe(
      "当前密码不正确",
    );

    // 新密码太短 400（schema 校验）
    const tooShort = await call("/admin/auth/change-password", {
      method: "POST",
      cookie: cookie1,
      body: { oldPassword: "oldpass1", newPassword: "123" },
    });
    expect(tooShort.status).toBe(400);

    const changed = await call("/admin/auth/change-password", {
      method: "POST",
      cookie: cookie1,
      body: { oldPassword: "oldpass1", newPassword: "newpass1" },
    });
    expect(changed.status).toBe(200);
    expect(authUser(changed.data).mustChangePassword).toBe(false);

    // 当前 session 保留且恢复访问；其他 session 被踢
    expect((await call("/admin/invites", { cookie: cookie1 })).status).toBe(
      200,
    );
    expect((await call("/admin/auth/me", { cookie: cookie2 })).status).toBe(
      401,
    );

    // 新密码可登录、旧密码不可登录
    const oldLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "oldpass1" },
    });
    expect(oldLogin.status).toBe(401);
    const newLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "newpass1" },
    });
    expect(newLogin.status).toBe(200);
    expect(authUser(newLogin.data).mustChangePassword).toBe(false);

    await app.close();
  });
});

describe("邀请码生命周期与两步注册", () => {
  test("生成 → 校验 → 注册自动登录 → 一码多人 → 撤销/过期/无效错误", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "adminpass",
      role: "super_admin",
      tenantId: tenant.id,
    });
    const { app, call } = await createApp(fake);

    const adminLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "adminpass" },
    });
    const adminCookie = adminLogin.cookie;
    expect(adminCookie).not.toBeNull();

    // 生成：8 位大写字母数字，7 天过期，状态 UNUSED
    const created = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    expect(created.status).toBe(201);
    const invite = created.data as {
      id: string;
      code: string;
      status: string;
      createdByUsername: string;
      createdByNickname: string | null;
      expiresAt: string;
    };
    expect(invite.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(invite.status).toBe("UNUSED");
    expect(invite.createdByUsername).toBe("admin");
    expect(invite.createdByNickname).toBeNull();
    const ttlMs = new Date(invite.expiresAt).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(7 * 24 * 3600 * 1000);

    // 列表显示状态 / 已对应租户 / 过期时间
    const list = await call("/admin/invites", { cookie: adminCookie });
    expect(list.status).toBe(200);
    const listed = (
      list.data as {
        code: string;
        status: string;
        tenants: { name: string; nickname: string | null; usedAt: string }[];
      }[]
    ).find((item) => item.code === invite.code);
    expect(listed).toBeDefined();
    expect(listed?.status).toBe("UNUSED");
    expect(listed?.tenants).toEqual([]);

    // 第一步：校验邀请码（大小写宽容）
    const verify = await call("/admin/auth/verify-invite", {
      method: "POST",
      body: { code: invite.code.toLowerCase() },
    });
    expect(verify.status).toBe(200);
    expect(verify.data).toEqual({
      valid: true,
      expiresAt: invite.expiresAt,
    });

    // 第二步：注册 → 创建独立租户 + 账号 + 兑换记录 + 自动登录 cookie
    const registered = await call("/admin/auth/register", {
      method: "POST",
      body: { code: invite.code, username: "Bob_01", password: "bobpass1" },
    });
    expect(registered.status).toBe(201);
    const bob = authUser(registered.data);
    expect(bob.username).toBe("bob_01");
    expect(bob.nickname).toBeNull();
    expect(bob.role).toBe("user");
    expect(bob.tenantName).toBe("bob_01");
    expect(bob.mustChangePassword).toBe(false);
    expect(registered.cookie).not.toBeNull();
    expect(fake.tenants.find((item) => item.id === bob.tenantId)?.name).toBe(
      "bob_01",
    );
    expect(
      fake.tenants.find((item) => item.id === bob.tenantId)?.nickname,
    ).toBeNull();

    // 注册后自动登录：cookie 可用
    const bobMe = await call("/admin/auth/me", {
      cookie: registered.cookie,
    });
    expect(bobMe.status).toBe(200);
    expect(authUser(bobMe.data).username).toBe("bob_01");

    // 一码多人：已有人使用时状态变为 USED + 已对应租户，但仍可继续使用
    const listAfterUse = await call("/admin/invites", { cookie: adminCookie });
    const usedInvite = (
      listAfterUse.data as {
        code: string;
        status: string;
        tenants: { name: string; nickname: string | null; usedAt: string }[];
      }[]
    ).find((item) => item.code === invite.code);
    expect(usedInvite?.status).toBe("USED");
    expect(usedInvite?.tenants).toHaveLength(1);
    expect(usedInvite?.tenants[0].name).toBe("bob_01");
    expect(usedInvite?.tenants[0].nickname).toBeNull();

    const verifyUsed = await call("/admin/auth/verify-invite", {
      method: "POST",
      body: { code: invite.code },
    });
    expect(verifyUsed.status).toBe(200);

    // 同一邀请码第二个新用户继续注册成功（独立租户）+ 新增第二条兑换记录
    const carolReg = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: invite.code,
        username: "carol",
        nickname: "小明",
        password: "carolpass1",
      },
    });
    expect(carolReg.status).toBe(201);
    expect(authUser(carolReg.data).tenantName).toBe("carol");
    const listAfterSecond = await call("/admin/invites", {
      cookie: adminCookie,
    });
    const multiInvite = (
      listAfterSecond.data as {
        code: string;
        status: string;
        tenants: { name: string; nickname: string | null; usedAt: string }[];
      }[]
    ).find((item) => item.code === invite.code);
    expect(multiInvite?.status).toBe("USED");
    expect(multiInvite?.tenants.map((tenant) => tenant.name)).toEqual([
      "bob_01",
      "carol",
    ]);
    expect(multiInvite?.tenants.map((tenant) => tenant.nickname)).toEqual([
      null,
      "小明",
    ]);
    const usedTimes =
      multiInvite?.tenants.map((tenant) => Date.parse(tenant.usedAt)) ?? [];
    expect(usedTimes[0]).toBeLessThanOrEqual(usedTimes[1]);

    // 已使用的邀请码可撤销；撤销后新注册被拒、已有租户不受影响
    const revokeUsed = await call(`/admin/invites/${invite.id}/revoke`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(revokeUsed.status).toBe(200);
    expect((revokeUsed.data as { status: string }).status).toBe("REVOKED");
    const verifyAfterRevoke = await call("/admin/auth/verify-invite", {
      method: "POST",
      body: { code: invite.code },
    });
    expect(verifyAfterRevoke.status).toBe(400);
    expect((verifyAfterRevoke.data as { message: string }).message).toBe(
      "邀请码已撤销",
    );
    const registerAfterRevoke = await call("/admin/auth/register", {
      method: "POST",
      body: { code: invite.code, username: "dave", password: "carolpass1" },
    });
    expect(registerAfterRevoke.status).toBe(400);
    expect((registerAfterRevoke.data as { message: string }).message).toBe(
      "邀请码已撤销",
    );
    expect(
      (await call("/admin/auth/me", { cookie: carolReg.cookie })).status,
    ).toBe(200);
    expect(
      (await call("/admin/auth/me", { cookie: registered.cookie })).status,
    ).toBe(200);

    // 无效邀请码
    const verifyInvalid = await call("/admin/auth/verify-invite", {
      method: "POST",
      body: { code: "ZZZZ9999" },
    });
    expect(verifyInvalid.status).toBe(400);
    expect((verifyInvalid.data as { message: string }).message).toBe(
      "邀请码无效",
    );

    // 撤销未使用邀请码
    const created2 = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    const invite2 = created2.data as { id: string; code: string };
    const revoked = await call(`/admin/invites/${invite2.id}/revoke`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(revoked.status).toBe(200);
    expect((revoked.data as { status: string }).status).toBe("REVOKED");
    const verifyRevoked = await call("/admin/auth/verify-invite", {
      method: "POST",
      body: { code: invite2.code },
    });
    expect(verifyRevoked.status).toBe(400);
    expect((verifyRevoked.data as { message: string }).message).toBe(
      "邀请码已撤销",
    );
    const registerRevoked = await call("/admin/auth/register", {
      method: "POST",
      body: { code: invite2.code, username: "carol", password: "carolpass1" },
    });
    expect(registerRevoked.status).toBe(400);
    expect((registerRevoked.data as { message: string }).message).toBe(
      "邀请码已撤销",
    );

    // 过期邀请码
    const created3 = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    const invite3 = created3.data as { id: string; code: string };
    const stored3 = fake.invites.find((item) => item.id === invite3.id);
    if (stored3) {
      stored3.expiresAt = new Date(Date.now() - 1000);
    }
    const verifyExpired = await call("/admin/auth/verify-invite", {
      method: "POST",
      body: { code: invite3.code },
    });
    expect(verifyExpired.status).toBe(400);
    expect((verifyExpired.data as { message: string }).message).toBe(
      "邀请码已过期",
    );
    const registerExpired = await call("/admin/auth/register", {
      method: "POST",
      body: { code: invite3.code, username: "carol", password: "carolpass1" },
    });
    expect(registerExpired.status).toBe(400);
    expect((registerExpired.data as { message: string }).message).toBe(
      "邀请码已过期",
    );

    await app.close();
  });

  test("每人同时最多 10 张可用（未撤销且未过期）；普通用户只看/只撤自己的，超管看全部", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "adminpass",
      role: "super_admin",
      tenantId: tenant.id,
    });
    const bobTenant = fake.seedTenant("bob_01");
    await fake.seedUser({
      username: "bob_01",
      password: "bobpass1",
      role: "user",
      tenantId: bobTenant.id,
    });
    const { app, call } = await createApp(fake);

    const adminLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "adminpass" },
    });
    const adminCookie = adminLogin.cookie;
    const bobLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "bob_01", password: "bobpass1" },
    });
    const bobCookie = bobLogin.cookie;

    // bob 连建 10 张成功，第 11 张 400
    const bobInviteIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await call("/admin/invites", {
        method: "POST",
        cookie: bobCookie,
      });
      expect(res.status).toBe(201);
      bobInviteIds.push((res.data as { id: string }).id);
    }
    const overflow = await call("/admin/invites", {
      method: "POST",
      cookie: bobCookie,
    });
    expect(overflow.status).toBe(400);
    expect((overflow.data as { message: string }).message).toContain("10");

    // 已有人使用过的邀请码仍计入「可用」：用它注册新用户后仍不能超过 10 张
    const bobInvites = await call("/admin/invites", { cookie: bobCookie });
    const firstCode = (bobInvites.data as { id: string; code: string }[]).find(
      (item) => item.id === bobInviteIds[0],
    )?.code;
    const registeredViaBob = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: firstCode,
        username: "invitee_1",
        password: "validpass1",
      },
    });
    expect(registeredViaBob.status).toBe(201);
    const stillFull = await call("/admin/invites", {
      method: "POST",
      cookie: bobCookie,
    });
    expect(stillFull.status).toBe(400);

    // 撤销一张后释放配额（已撤销的码不再计入），可再生成一张
    const revokeToFree = await call(
      `/admin/invites/${bobInviteIds[1]}/revoke`,
      {
        method: "POST",
        cookie: bobCookie,
      },
    );
    expect(revokeToFree.status).toBe(200);
    const afterRevoke = await call("/admin/invites", {
      method: "POST",
      cookie: bobCookie,
    });
    expect(afterRevoke.status).toBe(201);
    bobInviteIds.push((afterRevoke.data as { id: string }).id);

    // admin 单独生成一张
    const adminInvite = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    const adminInviteId = (adminInvite.data as { id: string }).id;

    // bob 列表：只有自己的（11 张，含 1 张已撤销）；admin 列表：全部（12 张）
    const bobList = await call("/admin/invites", { cookie: bobCookie });
    expect((bobList.data as unknown[]).length).toBe(11);
    expect(
      (bobList.data as { createdByUsername: string }[]).every(
        (item) => item.createdByUsername === "bob_01",
      ),
    ).toBe(true);

    const adminList = await call("/admin/invites", { cookie: adminCookie });
    expect((adminList.data as unknown[]).length).toBe(12);

    // bob 不能撤销 admin 的邀请码（按不存在处理 404）
    const crossRevoke = await call(`/admin/invites/${adminInviteId}/revoke`, {
      method: "POST",
      cookie: bobCookie,
    });
    expect(crossRevoke.status).toBe(404);

    // admin 可撤销 bob 的邀请码（含已被注册使用的）
    const superRevoke = await call(`/admin/invites/${bobInviteIds[0]}/revoke`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(superRevoke.status).toBe(200);
    expect((superRevoke.data as { status: string }).status).toBe("REVOKED");

    await app.close();
  });

  test("注册用户名校验：已占用（含已删除租户占位）409；格式不合法 400", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "adminpass",
      role: "super_admin",
      tenantId: tenant.id,
    });
    fake.seedTenant("gone_user", { deletedAt: new Date() });
    await fake.seedUser({
      username: "taken",
      password: "takenpass",
      role: "user",
    });
    const { app, call } = await createApp(fake);

    const adminLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "adminpass" },
    });
    const adminCookie = adminLogin.cookie;
    const inviteRes = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    const code = (inviteRes.data as { code: string }).code;

    for (const username of ["admin", "taken", "gone_user"]) {
      const res = await call("/admin/auth/register", {
        method: "POST",
        body: { code, username, password: "validpass1" },
      });
      expect(res.status).toBe(409);
      expect((res.data as { message: string }).message).toBe("用户名已被占用");
    }

    const badName = await call("/admin/auth/register", {
      method: "POST",
      body: { code, username: "ab", password: "validpass1" },
    });
    expect(badName.status).toBe(400);

    const badPassword = await call("/admin/auth/register", {
      method: "POST",
      body: { code, username: "newuser", password: "123" },
    });
    expect(badPassword.status).toBe(400);

    // 昵称非法同样 400（保留名 admin / 零宽字符 / 超长），不新增兑换记录
    for (const nickname of ["admin", "ADMIN", "小\u200B明", "😀".repeat(21)]) {
      const badNickname = await call("/admin/auth/register", {
        method: "POST",
        body: {
          code,
          username: "newuser",
          nickname,
          password: "validpass1",
        },
      });
      expect(badNickname.status).toBe(400);
    }

    // 失败的注册不新增兑换记录：仍可用同一邀请码成功注册
    const ok = await call("/admin/auth/register", {
      method: "POST",
      body: { code, username: "newuser", password: "validpass1" },
    });
    expect(ok.status).toBe(201);

    await app.close();
  });
  test("状态优先级：REVOKED > EXPIRED > USED > UNUSED；过期后已使用码不可再注册", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "adminpass",
      role: "super_admin",
      tenantId: tenant.id,
    });
    const { app, call } = await createApp(fake);
    const adminLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "adminpass" },
    });
    const adminCookie = adminLogin.cookie;

    const created = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    const invite = created.data as { id: string; code: string };
    const reg = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: invite.code,
        username: "alice",
        password: "validpass1",
      },
    });
    expect(reg.status).toBe(201);
    const findListed = async () => {
      const list = await call("/admin/invites", { cookie: adminCookie });
      return (
        list.data as {
          code: string;
          status: string;
          tenants: { name: string }[];
        }[]
      ).find((item) => item.code === invite.code);
    };
    expect((await findListed())?.status).toBe("USED");

    // 过期：EXPIRED 优先于 USED，即使已有兑换记录
    const stored = fake.invites.find((item) => item.id === invite.id);
    if (stored) {
      stored.expiresAt = new Date(Date.now() - 1000);
    }
    expect((await findListed())?.status).toBe("EXPIRED");
    const verifyExpired = await call("/admin/auth/verify-invite", {
      method: "POST",
      body: { code: invite.code },
    });
    expect(verifyExpired.status).toBe(400);
    expect((verifyExpired.data as { message: string }).message).toBe(
      "邀请码已过期",
    );
    const registerExpired = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: invite.code,
        username: "bob_02",
        password: "validpass1",
      },
    });
    expect(registerExpired.status).toBe(400);
    expect((registerExpired.data as { message: string }).message).toBe(
      "邀请码已过期",
    );

    // 已过期的码仍可撤销；REVOKED 优先于 EXPIRED / USED；重复撤销幂等
    const revoked = await call(`/admin/invites/${invite.id}/revoke`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(revoked.status).toBe(200);
    expect((revoked.data as { status: string }).status).toBe("REVOKED");
    expect((await findListed())?.status).toBe("REVOKED");
    const revokedAgain = await call(`/admin/invites/${invite.id}/revoke`, {
      method: "POST",
      cookie: adminCookie,
    });
    expect(revokedAgain.status).toBe(200);
    expect((revokedAgain.data as { status: string }).status).toBe("REVOKED");

    await app.close();
  });

  test("删除租户/用户：其兑换记录保留租户名展示（userId 置空）；其创建的邀请码及兑换记录级联删除", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "adminpass",
      role: "super_admin",
      tenantId: tenant.id,
    });
    const { app, call } = await createApp(fake);
    const adminLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "adminpass" },
    });
    const adminCookie = adminLogin.cookie;

    const adminInviteRes = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    const adminInvite = adminInviteRes.data as { id: string; code: string };
    const bobReg = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: adminInvite.code,
        username: "bob_02",
        nickname: "小明",
        password: "validpass1",
      },
    });
    expect(bobReg.status).toBe(201);
    const bob = authUser(bobReg.data);

    // bob_02 自己创建的邀请码 + 其兑换记录（carol 注册）
    const bobInviteRes = await call("/admin/invites", {
      method: "POST",
      cookie: bobReg.cookie,
    });
    expect(bobInviteRes.status).toBe(201);
    const bobInvite = bobInviteRes.data as { id: string; code: string };
    const carolReg = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: bobInvite.code,
        username: "carol",
        password: "validpass1",
      },
    });
    expect(carolReg.status).toBe(201);

    // 超管删除 bob_02（硬删用户/租户数据，租户行保留占位）
    const removed = await call(`/admin/users/${bob.id}`, {
      method: "DELETE",
      cookie: adminCookie,
      body: { confirmUsername: "bob_02" },
    });
    expect(removed.status).toBe(204);

    // admin 的邀请码仍可正常列出：已对应租户保留 bob_02（含昵称），userId 置空不报错
    const list = await call("/admin/invites", { cookie: adminCookie });
    expect(list.status).toBe(200);
    const rows = list.data as {
      code: string;
      status: string;
      tenants: { name: string; nickname: string | null }[];
    }[];
    const kept = rows.find((item) => item.code === adminInvite.code);
    expect(kept?.status).toBe("USED");
    expect(kept?.tenants).toHaveLength(1);
    expect(kept?.tenants[0].name).toBe("bob_02");
    expect(kept?.tenants[0].nickname).toBe("小明");
    const storedRedemption = fake.redemptions.find(
      (item) => item.inviteId === adminInvite.id,
    );
    expect(storedRedemption?.userId).toBeNull();

    // bob_02 创建的邀请码随其级联删除（含 carol 的兑换记录）；carol 账号不受影响
    expect(rows.find((item) => item.code === bobInvite.code)).toBeUndefined();
    expect(
      fake.redemptions.some((item) => item.inviteId === bobInvite.id),
    ).toBe(false);
    expect(
      (await call("/admin/auth/me", { cookie: carolReg.cookie })).status,
    ).toBe(200);

    await app.close();
  });
});

describe("租户昵称（ADR 0008 修订）", () => {
  type CallFn = Awaited<ReturnType<typeof createApp>>["call"];

  async function setup() {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "adminpass",
      role: "super_admin",
      tenantId: tenant.id,
    });
    const env = await createApp(fake);
    const adminLogin = await env.call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "adminpass" },
    });
    return { ...env, adminCookie: adminLogin.cookie };
  }

  async function newInvite(
    call: CallFn,
    adminCookie: string | null,
  ): Promise<string> {
    const res = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    expect(res.status).toBe(201);
    return (res.data as { code: string }).code;
  }

  test("注册可选昵称：中文/去空白/可重复；注册、登录、me、邀请码、用户列表返回昵称；留空为 null", async () => {
    const { app, call, fake, adminCookie } = await setup();
    expect(adminCookie).not.toBeNull();

    // 带昵称注册：NFC + trim；用户名/租户名仍为 ASCII 用户名
    const code1 = await newInvite(call, adminCookie);
    const reg = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: code1,
        username: "Bob_01",
        nickname: "  小明 ",
        password: "validpass1",
      },
    });
    expect(reg.status).toBe(201);
    const bob = authUser(reg.data);
    expect(bob.username).toBe("bob_01");
    expect(bob.nickname).toBe("小明");
    expect(bob.tenantName).toBe("bob_01");
    const bobTenant = fake.tenants.find((item) => item.id === bob.tenantId);
    expect(bobTenant?.name).toBe("bob_01");
    expect(bobTenant?.nickname).toBe("小明");

    // me / 登录响应带昵称
    const me = await call("/admin/auth/me", { cookie: reg.cookie });
    expect(authUser(me.data).nickname).toBe("小明");
    const login = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "bob_01", password: "validpass1" },
    });
    expect(login.status).toBe(200);
    expect(authUser(login.data).nickname).toBe("小明");

    // 邀请码列表：已对应租户带租户名 + 昵称；创建人（admin）昵称为 null
    const invites = await call("/admin/invites", { cookie: adminCookie });
    const used = (
      invites.data as {
        code: string;
        createdByUsername: string;
        createdByNickname: string | null;
        tenants: { name: string; nickname: string | null; usedAt: string }[];
      }[]
    ).find((item) => item.code === code1);
    expect(used?.createdByUsername).toBe("admin");
    expect(used?.createdByNickname).toBeNull();
    expect(used?.tenants).toHaveLength(1);
    expect(used?.tenants[0].name).toBe("bob_01");
    expect(used?.tenants[0].nickname).toBe("小明");

    // 超管用户列表带昵称
    const users = await call("/admin/users", { cookie: adminCookie });
    const bobRow = (
      users.data as { username: string; nickname: string | null }[]
    ).find((item) => item.username === "bob_01");
    expect(bobRow?.nickname).toBe("小明");

    // 昵称可重复：另一个租户用同一昵称注册成功
    const code2 = await newInvite(call, adminCookie);
    const reg2 = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: code2,
        username: "carol",
        nickname: "小明",
        password: "validpass1",
      },
    });
    expect(reg2.status).toBe(201);
    expect(authUser(reg2.data).nickname).toBe("小明");

    // 不传 / 全空白 = 不设置（null）
    const code3 = await newInvite(call, adminCookie);
    const reg3 = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: code3,
        username: "dave",
        password: "validpass1",
      },
    });
    expect(reg3.status).toBe(201);
    expect(authUser(reg3.data).nickname).toBeNull();
    const code4 = await newInvite(call, adminCookie);
    const reg4 = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code: code4,
        username: "erin",
        nickname: "   ",
        password: "validpass1",
      },
    });
    expect(reg4.status).toBe(201);
    expect(authUser(reg4.data).nickname).toBeNull();

    await app.close();
  });

  test("昵称校验：保留名 admin（忽略大小写/全半角）、控制/零宽/双向字符、超长拒绝；20 码点/emoji/NFC 允许", async () => {
    const { app, call, adminCookie } = await setup();
    const code = await newInvite(call, adminCookie);
    for (const nickname of [
      "admin",
      "ADMIN",
      " Admin ",
      "ａｄｍｉｎ",
      "小\u200B明",
      "\u202Eab",
      "a\u2066b",
      "a\nb",
      "a\tb",
      "\uD800",
      "\uE000",
      "😀".repeat(21),
    ]) {
      const res = await call("/admin/auth/register", {
        method: "POST",
        body: {
          code,
          username: "nick_user",
          nickname,
          password: "validpass1",
        },
      });
      expect(res.status).toBe(400);
    }

    // 校验失败不新增兑换记录：同一邀请码仍可成功注册
    const ok = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code,
        username: "nick_user",
        nickname: "小明 Two 😀",
        password: "validpass1",
      },
    });
    expect(ok.status).toBe(201);
    expect(authUser(ok.data).nickname).toBe("小明 Two 😀");

    // 20 个码点（含 emoji）允许；NFC 归一
    const twenty = "一二三四五六七八九十一二三四五六七八九十";
    expect([...twenty].length).toBe(20);
    const p1 = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: ok.cookie,
      body: { nickname: twenty },
    });
    expect(p1.status).toBe(200);
    expect(authUser(p1.data).nickname).toBe(twenty);

    const p2 = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: ok.cookie,
      body: { nickname: "😀".repeat(20) },
    });
    expect(p2.status).toBe(200);
    expect(authUser(p2.data).nickname).toBe("😀".repeat(20));

    const p3 = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: ok.cookie,
      body: { nickname: "cafe\u0301" },
    });
    expect(p3.status).toBe(200);
    expect(authUser(p3.data).nickname).toBe("café");

    // 21 个码点拒绝
    const tooLong = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: ok.cookie,
      body: { nickname: "😀".repeat(21) },
    });
    expect(tooLong.status).toBe(400);

    await app.close();
  });

  test("PATCH /admin/auth/profile：只改本人昵称、空串清除、未登录 401", async () => {
    const { app, call, fake, adminCookie } = await setup();
    const code = await newInvite(call, adminCookie);
    const reg = await call("/admin/auth/register", {
      method: "POST",
      body: {
        code,
        username: "bob_01",
        nickname: "小明",
        password: "validpass1",
      },
    });
    expect(reg.status).toBe(201);
    const bob = authUser(reg.data);

    // 未登录 401
    const unauth = await call("/admin/auth/profile", {
      method: "PATCH",
      body: { nickname: "匿名" },
    });
    expect(unauth.status).toBe(401);

    // 修改昵称：响应 + me + DB 同步；用户名/租户名不变；admin 租户不受影响
    const updated = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: reg.cookie,
      body: { nickname: "  小明的相册  " },
    });
    expect(updated.status).toBe(200);
    expect(authUser(updated.data).nickname).toBe("小明的相册");
    expect(authUser(updated.data).username).toBe("bob_01");
    expect(authUser(updated.data).tenantName).toBe("bob_01");
    const me = await call("/admin/auth/me", { cookie: reg.cookie });
    expect(authUser(me.data).nickname).toBe("小明的相册");
    expect(
      fake.tenants.find((item) => item.id === bob.tenantId)?.nickname,
    ).toBe("小明的相册");
    const adminTenant = fake.tenants.find((item) => item.name === "admin");
    expect(adminTenant?.nickname).toBeNull();

    // 缺字段 400
    const missing = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: reg.cookie,
      body: {},
    });
    expect(missing.status).toBe(400);

    // 空串 / 全空白 = 清除（null），展示回落用户名
    const cleared = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: reg.cookie,
      body: { nickname: "   " },
    });
    expect(cleared.status).toBe(200);
    expect(authUser(cleared.data).nickname).toBeNull();
    expect(
      fake.tenants.find((item) => item.id === bob.tenantId)?.nickname,
    ).toBeNull();

    await app.close();
  });

  test("首次改密前不可改昵称（403）；改密后可改", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "adminpass",
      role: "super_admin",
      tenantId: tenant.id,
    });
    const eveTenant = fake.seedTenant("eve");
    await fake.seedUser({
      username: "eve",
      password: "validpass1",
      role: "user",
      mustChangePassword: true,
      tenantId: eveTenant.id,
    });
    const { app, call } = await createApp(fake);
    const login = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "eve", password: "validpass1" },
    });
    expect(login.status).toBe(200);

    const blocked = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: login.cookie,
      body: { nickname: "夏娃" },
    });
    expect(blocked.status).toBe(403);
    expect((blocked.data as { message: string }).message).toBe(
      "请先修改初始密码",
    );

    const changed = await call("/admin/auth/change-password", {
      method: "POST",
      cookie: login.cookie,
      body: {
        oldPassword: "validpass1",
        newPassword: "newpass1",
      },
    });
    expect(changed.status).toBe(200);

    const allowed = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: login.cookie,
      body: { nickname: "夏娃" },
    });
    expect(allowed.status).toBe(200);
    expect(authUser(allowed.data).nickname).toBe("夏娃");

    await app.close();
  });
});

describe("用户/租户管理与超管专属权限", () => {
  async function setup() {
    const fake = new InMemoryPrisma();
    const mainTenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "adminpass",
      role: "super_admin",
      tenantId: mainTenant.id,
    });
    const bobTenant = fake.seedTenant("bob");
    const bob = await fake.seedUser({
      username: "bob",
      password: "bobpass1",
      role: "user",
      tenantId: bobTenant.id,
    });
    fake.photos.push({
      tenantId: bobTenant.id,
      originalKey: "photos/pub-bob/original.jpg",
      publicId: "pub-bob",
      renditions: [{ key: "photos/pub-bob/display.webp" }],
    });
    fake.albums.push({ id: "album-bob", tenantId: bobTenant.id });
    const env = await createApp(fake);
    const adminLogin = await env.call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "adminpass" },
    });
    const bobLogin = await env.call("/admin/auth/login", {
      method: "POST",
      body: { username: "bob", password: "bobpass1" },
    });
    return {
      ...env,
      bob,
      adminCookie: adminLogin.cookie,
      bobCookie: bobLogin.cookie,
    };
  }

  test("超管专属路由：普通用户访问 /admin/users 一律 403", async () => {
    const { app, call, bobCookie, bob } = await setup();

    const list = await call("/admin/users", { cookie: bobCookie });
    expect(list.status).toBe(403);
    expect((list.data as { message: string }).message).toBe(
      "仅超级管理员可操作",
    );
    expect(
      (
        await call(`/admin/users/${bob.id}`, {
          method: "PATCH",
          cookie: bobCookie,
          body: { disabled: true },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(`/admin/users/${bob.id}/reset-password`, {
          method: "POST",
          cookie: bobCookie,
          body: { password: "newpass1" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(`/admin/users/${bob.id}`, {
          method: "DELETE",
          cookie: bobCookie,
          body: { confirmUsername: "bob" },
        })
      ).status,
    ).toBe(403);

    await app.close();
  });

  test("用户列表：超管可看全部（含照片/专辑计数）", async () => {
    const { app, call, adminCookie } = await setup();

    const list = await call("/admin/users", { cookie: adminCookie });
    expect(list.status).toBe(200);
    const users = list.data as {
      username: string;
      role: string;
      photoCount: number;
      albumCount: number;
      disabled: boolean;
    }[];
    expect(users.map((item) => item.username)).toEqual(["admin", "bob"]);
    const bobRow = users.find((item) => item.username === "bob");
    expect(bobRow?.photoCount).toBe(1);
    expect(bobRow?.albumCount).toBe(1);

    await app.close();
  });

  test("禁用/启用：禁用立即踢 session 且不可登录；启用后恢复登录", async () => {
    const { app, call, adminCookie, bobCookie, bob } = await setup();

    const disabled = await call(`/admin/users/${bob.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { disabled: true },
    });
    expect(disabled.status).toBe(200);
    expect((disabled.data as { disabled: boolean }).disabled).toBe(true);

    // 原 session 被踢：旧 cookie 不再有效
    const me = await call("/admin/auth/me", { cookie: bobCookie });
    expect(me.status).toBe(401);
    // 禁用后不能登录
    const login = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "bob", password: "bobpass1" },
    });
    expect(login.status).toBe(403);

    // 启用后可重新登录
    const enabled = await call(`/admin/users/${bob.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { disabled: false },
    });
    expect(enabled.status).toBe(200);
    const relogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "bob", password: "bobpass1" },
    });
    expect(relogin.status).toBe(200);

    // 不能禁用自己
    const users = await call("/admin/users", { cookie: adminCookie });
    const adminRow = (users.data as { id: string; username: string }[]).find(
      (item) => item.username === "admin",
    );
    const selfDisable = await call(`/admin/users/${adminRow?.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { disabled: true },
    });
    expect(selfDisable.status).toBe(400);

    await app.close();
  });

  test("重置密码：超管设新密码、踢全部 session、下次登录强制改密", async () => {
    const { app, call, adminCookie, bobCookie, bob } = await setup();

    const reset = await call(`/admin/users/${bob.id}/reset-password`, {
      method: "POST",
      cookie: adminCookie,
      body: { password: "resetpass1" },
    });
    expect(reset.status).toBe(200);
    expect(
      (reset.data as { mustChangePassword: boolean }).mustChangePassword,
    ).toBe(true);

    // 原 session 被踢
    expect((await call("/admin/auth/me", { cookie: bobCookie })).status).toBe(
      401,
    );

    // 旧密码不可登录，新密码登录成功且强制改密
    const oldLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "bob", password: "bobpass1" },
    });
    expect(oldLogin.status).toBe(401);
    const newLogin = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "bob", password: "resetpass1" },
    });
    expect(newLogin.status).toBe(200);
    expect(authUser(newLogin.data).mustChangePassword).toBe(true);
    const blocked = await call("/admin/invites", { cookie: newLogin.cookie });
    expect(blocked.status).toBe(403);
    expect((blocked.data as { message: string }).message).toBe(
      "请先修改初始密码",
    );

    await app.close();
  });

  test("删除用户/租户：确认用户名不匹配 400；成功硬删 DB + 本地变体，租户占位用户名不可复用", async () => {
    const { app, call, adminCookie, bob, storage, fake } = await setup();

    const mismatch = await call(`/admin/users/${bob.id}`, {
      method: "DELETE",
      cookie: adminCookie,
      body: { confirmUsername: "wrong" },
    });
    expect(mismatch.status).toBe(400);
    expect((mismatch.data as { message: string }).message).toBe(
      "确认用户名不匹配",
    );

    const removed = await call(`/admin/users/${bob.id}`, {
      method: "DELETE",
      cookie: adminCookie,
      body: { confirmUsername: "BOB" },
    });
    expect(removed.status).toBe(204);
    expect(fake.users.find((user) => user.id === bob.id)).toBeUndefined();
    expect(
      fake.tenants.find((tenant) => tenant.id === bob.tenantId)?.deletedAt,
    ).not.toBeNull();
    // 本地变体 + 原件 + 深度图清理
    expect(storage.deletedKeys).toContain("photos/pub-bob/original.jpg");
    expect(storage.deletedKeys).toContain("photos/pub-bob/display.webp");
    expect(storage.deletedKeys).toContain("photos/pub-bob/depth.png");

    // 用户名永久占位：拿新邀请码用 bob 注册 → 409
    const inviteRes = await call("/admin/invites", {
      method: "POST",
      cookie: adminCookie,
    });
    const code = (inviteRes.data as { code: string }).code;
    const reused = await call("/admin/auth/register", {
      method: "POST",
      body: { code, username: "bob", password: "bobpass2" },
    });
    expect(reused.status).toBe(409);
    expect((reused.data as { message: string }).message).toBe("用户名已被占用");

    // 不能删除自己
    const users = await call("/admin/users", { cookie: adminCookie });
    const adminRow = (users.data as { id: string; username: string }[]).find(
      (item) => item.username === "admin",
    );
    const selfDelete = await call(`/admin/users/${adminRow?.id}`, {
      method: "DELETE",
      cookie: adminCookie,
      body: { confirmUsername: "admin" },
    });
    expect(selfDelete.status).toBe(400);

    await app.close();
  });
});

describe("个人资料社交平台（JIANGLIUER-562）", () => {
  type CallFn = Awaited<ReturnType<typeof createApp>>["call"];

  async function setup() {
    const fake = new InMemoryPrisma();
    const adminTenant = fake.seedTenant("admin");
    await fake.seedUser({
      username: "admin",
      password: "admin-pass",
      role: "super_admin",
      tenantId: adminTenant.id,
    });
    const aliceTenant = fake.seedTenant("alice");
    const alice = await fake.seedUser({
      username: "alice",
      password: "alice-pass",
      role: "user",
      tenantId: aliceTenant.id,
    });
    const bobTenant = fake.seedTenant("bob");
    await fake.seedUser({
      username: "bob",
      password: "bob-pass",
      role: "user",
      tenantId: bobTenant.id,
    });
    const env = await createApp(fake);
    const adminLogin = await env.call("/admin/auth/login", {
      method: "POST",
      body: { username: "admin", password: "admin-pass" },
    });
    const aliceLogin = await env.call("/admin/auth/login", {
      method: "POST",
      body: { username: "alice", password: "alice-pass" },
    });
    const bobLogin = await env.call("/admin/auth/login", {
      method: "POST",
      body: { username: "bob", password: "bob-pass" },
    });
    return {
      ...env,
      alice,
      aliceTenant,
      bobTenant,
      adminTenant,
      adminCookie: adminLogin.cookie,
      aliceCookie: aliceLogin.cookie,
      bobCookie: bobLogin.cookie,
    };
  }

  async function uploadQr(
    call: CallFn,
    cookie: string | null,
    mimetype = "image/png",
  ): Promise<string> {
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array([1, 2, 3])], { type: mimetype }),
      "qr.png",
    );
    const res = await call("/admin/auth/profile/social-qr", {
      method: "PUT",
      cookie,
      body: form,
    });
    expect(res.status).toBe(200);
    return (res.data as { qrKey: string }).qrKey;
  }

  test("普通租户与主租户均可读写本人社交平台；规范化；刷新后仍在；互不影响", async () => {
    const {
      app,
      call,
      aliceCookie,
      adminCookie,
      bobCookie,
      aliceTenant,
      adminTenant,
      fake,
    } = await setup();

    // 未登录 401
    expect((await call("/admin/auth/profile")).status).toBe(401);

    // 初始为空
    const initial = await call("/admin/auth/profile", {
      cookie: aliceCookie,
    });
    expect(initial.status).toBe(200);
    expect((initial.data as { socialLinks: unknown }).socialLinks).toEqual([]);

    // 普通租户保存（trim 用户名 + 规范化）
    const saved = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: {
        socialLinks: [
          { platform: "github", username: "  octocat ", qrKey: null },
          { platform: "wechat", username: "wx_alice", qrKey: null },
        ],
      },
    });
    expect(saved.status).toBe(200);
    const savedProfile = saved.data as {
      nickname: string | null;
      socialLinks: Array<Record<string, unknown>>;
    };
    expect(savedProfile.nickname).toBeNull();
    expect(savedProfile.socialLinks).toEqual([
      { platform: "github", username: "octocat", qrKey: null },
      { platform: "wechat", username: "wx_alice", qrKey: null },
    ]);
    expect(
      fake.tenants.find((t) => t.id === aliceTenant.id)?.socialLinks,
    ).toEqual(savedProfile.socialLinks);

    // 刷新（GET profile）仍在
    const fetched = await call("/admin/auth/profile", {
      cookie: aliceCookie,
    });
    expect((fetched.data as { socialLinks: unknown }).socialLinks).toEqual(
      savedProfile.socialLinks,
    );

    // 只改昵称不清空社交平台
    const renamed = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: { nickname: "爱丽丝" },
    });
    expect(renamed.status).toBe(200);
    expect((renamed.data as { nickname: string }).nickname).toBe("爱丽丝");
    expect((renamed.data as { socialLinks: unknown }).socialLinks).toEqual(
      savedProfile.socialLinks,
    );

    // 主租户改的是自己的租户
    const adminProfile = await call("/admin/auth/profile", {
      cookie: adminCookie,
    });
    expect((adminProfile.data as { socialLinks: unknown }).socialLinks).toEqual(
      [],
    );
    const adminSaved = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: adminCookie,
      body: {
        socialLinks: [{ platform: "other", username: "主站站长", qrKey: null }],
      },
    });
    expect(adminSaved.status).toBe(200);
    expect(
      fake.tenants.find((t) => t.id === adminTenant.id)?.socialLinks,
    ).toEqual([{ platform: "other", username: "主站站长", qrKey: null }]);

    // bob 租户不受影响且不可见；alice 不受影响
    const bobProfile = await call("/admin/auth/profile", {
      cookie: bobCookie,
    });
    expect((bobProfile.data as { socialLinks: unknown }).socialLinks).toEqual(
      [],
    );
    const aliceAgain = await call("/admin/auth/profile", {
      cookie: aliceCookie,
    });
    expect((aliceAgain.data as { socialLinks: unknown }).socialLinks).toEqual(
      savedProfile.socialLinks,
    );

    // 最多 20 条 & 空 body 400
    const tooMany = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: {
        socialLinks: Array.from({ length: 21 }, () => ({
          platform: "github",
          username: "x",
          qrKey: null,
        })),
      },
    });
    expect(tooMany.status).toBe(400);
    const emptyBody = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: {},
    });
    expect(emptyBody.status).toBe(400);

    await app.close();
  });

  test("二维码上传：key 带租户前缀；保存/替换/删除清理旧文件；租户隔离（禁止引用他人 key 与 settings key）", async () => {
    const {
      app,
      call,
      aliceCookie,
      bobCookie,
      aliceTenant,
      bobTenant,
      storage,
    } = await setup();

    const aliceKey1 = await uploadQr(call, aliceCookie);
    expect(aliceKey1).toMatch(
      new RegExp(`^tenants/${aliceTenant.id}/social-qr-[0-9a-f]{12}\\.png$`),
    );
    expect(storage.puts.at(-1)?.key).toBe(aliceKey1);

    const bobKey = await uploadQr(call, bobCookie);
    expect(bobKey).toMatch(
      new RegExp(`^tenants/${bobTenant.id}/social-qr-[0-9a-f]{12}\\.png$`),
    );

    // 不支持类型 400 且不写 storage
    const beforePuts = storage.puts.length;
    const badForm = new FormData();
    badForm.append(
      "file",
      new Blob([new Uint8Array([1])], { type: "image/gif" }),
      "x.gif",
    );
    const badType = await call("/admin/auth/profile/social-qr", {
      method: "PUT",
      cookie: aliceCookie,
      body: badForm,
    });
    expect(badType.status).toBe(400);
    expect(storage.puts.length).toBe(beforePuts);

    // 保存自己的 key 成功
    const saved = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: {
        socialLinks: [
          { platform: "wechat", username: "wx_alice", qrKey: aliceKey1 },
        ],
      },
    });
    expect(saved.status).toBe(200);
    expect(
      (saved.data as { socialLinks: Array<{ qrKey: string | null }> })
        .socialLinks[0].qrKey,
    ).toBe(aliceKey1);

    // A 不能引用 B 的 key；也不能引用站点设置前缀 key / 路径穿越 key
    for (const qrKey of [
      bobKey,
      "settings/social-qr-deadbeef.png",
      `tenants/${aliceTenant.id}/../${bobTenant.id}/social-qr-deadbeef.png`,
    ]) {
      const res = await call("/admin/auth/profile", {
        method: "PATCH",
        cookie: aliceCookie,
        body: { socialLinks: [{ platform: "wechat", username: "wx", qrKey }] },
      });
      expect(res.status).toBe(400);
    }

    // A 不能删除 B 的 key（泛格式通过，service 租户归属拒绝）
    const deletedBefore = storage.deletedKeys.length;
    const crossDelete = await call("/admin/auth/profile/social-qr", {
      method: "DELETE",
      cookie: aliceCookie,
      body: { qrKey: bobKey },
    });
    expect(crossDelete.status).toBe(400);
    expect(storage.deletedKeys.length).toBe(deletedBefore);

    // 替换二维码：旧 key 被清理
    const aliceKey2 = await uploadQr(call, aliceCookie);
    const replaced = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: {
        socialLinks: [
          { platform: "wechat", username: "wx_alice", qrKey: aliceKey2 },
        ],
      },
    });
    expect(replaced.status).toBe(200);
    expect(storage.deletedKeys).toContain(aliceKey1);

    // 删除行（socialLinks 为空）：旧 key 被清理
    const cleared = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: { socialLinks: [] },
    });
    expect(cleared.status).toBe(200);
    expect((cleared.data as { socialLinks: unknown[] }).socialLinks).toEqual(
      [],
    );
    expect(storage.deletedKeys).toContain(aliceKey2);

    // deleteSocialQr：未引用的自有 key 直接删除
    const aliceKey3 = await uploadQr(call, aliceCookie);
    const bobDelete = await call("/admin/auth/profile/social-qr", {
      method: "DELETE",
      cookie: bobCookie,
      body: { qrKey: bobKey },
    });
    expect(bobDelete.status).toBe(204);
    expect(storage.deletedKeys).toContain(bobKey);

    // 已保存引用不删
    const save3 = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: {
        socialLinks: [
          { platform: "wechat", username: "wx_alice", qrKey: aliceKey3 },
        ],
      },
    });
    expect(save3.status).toBe(200);
    const keepDelete = await call("/admin/auth/profile/social-qr", {
      method: "DELETE",
      cookie: aliceCookie,
      body: { qrKey: aliceKey3 },
    });
    expect(keepDelete.status).toBe(204);
    expect(storage.deletedKeys).not.toContain(aliceKey3);

    // 非法格式 key → 400
    for (const qrKey of [
      "../photos/a.webp",
      "settings/social-qr-abc.png",
      `tenants/${aliceTenant.id}/social-qr-ABC.png`,
      "",
    ]) {
      const res = await call("/admin/auth/profile/social-qr", {
        method: "DELETE",
        cookie: aliceCookie,
        body: { qrKey },
      });
      expect(res.status).toBe(400);
    }

    await app.close();
  });

  test("孤儿 QR 清理：只删本租户前缀、超过 1 小时且未被引用的对象", async () => {
    const { app, call, aliceCookie, aliceTenant, bobTenant, storage } =
      await setup();
    const keepKey = await uploadQr(call, aliceCookie);
    await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: aliceCookie,
      body: {
        socialLinks: [{ platform: "wechat", username: "wx", qrKey: keepKey }],
      },
    });
    const now = Date.now();
    const old = new Date(now - 2 * 60 * 60 * 1000);
    const fresh = new Date(now);
    const oldOrphan = `tenants/${aliceTenant.id}/social-qr-aaaaaaaaaaaa.png`;
    const freshOrphan = `tenants/${aliceTenant.id}/social-qr-bbbbbbbbbbbb.png`;
    const otherTenantOrphan = `tenants/${bobTenant.id}/social-qr-cccccccccccc.png`;
    storage.files = [
      { key: keepKey, lastModified: old },
      { key: oldOrphan, lastModified: old },
      { key: freshOrphan, lastModified: fresh },
      { key: otherTenantOrphan, lastModified: old },
    ];

    await uploadQr(call, aliceCookie);
    expect(storage.deletedKeys).toContain(oldOrphan);
    expect(storage.deletedKeys).not.toContain(keepKey);
    expect(storage.deletedKeys).not.toContain(freshOrphan);
    expect(storage.deletedKeys).not.toContain(otherTenantOrphan);

    await app.close();
  });

  test("首次改密前不可读写个人资料社交平台（403）", async () => {
    const fake = new InMemoryPrisma();
    const tenant = fake.seedTenant("eve");
    await fake.seedUser({
      username: "eve",
      password: "eve-pass",
      role: "user",
      mustChangePassword: true,
      tenantId: tenant.id,
    });
    const { app, call } = await createApp(fake);
    const login = await call("/admin/auth/login", {
      method: "POST",
      body: { username: "eve", password: "eve-pass" },
    });
    expect(login.status).toBe(200);
    const getProfile = await call("/admin/auth/profile", {
      cookie: login.cookie,
    });
    expect(getProfile.status).toBe(403);
    const patch = await call("/admin/auth/profile", {
      method: "PATCH",
      cookie: login.cookie,
      body: { socialLinks: [] },
    });
    expect(patch.status).toBe(403);
    await app.close();
  });
});
