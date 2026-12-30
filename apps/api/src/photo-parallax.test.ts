import { describe, expect, test } from "bun:test";
import type { AuthUser } from "@photo/shared";
import {
  batchRebuildDepthInputSchema,
  batchRebuildDepthResultSchema,
  DEFAULT_PARALLAX_PARAMS,
  formatExifLine,
  mergeStoredParallax,
  type PhotoParallax,
  parallaxDepthStatsSchema,
  parallaxQueueStatsSchema,
  parallaxRecentJobSchema,
  parallaxStackBase,
  parallaxStatsSchema,
  parseStoredParallax,
  resolveParallaxLayerPlan,
  resolvePhotoParallax,
  updatePhotoInputSchema,
} from "@photo/shared";
import { Prisma } from "@prisma/client";
import { AlbumService } from "./album/album.service.js";
import { FeaturedService } from "./featured/featured.service.js";
import { toPhotoParallax } from "./parallax/parallax.mapper.js";
import { PhotoService } from "./photo/photo.service.js";

/**
 * 照片视差参数（JIANGLIUER-528 M3.2 / JIANGLIUER-545 M5 / JIANGLIUER-546 叠层）：
 * 15 项 schema 校验、稀疏 JSONB 存储 helpers、resolvePhotoParallax 默认值与各 service 的 JSONB 映射。
 */

const FULL_NULL_PARALLAX: PhotoParallax = {
  strength: null,
  focusDepth: null,
  smoothing: null,
  trigger: null,
  triggerTarget: null,
  idle: null,
  multiplierX: null,
  multiplierY: null,
  zoom: null,
  focusBlur: null,
  focusBlurOn: null,
  disabled: null,
  cutoff: null,
  layer: null,
  layered: null,
};

function fullParallax(values: Partial<PhotoParallax> = {}): PhotoParallax {
  return { ...FULL_NULL_PARALLAX, ...values };
}

const ALL_PARAMS = {
  strength: 0.12,
  focusDepth: 0.63,
  smoothing: 320,
  trigger: "hover gyro",
  triggerTarget: "document",
  idle: "sway",
  multiplierX: -0.75,
  multiplierY: 1.5,
  zoom: "fixed",
  focusBlur: 0.4,
  focusBlurOn: "hover",
  disabled: false,
  cutoff: 0.35,
  layer: "foreground",
  layered: true,
} as const;

interface PhotoRow {
  id: string;
  publicId: string;
  title: string | null;
  caption: string | null;
  originalKey: string;
  sha256: string;
  tenantId: string;
  tenant: { name: string; nickname: string | null };
  width: number;
  height: number;
  exif: unknown;
  parallax: unknown;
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
    tenantId: "tenant-main",
    tenant: { name: "admin", nickname: null },
    width: 1600,
    height: 1067,
    exif: null,
    parallax: null,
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

interface FindUniqueArgs {
  where: { id: string };
  select?: unknown;
  include?: unknown;
}

const TEST_USER: AuthUser = {
  id: "user-1",
  username: "admin",
  nickname: null,
  role: "super_admin",
  mustChangePassword: false,
  tenantId: "tenant-main",
  tenantName: "admin",
};

function makePhotoService() {
  const updates: PhotoUpdateArgs[] = [];
  const findUniqueCalls: FindUniqueArgs[] = [];
  const rows = new Map<string, PhotoRow>([["photo-1", makePhotoRow()]]);
  const prisma = {
    photo: {
      findFirst: async (args: FindUniqueArgs) => {
        return rows.get(args.where.id) ?? null;
      },
      findUnique: async (args: FindUniqueArgs) => {
        findUniqueCalls.push(args);
        return rows.get(args.where.id) ?? null;
      },
      update: async (args: PhotoUpdateArgs) => {
        updates.push(args);
        const current =
          rows.get(args.where.id) ?? makePhotoRow({ id: args.where.id });
        const data = args.data;
        // 模拟 DB：Prisma.DbNull / JsonNull 落库为 SQL NULL
        const nextParallax =
          data.parallax === Prisma.DbNull || data.parallax === Prisma.JsonNull
            ? null
            : "parallax" in data
              ? data.parallax
              : current.parallax;
        const next = makePhotoRow({
          ...current,
          ...(data as Partial<PhotoRow>),
          parallax: nextParallax,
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
  return { service, updates, rows, findUniqueCalls };
}

describe("updatePhotoInputSchema parallax 校验", () => {
  test("15 键边界值全部接受", () => {
    expect(
      updatePhotoInputSchema.safeParse({
        parallax: {
          strength: 0,
          focusDepth: 0,
          smoothing: 0,
          trigger: "auto",
          triggerTarget: "self",
          idle: "none",
          multiplierX: -2,
          multiplierY: -2,
          zoom: "none",
          focusBlur: 0,
          focusBlurOn: "hover",
          disabled: false,
          cutoff: 0,
          layer: "image",
          layered: false,
        },
      }).success,
    ).toBe(true);
    expect(
      updatePhotoInputSchema.safeParse({
        parallax: {
          strength: 0.3,
          focusDepth: 1,
          smoothing: 800,
          trigger: "hover gyro scroll",
          triggerTarget: "document",
          idle: "sway",
          multiplierX: 2,
          multiplierY: 2,
          zoom: "fixed",
          focusBlur: 1,
          focusBlurOn: "always",
          disabled: true,
          cutoff: 1,
          layer: "background",
          layered: true,
        },
      }).success,
    ).toBe(true);
  });

  test("trigger 接受 auto 或规范顺序组合，拒绝乱序/重复/空串/未知词", () => {
    for (const trigger of [
      "auto",
      "hover",
      "gyro",
      "scroll",
      "hover gyro",
      "hover scroll",
      "gyro scroll",
      "hover gyro scroll",
    ]) {
      expect(
        updatePhotoInputSchema.safeParse({ parallax: { trigger } }).success,
      ).toBe(true);
    }
    for (const trigger of [
      "",
      "hover  gyro",
      "gyro hover",
      "scroll gyro",
      "hover hover",
      "auto hover",
      "manual",
      "both",
      "self-hover",
      "HOVER",
    ]) {
      expect(
        updatePhotoInputSchema.safeParse({ parallax: { trigger } }).success,
      ).toBe(false);
    }
  });

  test("枚举 / 布尔值拒绝非法取值", () => {
    expect(
      updatePhotoInputSchema.safeParse({
        parallax: { triggerTarget: "page" },
      }).success,
    ).toBe(false);
    expect(
      updatePhotoInputSchema.safeParse({ parallax: { idle: "auto" } }).success,
    ).toBe(false);
    expect(
      updatePhotoInputSchema.safeParse({ parallax: { zoom: "fit" } }).success,
    ).toBe(false);
    expect(
      updatePhotoInputSchema.safeParse({ parallax: { focusBlurOn: "never" } })
        .success,
    ).toBe(false);
    expect(
      updatePhotoInputSchema.safeParse({ parallax: { disabled: "true" } })
        .success,
    ).toBe(false);
  });

  test("cutoff 接受 0–1 边界（含 null），越界拒绝并带范围消息", () => {
    for (const cutoff of [0, 0.6, 1, null]) {
      expect(
        updatePhotoInputSchema.safeParse({ parallax: { cutoff } }).success,
      ).toBe(true);
    }
    for (const cutoff of [-0.01, 1.01, 2]) {
      const result = updatePhotoInputSchema.safeParse({
        parallax: { cutoff },
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toBe("cutoff 范围 0–1");
      }
    }
  });

  test("layer 仅接受 image/foreground/flat/background 或 null，非法枚举拒绝", () => {
    for (const layer of ["image", "foreground", "flat", "background", null]) {
      expect(
        updatePhotoInputSchema.safeParse({ parallax: { layer } }).success,
      ).toBe(true);
    }
    for (const layer of ["mask", "IMAGE", "", "foreground background", 1]) {
      expect(
        updatePhotoInputSchema.safeParse({ parallax: { layer } }).success,
      ).toBe(false);
    }
  });

  test("layered 仅接受布尔值或 null，非布尔拒绝", () => {
    for (const layered of [true, false, null]) {
      expect(
        updatePhotoInputSchema.safeParse({ parallax: { layered } }).success,
      ).toBe(true);
    }
    for (const layered of ["true", 1, 0, "on"]) {
      expect(
        updatePhotoInputSchema.safeParse({ parallax: { layered } }).success,
      ).toBe(false);
    }
  });

  test("undefined / null / 单键 / 键值 null 语义均接受", () => {
    expect(updatePhotoInputSchema.parse({}).parallax).toBeUndefined();
    expect(
      updatePhotoInputSchema.parse({ parallax: null }).parallax,
    ).toBeNull();
    expect(
      updatePhotoInputSchema.parse({
        parallax: { strength: null, idle: null, disabled: null },
      }).parallax,
    ).toEqual({ strength: null, idle: null, disabled: null });
    expect(
      updatePhotoInputSchema.parse({ parallax: { strength: 0.1 } }).parallax,
    ).toEqual({ strength: 0.1 });
    expect(
      updatePhotoInputSchema.parse({ parallax: ALL_PARAMS }).parallax,
    ).toEqual(ALL_PARAMS);
  });

  test("超界拒绝并带范围消息", () => {
    const cases: {
      patch: Record<string, number>;
      message: string;
    }[] = [
      { patch: { strength: 0.5 }, message: "strength 范围 0–0.3" },
      { patch: { strength: -0.01 }, message: "strength 范围 0–0.3" },
      { patch: { focusDepth: 1.01 }, message: "focusDepth 范围 0–1" },
      { patch: { focusDepth: -0.01 }, message: "focusDepth 范围 0–1" },
      { patch: { smoothing: 801 }, message: "smoothing 范围 0–800" },
      { patch: { smoothing: -10 }, message: "smoothing 范围 0–800" },
      { patch: { multiplierX: 2.01 }, message: "multiplierX 范围 -2–2" },
      { patch: { multiplierX: -2.01 }, message: "multiplierX 范围 -2–2" },
      { patch: { multiplierY: 2.01 }, message: "multiplierY 范围 -2–2" },
      { patch: { multiplierY: -2.01 }, message: "multiplierY 范围 -2–2" },
      { patch: { focusBlur: 1.01 }, message: "focusBlur 范围 0–1" },
      { patch: { focusBlur: -0.01 }, message: "focusBlur 范围 0–1" },
      { patch: { cutoff: 1.01 }, message: "cutoff 范围 0–1" },
      { patch: { cutoff: -0.01 }, message: "cutoff 范围 0–1" },
    ];
    for (const { patch, message } of cases) {
      const result = updatePhotoInputSchema.safeParse({ parallax: patch });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toBe(message);
      }
    }
  });
});

describe("parseStoredParallax / mergeStoredParallax", () => {
  test("parseStoredParallax：非对象或全部键非法 → {}", () => {
    for (const value of [null, undefined, 42, "oops", true, []]) {
      expect(parseStoredParallax(value)).toEqual({});
    }
    expect(parseStoredParallax({})).toEqual({});
    expect(parseStoredParallax({ strength: 99 })).toEqual({});
    expect(parseStoredParallax({ idle: "auto" })).toEqual({});
    expect(parseStoredParallax({ strength: "0.1" })).toEqual({});
  });

  test("parseStoredParallax：逐键校验，混合合法与越界/非法键只保留合法键", () => {
    expect(
      parseStoredParallax({
        strength: 0.4,
        focusDepth: 0.83,
        idle: "auto",
        smoothing: 320,
        trigger: "gyro hover",
        extra: "ignored",
      }),
    ).toEqual({ focusDepth: 0.83, smoothing: 320 });
    expect(
      parseStoredParallax({
        strength: 0.4,
        disabled: false,
        zoom: "fit",
        multiplierX: -2.5,
      }),
    ).toEqual({ disabled: false });
  });

  test("parseStoredParallax：稀疏对象按原样返回（含 0/false），未知键剥离", () => {
    expect(parseStoredParallax({ strength: 0.215, focusDepth: 0.83 })).toEqual({
      strength: 0.215,
      focusDepth: 0.83,
    });
    expect(
      parseStoredParallax({
        disabled: false,
        multiplierX: 0,
        focusBlur: 0,
        extra: "ignored",
      }),
    ).toEqual({ disabled: false, multiplierX: 0, focusBlur: 0 });
  });

  test("parseStoredParallax：cutoff/layer 合法保留，越界/非法枚举丢弃", () => {
    expect(
      parseStoredParallax({ cutoff: 0, layer: "foreground", strength: 0.2 }),
    ).toEqual({ cutoff: 0, layer: "foreground", strength: 0.2 });
    expect(parseStoredParallax({ cutoff: 1, layer: "background" })).toEqual({
      cutoff: 1,
      layer: "background",
    });
    expect(parseStoredParallax({ cutoff: 1.2, layer: "mask" })).toEqual({});
    expect(
      parseStoredParallax({
        cutoff: -0.1,
        layer: "foreground",
        strength: 0.4,
      }),
    ).toEqual({ layer: "foreground" });
  });

  test("parseStoredParallax：layered 布尔值保留（含 false），非布尔丢弃", () => {
    expect(parseStoredParallax({ layered: true, layer: "background" })).toEqual(
      { layered: true, layer: "background" },
    );
    expect(parseStoredParallax({ layered: false })).toEqual({
      layered: false,
    });
    expect(parseStoredParallax({ layered: "true" })).toEqual({});
  });

  test("mergeStoredParallax：patch null → null（全部恢复默认）", () => {
    expect(
      mergeStoredParallax({ strength: 0.1, idle: "sway" }, null),
    ).toBeNull();
    expect(mergeStoredParallax(null, null)).toBeNull();
  });

  test("mergeStoredParallax：undefined 跳过 / null 删除 / 值写入", () => {
    expect(
      mergeStoredParallax(
        { strength: 0.1, focusDepth: 0.8 },
        { strength: null, idle: "sway" },
      ),
    ).toEqual({ focusDepth: 0.8, idle: "sway" });

    expect(
      mergeStoredParallax(
        { strength: 0.1 },
        { strength: undefined, idle: "none" },
      ),
    ).toEqual({ strength: 0.1, idle: "none" });

    expect(
      mergeStoredParallax({ strength: 0.1 }, { strength: null }),
    ).toBeNull();
  });

  test("mergeStoredParallax：写入 0 / false 等 falsy 值", () => {
    expect(
      mergeStoredParallax(null, {
        strength: 0,
        disabled: false,
        multiplierX: 0,
        focusBlur: 0,
      }),
    ).toEqual({ strength: 0, disabled: false, multiplierX: 0, focusBlur: 0 });
  });

  test("mergeStoredParallax：非法 current 视为空，空结果 → null", () => {
    expect(mergeStoredParallax("bad", { idle: "none" })).toEqual({
      idle: "none",
    });
    expect(mergeStoredParallax({ strength: 0.1 }, {})).toEqual({
      strength: 0.1,
    });
    expect(mergeStoredParallax(null, {})).toBeNull();
  });

  test("mergeStoredParallax：current 含非法键时仅基于合法键部分合并", () => {
    expect(
      mergeStoredParallax(
        { strength: 0.4, focusDepth: 0.8, idle: "auto", extra: "x" },
        { smoothing: 300 },
      ),
    ).toEqual({ focusDepth: 0.8, smoothing: 300 });
    expect(
      mergeStoredParallax(
        { strength: 0.4, focusDepth: 0.8, idle: "auto" },
        { focusDepth: null },
      ),
    ).toBeNull();
    expect(
      mergeStoredParallax(
        { strength: 0.4, focusDepth: 0.8 },
        { idle: "sway", focusDepth: null },
      ),
    ).toEqual({ idle: "sway" });
  });
});

describe("resolvePhotoParallax", () => {
  test("无参数 / null → DEFAULT_PARALLAX_PARAMS（idle 默认 sway）", () => {
    expect(resolvePhotoParallax()).toEqual(DEFAULT_PARALLAX_PARAMS);
    expect(resolvePhotoParallax(null)).toEqual(DEFAULT_PARALLAX_PARAMS);
    expect(DEFAULT_PARALLAX_PARAMS).toEqual({
      strength: 0.03,
      focusDepth: 0.5,
      smoothing: 150,
      trigger: "auto",
      triggerTarget: "self",
      idle: "sway",
      multiplierX: 1,
      multiplierY: 1,
      zoom: "auto",
      focusBlur: 0,
      focusBlurOn: "always",
      disabled: false,
      cutoff: 0.6,
      layer: "image",
      layered: false,
    });
    expect(Object.keys(DEFAULT_PARALLAX_PARAMS)).toHaveLength(15);
  });

  test("旧存储缺 cutoff/layer/layered：parseStoredParallax 后 resolve 回落默认 0.6 / image / false", () => {
    const legacy = parseStoredParallax({ strength: 0.1, idle: "none" });
    expect(resolvePhotoParallax(legacy)).toEqual({
      ...DEFAULT_PARALLAX_PARAMS,
      strength: 0.1,
      idle: "none",
    });
    expect(
      resolvePhotoParallax({ cutoff: null, layer: null, layered: null }),
    ).toEqual(DEFAULT_PARALLAX_PARAMS);
  });

  test("逐键 ?? 合并：null 走默认，显式值覆盖", () => {
    expect(
      resolvePhotoParallax({
        ...fullParallax(),
        idle: "none",
        smoothing: 300,
        cutoff: 0.3,
        layer: "flat",
        layered: true,
      }),
    ).toEqual({
      ...DEFAULT_PARALLAX_PARAMS,
      idle: "none",
      smoothing: 300,
      cutoff: 0.3,
      layer: "flat",
      layered: true,
    });
    expect(resolvePhotoParallax({ idle: null })).toEqual(
      DEFAULT_PARALLAX_PARAMS,
    );
  });

  test("0 / false 是合法值，不能回退默认", () => {
    const resolved = resolvePhotoParallax({
      strength: 0,
      focusDepth: 0,
      smoothing: 0,
      multiplierX: 0,
      multiplierY: 0,
      focusBlur: 0,
      disabled: false,
      cutoff: 0,
      trigger: "hover gyro",
      idle: "none",
      layer: "foreground",
    });
    expect(resolved).toEqual({
      ...DEFAULT_PARALLAX_PARAMS,
      strength: 0,
      focusDepth: 0,
      smoothing: 0,
      multiplierX: 0,
      multiplierY: 0,
      focusBlur: 0,
      disabled: false,
      cutoff: 0,
      trigger: "hover gyro",
      idle: "none",
      layer: "foreground",
    });
    expect(resolved.disabled).toBe(false);
    expect(resolved.focusBlur).toBe(0);
    expect(resolved.cutoff).toBe(0);
  });
});

describe("toPhotoParallax", () => {
  test("15 键全输出：stored 缺省 → 全 null", () => {
    expect(toPhotoParallax({ parallax: null })).toEqual(FULL_NULL_PARALLAX);
    expect(Object.keys(toPhotoParallax({ parallax: null }))).toHaveLength(15);
  });

  test("稀疏 JSONB 映射到对应键，其余 null（VXEfni 旧值保留）", () => {
    expect(
      toPhotoParallax({ parallax: { strength: 0.215, focusDepth: 0.83 } }),
    ).toEqual(fullParallax({ strength: 0.215, focusDepth: 0.83 }));
  });

  test("0 / false 等 falsy 值保留", () => {
    expect(
      toPhotoParallax({
        parallax: {
          strength: 0,
          smoothing: 0,
          multiplierX: 0,
          focusBlur: 0,
          disabled: false,
        },
      }),
    ).toEqual(
      fullParallax({
        strength: 0,
        smoothing: 0,
        multiplierX: 0,
        focusBlur: 0,
        disabled: false,
      }),
    );
  });

  test("全 15 键读写", () => {
    expect(toPhotoParallax({ parallax: ALL_PARAMS })).toEqual(ALL_PARAMS);
  });

  test("cutoff / layer / layered 映射：0 / false 值保留，非法存储回退 null", () => {
    expect(
      toPhotoParallax({
        parallax: { cutoff: 0, layer: "background", strength: 0.2 },
      }),
    ).toEqual(fullParallax({ cutoff: 0, layer: "background", strength: 0.2 }));
    expect(
      toPhotoParallax({ parallax: { cutoff: 1.5, layer: "mask" } }),
    ).toEqual(FULL_NULL_PARALLAX);
    expect(
      toPhotoParallax({
        parallax: { layered: false, layer: "flat" },
      }),
    ).toEqual(fullParallax({ layered: false, layer: "flat" }));
    expect(toPhotoParallax({ parallax: { layered: "yes" } })).toEqual(
      FULL_NULL_PARALLAX,
    );
  });

  test("非法存储（非对象 / 越界 / 非法枚举）回退全 null", () => {
    expect(toPhotoParallax({ parallax: "oops" })).toEqual(FULL_NULL_PARALLAX);
    expect(toPhotoParallax({ parallax: [] })).toEqual(FULL_NULL_PARALLAX);
    expect(toPhotoParallax({ parallax: { strength: 99 } })).toEqual(
      FULL_NULL_PARALLAX,
    );
    expect(toPhotoParallax({ parallax: { idle: "auto" } })).toEqual(
      FULL_NULL_PARALLAX,
    );
    expect(toPhotoParallax({ parallax: { cutoff: -0.01 } })).toEqual(
      FULL_NULL_PARALLAX,
    );
    expect(toPhotoParallax({ parallax: { layer: "IMAGE" } })).toEqual(
      FULL_NULL_PARALLAX,
    );
  });

  test("混合合法与非法存储键：合法键保留，非法键回退 null", () => {
    expect(
      toPhotoParallax({ parallax: { strength: 99, focusDepth: 0.8 } }),
    ).toEqual(fullParallax({ focusDepth: 0.8 }));
    expect(
      toPhotoParallax({
        parallax: { strength: 0.2, idle: "auto", disabled: false },
      }),
    ).toEqual(fullParallax({ strength: 0.2, disabled: false }));
    expect(
      toPhotoParallax({
        parallax: { cutoff: 2, layer: "flat", strength: 0.2 },
      }),
    ).toEqual(fullParallax({ layer: "flat", strength: 0.2 }));
  });
});

describe("PhotoService.update parallax JSONB 映射", () => {
  test("parallax: null → 写 DbNull（全部恢复默认）", async () => {
    const { service, updates, rows } = makePhotoService();
    rows.set(
      "photo-1",
      makePhotoRow({ parallax: { strength: 0.1, idle: "none" } }),
    );

    const photo = await service.update(TEST_USER, "photo-1", {
      parallax: null,
    });

    expect(updates[0].data.parallax).toBe(Prisma.DbNull);
    expect(Object.keys(updates[0].data)).toEqual(["parallax"]);
    expect(photo.parallax).toEqual(FULL_NULL_PARALLAX);
  });

  test("对象单键：查当前值合并后写整块 JSONB", async () => {
    const { service, updates, findUniqueCalls } = makePhotoService();

    const photo = await service.update(TEST_USER, "photo-1", {
      parallax: { strength: 0.12 },
    });

    expect(updates[0].data).toStrictEqual({ parallax: { strength: 0.12 } });
    expect(findUniqueCalls).toHaveLength(1);
    expect(findUniqueCalls[0]?.select).toEqual({ parallax: true });
    expect(photo.parallax).toEqual(fullParallax({ strength: 0.12 }));
  });

  test("键值 null 删除该键，其余保留", async () => {
    const { service, updates, rows } = makePhotoService();
    rows.set(
      "photo-1",
      makePhotoRow({ parallax: { strength: 0.1, focusDepth: 0.8 } }),
    );

    const photo = await service.update(TEST_USER, "photo-1", {
      parallax: { focusDepth: null },
    });

    expect(updates[0].data).toStrictEqual({ parallax: { strength: 0.1 } });
    expect(photo.parallax).toEqual(fullParallax({ strength: 0.1 }));
  });

  test("新增键与既有键合并（idle / disabled）", async () => {
    const { service, updates, rows } = makePhotoService();
    rows.set("photo-1", makePhotoRow({ parallax: { strength: 0.1 } }));

    const photo = await service.update(TEST_USER, "photo-1", {
      parallax: { idle: "sway", disabled: true },
    });

    expect(updates[0].data).toStrictEqual({
      parallax: { strength: 0.1, idle: "sway", disabled: true },
    });
    expect(photo.parallax).toEqual(
      fullParallax({ strength: 0.1, idle: "sway", disabled: true }),
    );
  });

  test("删空所有键 → 写 DbNull", async () => {
    const { service, updates, rows } = makePhotoService();
    rows.set("photo-1", makePhotoRow({ parallax: { strength: 0.1 } }));

    const photo = await service.update(TEST_USER, "photo-1", {
      parallax: { strength: null },
    });

    expect(updates[0].data.parallax).toBe(Prisma.DbNull);
    expect(Object.keys(updates[0].data)).toEqual(["parallax"]);
    expect(photo.parallax).toEqual(FULL_NULL_PARALLAX);
  });

  test("对象双键：合并写入", async () => {
    const { service, updates } = makePhotoService();

    const photo = await service.update(TEST_USER, "photo-1", {
      parallax: { strength: 0.2, focusDepth: 0.7 },
    });

    expect(updates[0].data).toStrictEqual({
      parallax: { strength: 0.2, focusDepth: 0.7 },
    });
    expect(photo.parallax).toEqual(
      fullParallax({ strength: 0.2, focusDepth: 0.7 }),
    );
  });

  test("falsy 边界：strength 0 / disabled false / multiplierX 0 写入且保留", async () => {
    const { service, updates } = makePhotoService();

    const photo = await service.update(TEST_USER, "photo-1", {
      parallax: { strength: 0, disabled: false, multiplierX: 0 },
    });

    expect(updates[0].data).toStrictEqual({
      parallax: { strength: 0, disabled: false, multiplierX: 0 },
    });
    expect(photo.parallax).toEqual(
      fullParallax({ strength: 0, disabled: false, multiplierX: 0 }),
    );
  });

  test("cutoff / layer 写入：0 值保留，旧存储缺省其余键输出 null", async () => {
    const { service, updates, rows } = makePhotoService();
    rows.set("photo-1", makePhotoRow({ parallax: { strength: 0.1 } }));

    const photo = await service.update(TEST_USER, "photo-1", {
      parallax: { cutoff: 0, layer: "foreground" },
    });

    expect(updates[0].data).toStrictEqual({
      parallax: { strength: 0.1, cutoff: 0, layer: "foreground" },
    });
    expect(photo.parallax).toEqual(
      fullParallax({ strength: 0.1, cutoff: 0, layer: "foreground" }),
    );
  });

  test("省略 parallax：不写 parallax，也不额外查询，既有值保留", async () => {
    const { service, updates, rows, findUniqueCalls } = makePhotoService();
    rows.set(
      "photo-1",
      makePhotoRow({ parallax: { strength: 0.1, focusDepth: 0.8 } }),
    );

    const photo = await service.update(TEST_USER, "photo-1", {
      title: "新标题",
    });

    expect(updates[0].data).toStrictEqual({ title: "新标题" });
    expect("parallax" in updates[0].data).toBe(false);
    expect(findUniqueCalls).toHaveLength(0);
    expect(photo.parallax).toEqual(
      fullParallax({ strength: 0.1, focusDepth: 0.8 }),
    );
  });

  test("对象分支照片不存在 → NotFoundException", async () => {
    const { service, updates } = makePhotoService();

    await expect(
      service.update(TEST_USER, "missing-photo", {
        parallax: { idle: "sway" },
      }),
    ).rejects.toThrow("照片不存在");
    expect(updates).toHaveLength(0);
  });

  test("get 输出恒带 15 键 parallax 对象", async () => {
    const { service, rows } = makePhotoService();
    rows.set(
      "photo-1",
      makePhotoRow({ parallax: { strength: 0.25, focusDepth: 0.75 } }),
    );

    const photo = await service.get(TEST_USER, "photo-1");

    expect(photo.parallax).toEqual(
      fullParallax({ strength: 0.25, focusDepth: 0.75 }),
    );
    expect(Object.keys(photo.parallax)).toHaveLength(15);
  });
});

describe("AlbumService / FeaturedService 输出 parallax", () => {
  test("toPublicAlbum（经 getPublic）：每张照片含 parallax 且恒为 15 键对象", async () => {
    const albumRow = {
      publicId: "album-1",
      tenant: { name: "admin", nickname: null },
      title: "测试专辑",
      description: null,
      publishedAt: new Date("2026-01-01T00:00:00.000Z"),
      members: [
        {
          sortOrder: 0,
          photo: {
            ...makePhotoRow({
              parallax: { strength: 0.15, focusDepth: 0.4 },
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
              parallax: null,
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

    expect(album.photos[0].parallax).toEqual(
      fullParallax({ strength: 0.15, focusDepth: 0.4 }),
    );
    expect(Object.keys(album.photos[0].parallax)).toHaveLength(15);
    expect(album.photos[0].depthUrl).toBe(
      "https://cdn.example/photos/pub-1/depth.png",
    );
    expect(album.photos[1].parallax).toEqual(FULL_NULL_PARALLAX);
    expect(Object.keys(album.photos[1].parallax)).toHaveLength(15);
  });

  test("后台 getPhotos 行映射含 parallax", async () => {
    const prisma = {
      album: {
        findFirst: async () => ({
          id: "album-1",
          tenantId: "tenant-main",
          publishedAt: null,
        }),
      },
      albumPhoto: {
        findMany: async () => [
          {
            sortOrder: 3,
            photo: {
              ...makePhotoRow({
                parallax: { strength: 0.1, focusDepth: 0.9 },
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

    const rows = await service.getPhotos(TEST_USER, "album-1");

    expect(rows).toHaveLength(1);
    expect(rows[0].sortOrder).toBe(3);
    expect(rows[0].parallax).toEqual(
      fullParallax({ strength: 0.1, focusDepth: 0.9 }),
    );
  });

  test("featured listPublic 输出含 parallax", async () => {
    const prisma = {
      featuredPhoto: {
        findMany: async () => [
          {
            sortOrder: 0,
            photo: {
              ...makePhotoRow({
                parallax: { strength: 0.22, focusDepth: 0.33 },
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

    expect(photos[0].parallax).toEqual(
      fullParallax({ strength: 0.22, focusDepth: 0.33 }),
    );
  });
});

describe("锁屏叠层 helpers（parallaxStackBase / resolveParallaxLayerPlan）", () => {
  test("parallaxStackBase：仅 flat 保留，其余归一 background", () => {
    expect(parallaxStackBase("flat")).toBe("flat");
    expect(parallaxStackBase("background")).toBe("background");
    expect(parallaxStackBase("image")).toBe("background");
    expect(parallaxStackBase("foreground")).toBe("background");
    expect(parallaxStackBase(null)).toBe("background");
    expect(parallaxStackBase(undefined)).toBe("background");
  });

  test("layered 开启且 WebGPU 确认 → 叠层（底层 background/flat）", () => {
    expect(
      resolveParallaxLayerPlan(
        { layered: true, layer: "background" },
        { activeRenderer: "webgpu", webgpuConfirmed: true },
      ),
    ).toEqual({ mode: "stack", base: "background" });
    expect(
      resolveParallaxLayerPlan(
        { layered: true, layer: "flat" },
        { webgpuConfirmed: true },
      ),
    ).toEqual({ mode: "stack", base: "flat" });
    expect(
      resolveParallaxLayerPlan(
        { layered: true, layer: "foreground" },
        { webgpuConfirmed: true },
      ),
    ).toEqual({ mode: "stack", base: "background" });
  });

  test("layered 未确认 / 禁用 / WebGL / static → 单元素回退 image", () => {
    expect(
      resolveParallaxLayerPlan(
        { layered: true, layer: "background" },
        { activeRenderer: "webgpu", webgpuConfirmed: false },
      ),
    ).toEqual({ mode: "single", layer: "image" });
    expect(
      resolveParallaxLayerPlan(
        { layered: true, layer: "background" },
        { activeRenderer: "webgl" },
      ),
    ).toEqual({ mode: "single", layer: "image" });
    expect(
      resolveParallaxLayerPlan(
        { layered: true, layer: "background" },
        { activeRenderer: "static" },
      ),
    ).toEqual({ mode: "single", layer: "image" });
    expect(
      resolveParallaxLayerPlan(
        { layered: true, layer: "background", disabled: true },
        { activeRenderer: "webgpu", webgpuConfirmed: true },
      ),
    ).toEqual({ mode: "single", layer: "image" });
  });

  test("webgpuConfirmed 是唯一叠层门槛：叠层加载/休眠期间 activeRenderer 为 static 仍保持 stack", () => {
    expect(
      resolveParallaxLayerPlan(
        { layered: true, layer: "background" },
        { activeRenderer: "static", webgpuConfirmed: true },
      ),
    ).toEqual({ mode: "stack", base: "background" });
  });

  test("未开启 layered：沿用单元素 effectiveParallaxLayer 门控", () => {
    expect(
      resolveParallaxLayerPlan(
        { layered: false, layer: "foreground" },
        { activeRenderer: "webgpu", webgpuConfirmed: true },
      ),
    ).toEqual({ mode: "single", layer: "foreground" });
    expect(
      resolveParallaxLayerPlan({ layer: "flat" }, { activeRenderer: "webgl" }),
    ).toEqual({ mode: "single", layer: "image" });
    expect(
      resolveParallaxLayerPlan(
        { layer: "background", disabled: true },
        { activeRenderer: "webgpu" },
      ),
    ).toEqual({ mode: "single", layer: "image" });
    expect(resolveParallaxLayerPlan(null)).toEqual({
      mode: "single",
      layer: "image",
    });
  });
});

describe("formatExifLine", () => {
  test("拼接有效字段，忽略缺失 / 空串 / 非数值 iso", () => {
    expect(
      formatExifLine({
        camera: "Sony A7M4",
        lens: "FE 35mm F1.4",
        focalLength: "35mm",
        aperture: "f/1.4",
        shutter: "1/500s",
        iso: 100,
      }),
    ).toBe("Sony A7M4 · FE 35mm F1.4 · 35mm · f/1.4 · 1/500s · ISO 100");
    expect(formatExifLine({ camera: "Sony A7M4", lens: "", iso: "100" })).toBe(
      "Sony A7M4",
    );
    expect(formatExifLine({})).toBeNull();
    expect(formatExifLine(null)).toBeNull();
    expect(formatExifLine(undefined)).toBeNull();
  });
});

describe("batchRebuildDepthInputSchema / batchRebuildDepthResultSchema 校验（M4）", () => {
  test("空对象合法（全库 scope），mode 默认 pending", () => {
    const parsed = batchRebuildDepthInputSchema.parse({});
    expect(parsed).toEqual({ mode: "pending" });
    expect(parsed.mode).toBe("pending");
  });

  test("albumId 或 photoIds 单独提供合法，mode 三值均可", () => {
    expect(
      batchRebuildDepthInputSchema.safeParse({ albumId: "album-1" }).success,
    ).toBe(true);
    expect(
      batchRebuildDepthInputSchema.safeParse({ photoIds: ["p1"] }).success,
    ).toBe(true);
    for (const mode of ["pending", "failed", "all"]) {
      expect(
        batchRebuildDepthInputSchema.safeParse({ albumId: "album-1", mode })
          .success,
      ).toBe(true);
    }
  });

  test("albumId 与 photoIds 同时提供 → 拒绝（互斥）", () => {
    const result = batchRebuildDepthInputSchema.safeParse({
      albumId: "album-1",
      photoIds: ["p1"],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(
        "albumId 与 photoIds 不能同时提供",
      );
    }
  });

  test("albumId 空串、photoIds 空数组或含空串 → 拒绝", () => {
    expect(
      batchRebuildDepthInputSchema.safeParse({ albumId: "" }).success,
    ).toBe(false);
    expect(
      batchRebuildDepthInputSchema.safeParse({ photoIds: [] }).success,
    ).toBe(false);
    expect(
      batchRebuildDepthInputSchema.safeParse({ photoIds: ["p1", ""] }).success,
    ).toBe(false);
  });

  test("photoIds 上限 500：500 接受，501 拒绝", () => {
    const atLimit = Array.from({ length: 500 }, (_, index) => `p-${index}`);
    expect(
      batchRebuildDepthInputSchema.safeParse({ photoIds: atLimit }).success,
    ).toBe(true);
    expect(
      batchRebuildDepthInputSchema.safeParse({
        photoIds: [...atLimit, "p-extra"],
      }).success,
    ).toBe(false);
  });

  test("未知 mode → 拒绝", () => {
    expect(
      batchRebuildDepthInputSchema.safeParse({ albumId: "album-1", mode: "x" })
        .success,
    ).toBe(false);
    expect(
      batchRebuildDepthInputSchema.safeParse({ mode: "ready" }).success,
    ).toBe(false);
  });

  test("result schema：非负整数计数合法，负数/小数/缺字段拒绝", () => {
    expect(
      batchRebuildDepthResultSchema.safeParse({
        queued: 0,
        failed: 0,
        skipped: 0,
        remaining: 0,
      }).success,
    ).toBe(true);
    expect(
      batchRebuildDepthResultSchema.safeParse({
        queued: 500,
        failed: 2,
        skipped: 10,
        remaining: 3,
      }).success,
    ).toBe(true);
    expect(
      batchRebuildDepthResultSchema.safeParse({
        queued: -1,
        failed: 0,
        skipped: 0,
        remaining: 0,
      }).success,
    ).toBe(false);
    expect(
      batchRebuildDepthResultSchema.safeParse({
        queued: 1.5,
        failed: 0,
        skipped: 0,
        remaining: 0,
      }).success,
    ).toBe(false);
    expect(
      batchRebuildDepthResultSchema.safeParse({ queued: 1, failed: 0 }).success,
    ).toBe(false);
  });
});

describe("parallaxStatsSchema 与子 schema 校验（M4 可观测性）", () => {
  const VALID_STATS = {
    depth: {
      total: 6,
      queued: 2,
      processing: 1,
      ready: 2,
      failed: 1,
      bytes: 2048,
    },
    queue: { waiting: 1, active: 1, delayed: 0, failed: 3 },
    recent: {
      window: 100,
      total: 3,
      succeeded: 2,
      failed: 1,
      successRate: 2 / 3,
      avgDurationMs: 1200,
      p95DurationMs: 2000,
      lastFailure: {
        at: "2026-12-29T00:00:00.000Z",
        photoId: "photo-1",
        error: "模型加载失败",
      },
    },
  };

  test("parallaxStatsSchema：完整汇总与 queue=null / 指标 null 降级均合法", () => {
    expect(parallaxStatsSchema.parse(VALID_STATS)).toEqual(VALID_STATS);
    expect(
      parallaxStatsSchema.safeParse({
        ...VALID_STATS,
        queue: null,
        recent: {
          window: 100,
          total: 0,
          succeeded: 0,
          failed: 0,
          successRate: null,
          avgDurationMs: null,
          p95DurationMs: null,
          lastFailure: null,
        },
      }).success,
    ).toBe(true);
  });

  test("parallaxStatsSchema：负数/越界成功率/缺字段拒绝", () => {
    expect(
      parallaxStatsSchema.safeParse({
        ...VALID_STATS,
        depth: { ...VALID_STATS.depth, bytes: -1 },
      }).success,
    ).toBe(false);
    expect(
      parallaxStatsSchema.safeParse({
        ...VALID_STATS,
        queue: { ...VALID_STATS.queue, waiting: 1.5 },
      }).success,
    ).toBe(false);
    expect(
      parallaxStatsSchema.safeParse({
        ...VALID_STATS,
        recent: { ...VALID_STATS.recent, successRate: 1.2 },
      }).success,
    ).toBe(false);
    expect(
      parallaxStatsSchema.safeParse({
        ...VALID_STATS,
        recent: { ...VALID_STATS.recent, successRate: -0.1 },
      }).success,
    ).toBe(false);
    expect(
      parallaxStatsSchema.safeParse({
        depth: VALID_STATS.depth,
        queue: VALID_STATS.queue,
      }).success,
    ).toBe(false);
  });

  test("子 schema：depth/queue/recentJob 形状与边界", () => {
    expect(parallaxDepthStatsSchema.safeParse(VALID_STATS.depth).success).toBe(
      true,
    );
    expect(
      parallaxDepthStatsSchema.safeParse({ ...VALID_STATS.depth, total: -1 })
        .success,
    ).toBe(false);
    expect(parallaxQueueStatsSchema.safeParse(VALID_STATS.queue).success).toBe(
      true,
    );
    expect(
      parallaxQueueStatsSchema.safeParse({ waiting: 0, active: 0 }).success,
    ).toBe(false);
    expect(
      parallaxRecentJobSchema.safeParse({
        at: "2026-12-29T00:00:00.000Z",
        photoId: "photo-1",
        ok: true,
        durationMs: 150,
        error: null,
      }).success,
    ).toBe(true);
    expect(
      parallaxRecentJobSchema.safeParse({
        at: "2026-12-29T00:00:00.000Z",
        photoId: "photo-1",
        ok: false,
        durationMs: -5,
        error: "boom",
      }).success,
    ).toBe(false);
    expect(
      parallaxRecentJobSchema.safeParse({
        at: "2026-12-29T00:00:00.000Z",
        photoId: "photo-1",
        ok: false,
        durationMs: 5,
      }).success,
    ).toBe(false);
  });
});
