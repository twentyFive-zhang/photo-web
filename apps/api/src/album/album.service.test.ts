import "reflect-metadata";
import { describe, expect, test } from "bun:test";
import { NotFoundException } from "@nestjs/common";
import {
  type AuthUser,
  createAlbumInputSchema,
  updateAlbumInputSchema,
} from "@photo/shared";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { StorageService } from "../storage/storage.service.js";
import { AlbumService } from "./album.service.js";

/**
 * 专辑重命名（JIANGLIUER-545 M5）：
 * - shared 输入校验：title 自动 trim，拒绝空串/纯空白/超 200 字（create/update 一致）；
 * - AlbumService.update 改名只写 title（纯站内更新）；
 * - 跨租户按不存在 404（普通用户仅本租户，超管可改任意租户）；
 * - Prisma P2025 映射 NotFoundException（与 rotateShareToken 对齐）。
 */

const ALICE: AuthUser = {
  id: "user-alice",
  username: "alice",
  nickname: null,
  role: "user",
  mustChangePassword: false,
  tenantId: "t-alice",
  tenantName: "alice",
};

const SUPER: AuthUser = {
  id: "user-admin",
  username: "admin",
  nickname: null,
  role: "super_admin",
  mustChangePassword: false,
  tenantId: "t-main",
  tenantName: "admin",
};

const storage = {} as StorageService;

function albumRow(
  overrides: Partial<{
    id: string;
    title: string;
    tenantId: string;
    tenant: { name: string; nickname: string | null };
  }> = {},
) {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "album-1",
    publicId: "pub-1",
    shareToken: "share-1",
    title: "旧标题",
    description: null,
    coverPhotoId: null,
    visibility: "UNLISTED" as const,
    publishedAt: null,
    tenantId: "t-alice",
    tenant: { name: "alice", nickname: null },
    coverPhoto: null,
    members: [],
    _count: { members: 0 },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService(initial: ReturnType<typeof albumRow>) {
  let current = initial;
  const findFirstCalls: unknown[] = [];
  const updateCalls: Array<{
    where: unknown;
    data: Record<string, unknown>;
    include: unknown;
  }> = [];
  const prisma = {
    album: {
      findFirst: async (args: { where: { id: string; tenantId?: string } }) => {
        findFirstCalls.push(args.where);
        if (args.where.id !== current.id) return null;
        if (
          args.where.tenantId !== undefined &&
          args.where.tenantId !== current.tenantId
        ) {
          return null;
        }
        return current;
      },
      update: async (args: {
        where: { id: string };
        data: Record<string, unknown>;
        include: unknown;
      }) => {
        updateCalls.push(args);
        current = {
          ...current,
          ...(args.data as Partial<typeof current>),
        };
        return current;
      },
    },
  } as unknown as PrismaService;
  const service = new AlbumService(prisma, storage);
  return { service, findFirstCalls, updateCalls };
}

describe("专辑标题输入校验", () => {
  test("update title 自动 trim；缺省允许", () => {
    expect(updateAlbumInputSchema.parse({ title: "  新标题  " })).toEqual({
      title: "新标题",
    });
    expect(updateAlbumInputSchema.parse({})).toEqual({});
    expect(
      updateAlbumInputSchema.parse({ title: `  ${"字".repeat(200)}  ` }).title,
    ).toHaveLength(200);
  });

  test("update title 拒绝空串 / 纯空白 / 超 200 字", () => {
    for (const title of ["", "   ", "\t\n ", "字".repeat(201)]) {
      expect(updateAlbumInputSchema.safeParse({ title }).success).toBe(false);
    }
    expect(
      updateAlbumInputSchema.safeParse({ title: "字".repeat(200) }).success,
    ).toBe(true);
  });

  test("create title 同步 trim，空白/空串拒绝", () => {
    expect(createAlbumInputSchema.parse({ title: "  新专辑  " })).toEqual({
      title: "新专辑",
    });
    for (const title of ["", "   ", "\t\n"]) {
      expect(createAlbumInputSchema.safeParse({ title }).success).toBe(false);
    }
  });
});

describe("AlbumService.update 重命名", () => {
  test("改名路径：只写 title（不触碰 publishedAt），返回更新后的专辑", async () => {
    const { service, findFirstCalls, updateCalls } = makeService(albumRow());

    const updated = await service.update(ALICE, "album-1", {
      title: "新标题",
    });

    expect(findFirstCalls).toEqual([{ id: "album-1", tenantId: "t-alice" }]);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].where).toEqual({ id: "album-1" });
    expect(updateCalls[0].data).toEqual({ title: "新标题" });
    expect(updated.title).toBe("新标题");
    expect(updated.publishedAt).toBeNull();
  });

  test("租户隔离：普通用户跨租户改名 404 且不写库；超管可改任意租户", async () => {
    const bob = albumRow({
      id: "album-bob",
      tenantId: "t-bob",
      tenant: { name: "bob", nickname: null },
      title: "Bob 专辑",
    });
    const { service, findFirstCalls, updateCalls } = makeService(bob);

    await expect(
      service.update(ALICE, "album-bob", { title: "篡改" }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.update(ALICE, "album-bob", { title: "篡改" }),
    ).rejects.toThrow("专辑不存在");
    expect(updateCalls).toHaveLength(0);
    expect(findFirstCalls[0]).toEqual({
      id: "album-bob",
      tenantId: "t-alice",
    });

    const updated = await service.update(SUPER, "album-bob", {
      title: "超管改名",
    });
    expect(updated.title).toBe("超管改名");
    expect(findFirstCalls[2]).toEqual({ id: "album-bob" });
    expect(updateCalls[0].where).toEqual({ id: "album-bob" });
  });

  test("更新时 P2025 → NotFoundException（与 rotateShareToken 对齐）", async () => {
    const prisma = {
      album: {
        findFirst: async () => albumRow(),
        update: async () => {
          throw new Prisma.PrismaClientKnownRequestError("记录不存在", {
            code: "P2025",
            clientVersion: "6.19.3",
          });
        },
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    await expect(
      service.update(ALICE, "album-1", { title: "新标题" }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.update(ALICE, "album-1", { title: "新标题" }),
    ).rejects.toThrow("专辑不存在");
  });

  test("非 P2025 错误原样抛出", async () => {
    const prisma = {
      album: {
        findFirst: async () => albumRow(),
        update: async () => {
          throw new Error("db down");
        },
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    await expect(
      service.update(ALICE, "album-1", { title: "新标题" }),
    ).rejects.toThrow("db down");
  });

  test("更新描述：落库 description，null 清空；超 2000 字被 schema 拒绝", async () => {
    expect(
      updateAlbumInputSchema.safeParse({ description: "字".repeat(2000) })
        .success,
    ).toBe(true);
    expect(
      updateAlbumInputSchema.safeParse({ description: "字".repeat(2001) })
        .success,
    ).toBe(false);

    const { service, updateCalls } = makeService(albumRow());

    const updated = await service.update(ALICE, "album-1", {
      title: "新标题",
      description: "专辑描述",
    });
    expect(updateCalls[0].data).toEqual({
      title: "新标题",
      description: "专辑描述",
    });
    expect(updated.description).toBe("专辑描述");

    const cleared = await service.update(ALICE, "album-1", {
      description: null,
    });
    expect(updateCalls[1].data).toEqual({ description: null });
    expect(cleared.description).toBeNull();
  });
});
