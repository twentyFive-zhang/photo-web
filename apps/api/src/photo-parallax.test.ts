import { describe, expect, test } from "bun:test";
import { updatePhotoInputSchema } from "@photo/shared";
import { AlbumService } from "./album/album.service.js";
import { FeaturedService } from "./featured/featured.service.js";
import { PhotoService } from "./photo/photo.service.js";

/** 照片视差参数（JIANGLIUER-528 M3）：schema 范围校验 + 各 service 的列映射。 */

interface PhotoRow {
  id: string;
  publicId: string;
  title: string | null;
  caption: string | null;
  originalKey: string;
  sha256: string;
  width: number;
  height: number;
  exif: unknown;
  parallaxStrength: number | null;
  parallaxFocusDepth: number | null;
  createdAt: Date;
  updatedAt: Date;
  renditions: unknown[];
  depth: null;
  tags: unknown[];
  memberships: unknown[];
}

function makePhotoRow(overrides: Partial<PhotoRow> = {}): PhotoRow {
  return {
    id: "photo-1",
    publicId: "pub-1",
    title: null,
    caption: null,
    originalKey: "photos/pub-1/original.jpg",
    sha256: "sha-1",
    width: 1600,
    height: 1067,
    exif: null,
    parallaxStrength: null,
    parallaxFocusDepth: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    renditions: [],
    depth: null,
    tags: [],
    memberships: [],
    ...overrides,
  };
}

interface PhotoUpdateArgs {
  where: { id: string };
  data: Record<string, unknown>;
  include: unknown;
}

function makePhotoService() {
  const updates: PhotoUpdateArgs[] = [];
  const rows = new Map<string, PhotoRow>([["photo-1", makePhotoRow()]]);
  const prisma = {
    photo: {
      findUnique: async (args: { where: { id: string } }) =>
        rows.get(args.where.id) ?? null,
      update: async (args: PhotoUpdateArgs) => {
        updates.push(args);
        const current =
          rows.get(args.where.id) ?? makePhotoRow({ id: args.where.id });
        const next = makePhotoRow({
          ...current,
          ...(args.data as Partial<PhotoRow>),
        });
        rows.set(next.id, next);
        return next;
      },
    },
  };
  const service = new PhotoService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, updates, rows };
}

describe("updatePhotoInputSchema parallax 校验", () => {
  test("边界值接受：strength 0 / 0.3，focusDepth 0 / 0.5 / 1", () => {
    expect(
      updatePhotoInputSchema.safeParse({
        parallax: { strength: 0, focusDepth: 0 },
      }).success,
    ).toBe(true);
    expect(
      updatePhotoInputSchema.safeParse({
        parallax: { strength: 0.3, focusDepth: 0.5 },
      }).success,
    ).toBe(true);
    expect(
      updatePhotoInputSchema.safeParse({
        parallax: { strength: 0, focusDepth: 1 },
      }).success,
    ).toBe(true);
  });

  test("undefined / null / 单键 / 键值 null 语义均接受", () => {
    expect(updatePhotoInputSchema.parse({}).parallax).toBeUndefined();
    expect(
      updatePhotoInputSchema.parse({ parallax: null }).parallax,
    ).toBeNull();
    expect(
      updatePhotoInputSchema.parse({
        parallax: { strength: null, focusDepth: null },
      }).parallax,
    ).toEqual({ strength: null, focusDepth: null });
    expect(
      updatePhotoInputSchema.parse({ parallax: { strength: 0.1 } }).parallax,
    ).toEqual({ strength: 0.1 });
  });

  test("超界拒绝：strength 0.5 / -0.01，focusDepth 1.01 / -0.01", () => {
    const strengthHigh = updatePhotoInputSchema.safeParse({
      parallax: { strength: 0.5 },
    });
    expect(strengthHigh.success).toBe(false);
    if (!strengthHigh.success) {
      expect(strengthHigh.error.issues[0]?.message).toBe("strength 范围 0–0.3");
    }

    expect(
      updatePhotoInputSchema.safeParse({ parallax: { strength: -0.01 } })
        .success,
    ).toBe(false);

    const focusHigh = updatePhotoInputSchema.safeParse({
      parallax: { focusDepth: 1.01 },
    });
    expect(focusHigh.success).toBe(false);
    if (!focusHigh.success) {
      expect(focusHigh.error.issues[0]?.message).toBe("focusDepth 范围 0–1");
    }

    expect(
      updatePhotoInputSchema.safeParse({ parallax: { focusDepth: -0.01 } })
        .success,
    ).toBe(false);
  });
});

describe("PhotoService.update parallax 列映射", () => {
  test("parallax: null → 两列都写 null", async () => {
    const { service, updates } = makePhotoService();

    const photo = await service.update("photo-1", { parallax: null });

    expect(updates[0].data).toEqual({
      parallaxStrength: null,
      parallaxFocusDepth: null,
    });
    expect(photo.parallax).toEqual({ strength: null, focusDepth: null });
  });

  test("对象单键：只写给出的键（strength）", async () => {
    const { service, updates } = makePhotoService();

    const photo = await service.update("photo-1", {
      parallax: { strength: 0.12 },
    });

    expect(updates[0].data).toStrictEqual({ parallaxStrength: 0.12 });
    expect("parallaxFocusDepth" in updates[0].data).toBe(false);
    expect(photo.parallax).toEqual({ strength: 0.12, focusDepth: null });
  });

  test("对象单键值为 null：写该项 null（focusDepth）", async () => {
    const { service, updates } = makePhotoService();

    const photo = await service.update("photo-1", {
      parallax: { focusDepth: null },
    });

    expect(updates[0].data).toStrictEqual({ parallaxFocusDepth: null });
    expect("parallaxStrength" in updates[0].data).toBe(false);
    expect(photo.parallax).toEqual({ strength: null, focusDepth: null });
  });

  test("对象双键：两列都写入", async () => {
    const { service, updates } = makePhotoService();

    const photo = await service.update("photo-1", {
      parallax: { strength: 0.2, focusDepth: 0.7 },
    });

    expect(updates[0].data).toStrictEqual({
      parallaxStrength: 0.2,
      parallaxFocusDepth: 0.7,
    });
    expect(photo.parallax).toEqual({ strength: 0.2, focusDepth: 0.7 });
  });

  test("falsy 边界：strength 0 / focusDepth 0 两列都写入 0", async () => {
    const { service, updates } = makePhotoService();

    const photo = await service.update("photo-1", {
      parallax: { strength: 0, focusDepth: 0 },
    });

    expect(updates[0].data).toStrictEqual({
      parallaxStrength: 0,
      parallaxFocusDepth: 0,
    });
    expect(photo.parallax).toEqual({ strength: 0, focusDepth: 0 });
  });

  test("省略 parallax：不写视差列，既有值保留", async () => {
    const { service, updates, rows } = makePhotoService();
    rows.set(
      "photo-1",
      makePhotoRow({ parallaxStrength: 0.1, parallaxFocusDepth: 0.8 }),
    );

    const photo = await service.update("photo-1", { title: "新标题" });

    expect(updates[0].data).toStrictEqual({ title: "新标题" });
    expect("parallaxStrength" in updates[0].data).toBe(false);
    expect("parallaxFocusDepth" in updates[0].data).toBe(false);
    expect(photo.parallax).toEqual({ strength: 0.1, focusDepth: 0.8 });
  });

  test("get 输出恒带 parallax 对象", async () => {
    const { service, rows } = makePhotoService();
    rows.set(
      "photo-1",
      makePhotoRow({ parallaxStrength: 0.25, parallaxFocusDepth: 0.75 }),
    );

    const photo = await service.get("photo-1");

    expect(photo.parallax).toEqual({ strength: 0.25, focusDepth: 0.75 });
  });
});

describe("AlbumService / FeaturedService 输出 parallax", () => {
  test("toPublicAlbum（经 getPublic）：每张照片含 parallax 且恒为对象", async () => {
    const albumRow = {
      publicId: "album-1",
      title: "测试专辑",
      description: null,
      publishedAt: new Date("2026-01-01T00:00:00.000Z"),
      members: [
        {
          sortOrder: 0,
          photo: {
            ...makePhotoRow({
              parallaxStrength: 0.15,
              parallaxFocusDepth: 0.4,
            }),
            renditions: [
              {
                variant: "DISPLAY",
                format: "WEBP",
                width: 1600,
                height: 1067,
                bytes: 100,
                key: "photos/pub-1/display.webp",
              },
            ],
            depth: { status: "READY", key: "photos/pub-1/depth.png" },
            tags: [],
          },
        },
        {
          sortOrder: 1,
          photo: {
            ...makePhotoRow({
              id: "photo-2",
              publicId: "pub-2",
              parallaxStrength: null,
              parallaxFocusDepth: null,
            }),
            renditions: [],
            depth: null,
            tags: [],
          },
        },
      ],
    };
    const prisma = { album: { findUnique: async () => albumRow } };
    const storage = {
      publicUrl: (key: string) => `https://cdn.example/${key}`,
    };
    const service = new AlbumService(prisma as never, storage as never);

    const album = await service.getPublic("album-1");

    expect(album.photos[0].parallax).toEqual({
      strength: 0.15,
      focusDepth: 0.4,
    });
    expect(album.photos[0].depthUrl).toBe(
      "https://cdn.example/photos/pub-1/depth.png",
    );
    expect(album.photos[1].parallax).toEqual({
      strength: null,
      focusDepth: null,
    });
  });

  test("后台 getPhotos 行映射含 parallax", async () => {
    const prisma = {
      album: {
        findUnique: async () => ({ id: "album-1", publishedAt: null }),
      },
      albumPhoto: {
        findMany: async () => [
          {
            sortOrder: 3,
            photo: {
              ...makePhotoRow({
                parallaxStrength: 0.1,
                parallaxFocusDepth: 0.9,
              }),
              renditions: [],
              depth: null,
              tags: [],
              memberships: [],
            },
          },
        ],
      },
    };
    const service = new AlbumService(prisma as never, {} as never);

    const rows = await service.getPhotos("album-1");

    expect(rows).toHaveLength(1);
    expect(rows[0].sortOrder).toBe(3);
    expect(rows[0].parallax).toEqual({ strength: 0.1, focusDepth: 0.9 });
  });

  test("featured listPublic 输出含 parallax", async () => {
    const prisma = {
      featuredPhoto: {
        findMany: async () => [
          {
            sortOrder: 0,
            photo: {
              ...makePhotoRow({
                parallaxStrength: 0.22,
                parallaxFocusDepth: 0.33,
              }),
              renditions: [],
              depth: null,
              tags: [],
              memberships: [],
            },
          },
        ],
      },
    };
    const storage = {
      publicUrl: (key: string) => `https://cdn.example/${key}`,
    };
    const service = new FeaturedService(prisma as never, storage as never);

    const photos = await service.listPublic();

    expect(photos[0].parallax).toEqual({ strength: 0.22, focusDepth: 0.33 });
  });
});
