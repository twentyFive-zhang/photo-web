import "reflect-metadata";
import { describe, expect, test } from "bun:test";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { publicAlbumSchema } from "@photo/shared";
import { AlbumService } from "../album/album.service.js";
import { FeaturedService } from "../featured/featured.service.js";
import { PhotoService } from "../photo/photo.service.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { StorageService } from "../storage/storage.service.js";
import { TagService } from "../tag/tag.service.js";
import type { RequestUser } from "./current-user.js";
import { InviteService } from "./invite.service.js";

/**
 * ADR 0008 跨租户隔离（服务层）：
 * 普通用户查询强制带 tenantId、跨租户按不存在（404）处理；
 * 超管全局视图且可按 tenantId 过滤但租户归属不变量不变（同租户加专辑、标签按租户隔离；精选不限租户，普通租户可把自己租户照片加入，排序/移出仅超管）。
 * 公开接口不按租户过滤并输出 author（主租户为 null）。
 */

const ALICE: RequestUser = {
  id: "user-alice",
  username: "alice",
  nickname: null,
  role: "user",
  mustChangePassword: false,
  tenantId: "t-alice",
  tenantName: "alice",
  sessionId: "sid-alice",
};

const SUPER: RequestUser = {
  id: "user-admin",
  username: "admin",
  nickname: null,
  role: "super_admin",
  mustChangePassword: false,
  tenantId: "t-main",
  tenantName: "admin",
  sessionId: "sid-admin",
};

const storage = {
  publicUrl: (key: string) => `/media/${key}`,
  put: async () => undefined,
  get: async () => Buffer.from(""),
  deleteMany: async () => undefined,
  deleteIfExists: async () => undefined,
} as unknown as StorageService;

function albumRow(
  tenantId: string,
  tenantName: string,
  tenantNickname: string | null = null,
) {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: `album-${tenantId}`,
    publicId: `pub-${tenantId}`,
    shareToken: `share-${tenantId}`,
    title: `专辑 ${tenantName}`,
    description: null,
    coverPhotoId: null,
    visibility: "PUBLIC" as const,
    publishedAt: now,
    tenantId,
    tenant: { name: tenantName, nickname: tenantNickname },
    coverPhoto: null,
    members: [],
    _count: { members: 0 },
    createdAt: now,
    updatedAt: now,
  };
}

function photoRow(
  tenantId: string,
  tenantName: string,
  id = "photo-1",
  tenantNickname: string | null = null,
) {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id,
    publicId: `pub-${id}`,
    title: null,
    caption: null,
    originalKey: `photos/pub-${id}/original.jpg`,
    sha256: "abc",
    tenantId,
    tenant: { name: tenantName, nickname: tenantNickname },
    width: 10,
    height: 10,
    exif: null,
    parallax: null,
    renditions: [],
    depth: null,
    tags: [],
    memberships: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe("相册跨租户隔离（AlbumService）", () => {
  test("列表：普通用户 where 带 tenantId；超管不加租户条件", async () => {
    const calls: unknown[] = [];
    const prisma = {
      album: {
        findMany: async (args: unknown) => {
          calls.push(args);
          return [];
        },
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    await service.list(ALICE);
    await service.list(SUPER);

    expect((calls[0] as { where: unknown }).where).toEqual({
      tenantId: "t-alice",
    });
    expect((calls[1] as { where: unknown }).where).toEqual({});
  });

  test("详情：普通用户仅本租户（跨租户 404）；超管可按 id 取任意租户", async () => {
    const whereSeen: unknown[] = [];
    const albums = [albumRow("t-alice", "alice"), albumRow("t-bob", "bob")];
    const prisma = {
      album: {
        findFirst: async (args: {
          where: { id: string; tenantId?: string };
        }) => {
          whereSeen.push(args.where);
          return (
            albums.find(
              (album) =>
                album.id === args.where.id &&
                (args.where.tenantId === undefined ||
                  album.tenantId === args.where.tenantId),
            ) ?? null
          );
        },
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    expect((await service.get(ALICE, "album-t-alice")).tenantId).toBe(
      "t-alice",
    );
    await expect(service.get(ALICE, "album-t-bob")).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.get(ALICE, "album-t-bob")).rejects.toThrow(
      "专辑不存在",
    );
    expect((await service.get(SUPER, "album-t-bob")).ownerUsername).toBe("bob");
    expect(whereSeen[1]).toEqual({ id: "album-t-bob", tenantId: "t-alice" });
    expect(whereSeen[3]).toEqual({ id: "album-t-bob" });
  });

  test("加入照片：跨租户照片（即使超管操作）一律拒绝 400", async () => {
    let transactionCalled = false;
    const prisma = {
      album: {
        findFirst: async () => ({
          id: "album-t-alice",
          tenantId: "t-alice",
          publishedAt: null,
        }),
      },
      photo: {
        findMany: async () => [{ id: "p-bob", tenantId: "t-bob" }],
      },
      $transaction: async () => {
        transactionCalled = true;
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    await expect(
      service.addPhotos(SUPER, "album-t-alice", { photoIds: ["p-bob"] }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.addPhotos(SUPER, "album-t-alice", { photoIds: ["p-bob"] }),
    ).rejects.toThrow("照片只能加入同租户专辑");
    expect(transactionCalled).toBe(false);
  });

  test("公开接口：不按租户过滤，输出 author（主租户 admin → null，租户 → 用户名）", async () => {
    const listWhere: unknown[] = [];
    const prisma = {
      album: {
        findMany: async (args: { where: unknown }) => {
          listWhere.push(args.where);
          return [albumRow("t-main", "admin"), albumRow("t-alice", "alice")];
        },
        findUnique: async () => ({
          publicId: "pub-t-alice",
          title: "公开专辑",
          description: null,
          publishedAt: new Date("2026-01-01T00:00:00.000Z"),
          tenant: { name: "alice", nickname: null },
          members: [],
        }),
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    const list = await service.listPublic();
    expect(listWhere[0]).toEqual({ visibility: "PUBLIC" });
    expect(list.map((item) => item.author)).toEqual([null, "alice"]);

    const detail = await service.getPublic("pub-t-alice");
    expect(detail.author).toBe("alice");

    const byShare = await service.getPublicByShareToken("share-t-alice");
    expect(byShare.author).toBe("alice");
  });

  test("公开接口：author 昵称优先回落用户名，主租户即便有昵称仍为 null（ADR 0008 修订）", async () => {
    const prisma = {
      album: {
        findMany: async () => [
          albumRow("t-main", "admin", "管理员"),
          albumRow("t-alice", "alice", "爱丽丝"),
          albumRow("t-bob", "bob", null),
        ],
        findUnique: async () => ({
          publicId: "pub-t-alice",
          title: "公开专辑",
          description: null,
          publishedAt: new Date("2026-01-01T00:00:00.000Z"),
          tenant: { name: "alice", nickname: "爱丽丝" },
          members: [],
        }),
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    const list = await service.listPublic();
    expect(list.map((item) => item.author)).toEqual([null, "爱丽丝", "bob"]);

    const detail = await service.getPublic("pub-t-alice");
    expect(detail.author).toBe("爱丽丝");
  });

  test("公开专辑详情输出作者社交平台 authorSocialLinks（链接/二维码/旧链接）；未配置为空数组", async () => {
    const prisma = {
      album: {
        findUnique: async (args: {
          where: { publicId?: string; shareToken?: string };
        }) => {
          const key = args.where.publicId ?? args.where.shareToken;
          return {
            publicId: "with-social",
            title: "公开专辑",
            description: null,
            publishedAt: new Date("2026-01-01T00:00:00.000Z"),
            tenant: {
              name: "alice",
              nickname: "爱丽丝",
              socialLinks:
                key === "with-social" || key === "share-t-alice"
                  ? [
                      {
                        platform: "github",
                        username: "octocat",
                        qrKey: "tenants/t-alice/social-qr-aaaa.png",
                      },
                      { platform: "wechat", username: "wxid", qrKey: null },
                      {
                        platform: "other",
                        username: "个人网站",
                        qrKey: null,
                        legacyUrl: "https://example.com/about",
                      },
                    ]
                  : null,
            },
            members: [],
          };
        },
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    const detail = await service.getPublic("with-social");
    expect(detail.author).toBe("爱丽丝");
    expect(detail.authorSocialLinks).toEqual([
      {
        platform: "github",
        label: "GitHub",
        username: "octocat",
        url: "https://github.com/octocat",
        qrUrl: "/media/tenants/t-alice/social-qr-aaaa.png",
      },
      {
        platform: "wechat",
        label: "微信",
        username: "wxid",
        url: null,
        qrUrl: null,
      },
      {
        platform: "other",
        label: "其他",
        username: "个人网站",
        url: "https://example.com/about",
        qrUrl: null,
      },
    ]);
    expect(publicAlbumSchema.parse(detail)).toEqual(detail);

    const byShare = await service.getPublicByShareToken("share-t-alice");
    expect(byShare.authorSocialLinks).toEqual(detail.authorSocialLinks);

    const empty = await service.getPublic("no-social");
    expect(empty.authorSocialLinks).toEqual([]);
  });

  test("后台专辑/照片输出 ownerNickname（不改变 ownerUsername 与租户名）", async () => {
    const album = albumRow("t-bob", "bob", "小博");
    const prisma = {
      album: {
        findFirst: async () => album,
      },
      albumPhoto: {
        findMany: async () => [
          {
            sortOrder: 0,
            photo: {
              ...photoRow("t-bob", "bob", "p-bob", "小博"),
              albums: [],
              renditions: [],
              depth: null,
              tags: [],
              memberships: [],
            },
          },
        ],
      },
    } as unknown as PrismaService;
    const service = new AlbumService(prisma, storage);

    const got = await service.get(SUPER, "album-t-bob");
    expect(got.ownerUsername).toBe("bob");
    expect(got.ownerNickname).toBe("小博");

    const [member] = await service.getPhotos(SUPER, "album-t-bob");
    expect(member.ownerUsername).toBe("bob");
    expect(member.ownerNickname).toBe("小博");
  });
});

describe("照片跨租户隔离（PhotoService）", () => {
  function makeService(prisma: unknown) {
    const processing = {
      assertBufferSupported: async () => undefined,
      readOriginal: async () => ({ ext: "jpg", width: 10, height: 10 }),
      generateRenditions: async () => [
        {
          variant: "THUMB",
          width: 5,
          height: 5,
          bytes: 1,
          buffer: Buffer.from("t"),
        },
        {
          variant: "DISPLAY",
          width: 10,
          height: 10,
          bytes: 2,
          buffer: Buffer.from("d"),
        },
      ],
      extractExif: async () => null,
      assertUploadable: () => undefined,
    };
    const netdisk = {
      enqueuePush: async () => undefined,
      removeQueuedPushJobs: async () => undefined,
    };
    const parallax = {
      enqueue: async () => undefined,
      removeQueuedJobs: async () => undefined,
    };
    return new PhotoService(
      prisma as PrismaService,
      storage,
      processing as never,
      netdisk as never,
      {} as never,
      parallax as never,
    );
  }

  test("列表：普通用户限本租户；超管全局或按 tenantId 过滤", async () => {
    const calls: { where: unknown }[] = [];
    const prisma = {
      photo: {
        findMany: async (args: { where: unknown }) => {
          calls.push(args);
          return [];
        },
      },
    };
    const service = makeService(prisma);

    await service.list(ALICE);
    await service.list(SUPER);
    await service.list(SUPER, "t-bob");
    await service.list(ALICE, "t-bob");

    expect(calls[0].where).toEqual({ tenantId: "t-alice" });
    expect(calls[1].where).toEqual({});
    expect(calls[2].where).toEqual({ tenantId: "t-bob" });
    // 普通用户传 tenantId 也覆盖不了自己的租户约束（WHERE 同键合并为自己租户）
    expect(calls[3].where).toEqual({ tenantId: "t-alice" });
  });

  test("详情/更新/删除：跨租户按不存在 404", async () => {
    const whereSeen: unknown[] = [];
    const prisma = {
      photo: {
        findFirst: async (args: {
          where: { id: string; tenantId?: string };
          include?: unknown;
        }) => {
          whereSeen.push(args.where);
          if (args.where.tenantId && args.where.tenantId !== "t-alice") {
            return null;
          }
          if (args.where.id === "p-bob" && args.where.tenantId === "t-alice") {
            return null;
          }
          return photoRow("t-alice", "alice");
        },
      },
    };
    const service = makeService(prisma);

    expect((await service.get(ALICE, "p-alice")).tenantId).toBe("t-alice");
    await expect(service.get(ALICE, "p-bob")).rejects.toThrow("照片不存在");
    await expect(
      service.update(ALICE, "p-bob", { title: "x" }),
    ).rejects.toThrow(NotFoundException);
    await expect(service.remove(ALICE, "p-bob")).rejects.toThrow("照片不存在");

    // 超管取任意租户照片：where 只有 id
    const superPhoto = await service.get(SUPER, "p-bob");
    expect(superPhoto.ownerUsername).toBe("alice");
    expect(superPhoto.ownerNickname).toBeNull();
    expect(whereSeen[4]).toEqual({ id: "p-bob" });
  });

  test("照片 ownerNickname：设置昵称时返回昵称，用户名保持不变", async () => {
    const prisma = {
      photo: {
        findFirst: async () => photoRow("t-bob", "bob", "p-bob", "小博"),
      },
    };
    const service = makeService(prisma);

    const photo = await service.get(SUPER, "p-bob");
    expect(photo.ownerUsername).toBe("bob");
    expect(photo.ownerNickname).toBe("小博");
  });

  test("批量删除：只作用于当前用户可见范围（普通用户 WHERE 带 tenantId）", async () => {
    const findWhere: unknown[] = [];
    const deleteWhere: unknown[] = [];
    const prisma = {
      photo: {
        findMany: async (args: { where: unknown }) => {
          findWhere.push(args.where);
          return [];
        },
        deleteMany: async (args: { where: unknown }) => {
          deleteWhere.push(args.where);
          return { count: 0 };
        },
      },
    };
    const service = makeService(prisma);

    await service.batchDelete(ALICE, ["p-alice", "p-bob"]);
    await service.batchDelete(SUPER, ["p-bob"]);

    expect(findWhere[0]).toEqual({
      id: { in: ["p-alice", "p-bob"] },
      tenantId: "t-alice",
    });
    expect(findWhere[1]).toEqual({ id: { in: ["p-bob"] } });
    expect(deleteWhere).toEqual([{ id: { in: [] } }, { id: { in: [] } }]);
  });

  test("打标签：跨租户 404；标签 upsert 用 (tenantId, name) 复合键且按照片所属租户", async () => {
    const upsertWhere: unknown[] = [];
    const upsertCreate: unknown[] = [];
    const prisma = {
      photo: {
        findFirst: async (args: {
          where: { id: string; tenantId?: string };
        }) => {
          if (args.where.id === "p-bob") {
            return null;
          }
          return { id: "p-alice", tenantId: "t-alice" };
        },
        findUnique: async () => photoRow("t-alice", "alice", "p-alice"),
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> =>
        fn({
          tag: {
            upsert: async (args: { where: unknown; create: unknown }) => {
              upsertWhere.push(args.where);
              upsertCreate.push(args.create);
              return { id: "tag-1", name: "travel" };
            },
          },
          photoTag: {
            deleteMany: async () => ({ count: 0 }),
            upsert: async () => ({}),
          },
        }),
    };
    const service = makeService(prisma);

    await expect(
      service.setTags(ALICE, "p-bob", { names: ["travel"] }),
    ).rejects.toThrow("照片不存在");

    const updated = await service.setTags(ALICE, "p-alice", {
      names: [" Travel "],
    });
    expect(updated.tenantId).toBe("t-alice");
    expect(upsertWhere).toEqual([
      { tenantId_name: { tenantId: "t-alice", name: "travel" } },
    ]);
    expect(upsertCreate).toEqual([{ name: "travel", tenantId: "t-alice" }]);
  });

  test("去重键为 (tenantId, sha256)，创建记录写入租户 id", async () => {
    const duplicateKeySeen: unknown[] = [];
    let createdData: Record<string, unknown> | null = null;
    const buffer = Buffer.from("same-image");
    const prisma = {
      photo: {
        findUnique: async (args: {
          where: { tenantId_sha256?: { tenantId: string; sha256: string } };
        }) => {
          if (args.where.tenantId_sha256) {
            duplicateKeySeen.push(args.where.tenantId_sha256);
            return null;
          }
          return photoRow("t-alice", "alice", "new-photo");
        },
        create: async (args: { data: Record<string, unknown> }) => {
          createdData = args.data;
          return { id: "new-photo" };
        },
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({ photo: { create: prisma.photo.create } }),
    };
    const service = makeService(prisma);

    const created = await service.createPhotoFromBuffer(buffer, {
      stageOriginal: true,
      tenantId: "t-alice",
    });
    expect(duplicateKeySeen).toHaveLength(1);
    expect((duplicateKeySeen[0] as { tenantId: string }).tenantId).toBe(
      "t-alice",
    );
    expect(createdData).not.toBeNull();
    expect((createdData as unknown as { tenantId: string }).tenantId).toBe(
      "t-alice",
    );
    expect(created.tenantId).toBe("t-alice");
    expect(created.ownerUsername).toBe("alice");
  });

  test("同租户重复内容抛 409", async () => {
    const prisma = {
      photo: {
        findUnique: async () => ({ id: "existing" }),
      },
    };
    const service = makeService(prisma);
    await expect(
      service.createPhotoFromBuffer(Buffer.from("dup"), {
        tenantId: "t-alice",
      }),
    ).rejects.toThrow("相同内容的照片已存在");
  });
});

describe("标签跨租户隔离（TagService）", () => {
  test("列表：普通用户带 tenantId；超管全局", async () => {
    const wheres: unknown[] = [];
    const prisma = {
      tag: {
        findMany: async (args: { where: unknown }) => {
          wheres.push(args.where);
          return [{ id: "tag-1", name: "travel", _count: { photos: 2 } }];
        },
      },
    } as unknown as PrismaService;
    const service = new TagService(prisma);

    const aliceTags = await service.list(ALICE);
    await service.list(SUPER);
    expect(aliceTags).toEqual([{ id: "tag-1", name: "travel", photoCount: 2 }]);
    expect(wheres[0]).toEqual({ tenantId: "t-alice" });
    expect(wheres[1]).toEqual({});
  });

  test("删除：普通用户只能删本租户标签（跨租户 count=0 → 404）；超管可删任意", async () => {
    const deleteWheres: unknown[] = [];
    const prisma = {
      tag: {
        deleteMany: async (args: {
          where: { id: string; tenantId?: string };
        }) => {
          deleteWheres.push(args.where);
          const allowed =
            args.where.tenantId === undefined ||
            args.where.tenantId === "t-alice";
          return { count: allowed ? 1 : 0 };
        },
      },
    } as unknown as PrismaService;
    const service = new TagService(prisma);

    await service.remove(ALICE, "tag-alice");
    await service.remove(SUPER, "tag-bob");

    expect(deleteWheres).toEqual([
      { id: "tag-alice", tenantId: "t-alice" },
      { id: "tag-bob" },
    ]);

    // 模拟跨租户：标签属于 t-bob，普通用户 alice 删 → count 0 → 404
    const crossPrisma = {
      tag: {
        deleteMany: async () => ({ count: 0 }),
      },
    } as unknown as PrismaService;
    const crossService = new TagService(crossPrisma);
    await expect(crossService.remove(ALICE, "tag-bob")).rejects.toThrow(
      NotFoundException,
    );
    await expect(crossService.remove(ALICE, "tag-bob")).rejects.toThrow(
      "标签不存在",
    );
  });
});

describe("邀请码租户隔离（InviteService）", () => {
  test("列表：普通用户仅看自己创建的；超管看全部", async () => {
    const wheres: unknown[] = [];
    const prisma = {
      inviteCode: {
        findMany: async (args: { where: unknown }) => {
          wheres.push(args.where);
          return [];
        },
      },
    } as unknown as PrismaService;
    const service = new InviteService(prisma);

    await service.list(ALICE);
    await service.list(SUPER);
    expect(wheres[0]).toEqual({ createdById: "user-alice" });
    expect(wheres[1]).toEqual({});
  });

  test("邀请码输出创建人与已对应租户（租户名 + 昵称，按兑换时间）", async () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const later = new Date("2026-01-02T00:00:00.000Z");
    const prisma = {
      inviteCode: {
        findMany: async () => [
          {
            id: "invite-1",
            code: "ABCD1234",
            createdById: "user-alice",
            revokedAt: null,
            expiresAt: new Date("2030-01-08T00:00:00.000Z"),
            createdAt: now,
            createdBy: {
              username: "alice",
              tenant: { nickname: "爱丽丝" },
            },
            redemptions: [
              {
                usedAt: now,
                tenant: { name: "bob", nickname: null },
              },
              {
                usedAt: later,
                tenant: { name: "carol", nickname: "小明" },
              },
            ],
          },
          {
            id: "invite-2",
            code: "EFGH5678",
            createdById: "user-alice",
            revokedAt: null,
            expiresAt: new Date("2030-01-08T00:00:00.000Z"),
            createdAt: now,
            createdBy: {
              username: "alice",
              tenant: { nickname: null },
            },
            redemptions: [],
          },
        ],
      },
    } as unknown as PrismaService;
    const service = new InviteService(prisma);

    const [used, unused] = await service.list(SUPER);
    expect(used.createdByUsername).toBe("alice");
    expect(used.createdByNickname).toBe("爱丽丝");
    expect(used.status).toBe("USED");
    expect(used.tenants).toEqual([
      { name: "bob", nickname: null, usedAt: now.toISOString() },
      { name: "carol", nickname: "小明", usedAt: later.toISOString() },
    ]);
    expect(unused.createdByNickname).toBeNull();
    expect(unused.status).toBe("UNUSED");
    expect(unused.tenants).toEqual([]);
  });
});

describe("精选不限租户（FeaturedService）", () => {
  test("set：非主租户照片可入精选；不存在/重复照片仍 404", async () => {
    const prisma = {
      photo: {
        findMany: async (args: { where: { id: { in: string[] } } }) =>
          args.where.id.in
            .filter((id) => id === "p-main" || id === "p-bob")
            .map((id) => ({
              id,
              tenantId: id === "p-main" ? "t-main" : "t-bob",
            })),
      },
      featuredPhoto: {
        deleteMany: async () => ({ count: 0 }),
        create: async () => ({}),
        findMany: async () => [],
      },
      $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
    } as unknown as PrismaService;
    const service = new FeaturedService(prisma, storage);

    expect(await service.set({ photoIds: ["p-bob"] })).toEqual([]);
    expect(await service.set({ photoIds: ["p-main"] })).toEqual([]);
    expect(await service.set({ photoIds: ["p-main", "p-bob"] })).toEqual([]);
    expect(await service.set({ photoIds: [] })).toEqual([]);

    await expect(service.set({ photoIds: ["p-missing"] })).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.set({ photoIds: ["p-bob", "p-bob"] })).rejects.toThrow(
      NotFoundException,
    );
  });

  test("add：普通租户仅本租户照片，超管任意；幂等追加末尾；不存在 404", async () => {
    const photos = [
      { id: "p-main", tenantId: "t-main" },
      { id: "p-bob", tenantId: "t-bob" },
      { id: "p-alice", tenantId: "t-alice" },
    ];
    const rows: { photoId: string; sortOrder: number }[] = [];
    const prisma = {
      photo: {
        findUnique: async (args: { where: { id: string } }) =>
          photos.find((photo) => photo.id === args.where.id) ?? null,
      },
      featuredPhoto: {
        findMany: async () =>
          [...rows]
            .sort((a, b) => a.sortOrder - b.sortOrder)
            .map((row) => ({
              photoId: row.photoId,
              sortOrder: row.sortOrder,
              createdAt: new Date("2026-12-31T00:00:00.000Z"),
              photo: {
                id: row.photoId,
                publicId: `pub-${row.photoId}`,
                title: null,
                renditions: [],
              },
            })),
        create: async (args: {
          data: { photoId: string; sortOrder: number };
        }) => {
          rows.push({ ...args.data });
          return args.data;
        },
      },
    } as unknown as PrismaService;
    const service = new FeaturedService(prisma, storage);
    const ids = (items: { photoId: string }[]) =>
      items.map((item) => item.photoId);

    // 普通租户加自己租户照片成功，追加到末尾
    expect(ids(await service.add("p-alice", ALICE))).toEqual(["p-alice"]);
    // 重复 add 幂等：不重复建行
    expect(ids(await service.add("p-alice", ALICE))).toEqual(["p-alice"]);
    expect(rows).toHaveLength(1);

    // 普通租户加他人租户照片 → 403
    await expect(service.add("p-bob", ALICE)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.add("p-bob", ALICE)).rejects.toThrow(
      "只能把自己租户的照片加入精选",
    );

    // 超管可加任意租户照片，追加到末尾
    expect(ids(await service.add("p-bob", SUPER))).toEqual([
      "p-alice",
      "p-bob",
    ]);
    expect(ids(await service.add("p-main", SUPER))).toEqual([
      "p-alice",
      "p-bob",
      "p-main",
    ]);
    expect(rows.map((row) => row.sortOrder)).toEqual([0, 1, 2]);

    // 照片不存在 → 404
    await expect(service.add("p-missing", SUPER)).rejects.toThrow(
      NotFoundException,
    );
  });
});
