import "reflect-metadata";
import { describe, expect, spyOn, test } from "bun:test";
import { BadRequestException } from "@nestjs/common";
import {
  buildSocialProfileUrl,
  deleteSocialQrInputSchema,
  deleteTenantSocialQrInputSchema,
  isTenantSocialQrKey,
  normalizeSocialLink,
  normalizeSocialLinks,
  publicSiteSettingSchema,
  SOCIAL_PLATFORMS,
  siteSettingSchema,
  socialLinkSchema,
  socialPlatformLabel,
  tenantSocialQrPrefix,
  updateProfileInputSchema,
  updateSiteSettingInputSchema,
} from "@photo/shared";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { StorageService } from "../storage/storage.service.js";
import {
  SettingsService,
  SOCIAL_QR_ORPHAN_SWEEP_INTERVAL_MS,
} from "./settings.service.js";

/**
 * 社交平台改造（JIANGLIUER-558）单测：
 * - 平台常量与链接生成；
 * - socialLinkSchema 校验（trim / 长度 / 平台枚举 / qrKey 默认 null / legacyUrl）；
 * - 旧 `{label,url}` 数据转换（已知平台、host 识别、未知平台保留、脏数据）；
 * - SettingsService.getPublic 序列化、update 时旧二维码清理、平台二维码上传。
 */

describe("社交平台链接生成", () => {
  test("常用平台按模板生成主页链接", () => {
    const cases: Array<[string, string, string]> = [
      ["weibo", "foo", "https://weibo.com/foo"],
      [
        "xiaohongshu",
        "abc123",
        "https://www.xiaohongshu.com/user/profile/abc123",
      ],
      ["douyin", "user1", "https://www.douyin.com/user/user1"],
      ["bilibili", "42", "https://space.bilibili.com/42"],
      ["zhihu", "zhangsan", "https://www.zhihu.com/people/zhangsan"],
      ["douban", "lisi", "https://www.douban.com/people/lisi"],
      ["github", "octocat", "https://github.com/octocat"],
      ["instagram", "insta", "https://instagram.com/insta"],
      ["x", "jack", "https://x.com/jack"],
      ["youtube", "montage", "https://www.youtube.com/@montage"],
      ["facebook", "zuck", "https://www.facebook.com/zuck"],
      ["tiktok", "dance", "https://www.tiktok.com/@dance"],
      ["telegram", "channel", "https://t.me/channel"],
    ];
    for (const [platform, username, expected] of cases) {
      expect(buildSocialProfileUrl(platform, username)).toBe(expected);
    }
  });

  test("无模板平台（微信/QQ/其他）返回 null", () => {
    expect(buildSocialProfileUrl("wechat", "wxid")).toBeNull();
    expect(buildSocialProfileUrl("qq", "123456")).toBeNull();
    expect(buildSocialProfileUrl("other", "个人网站")).toBeNull();
    expect(buildSocialProfileUrl("unknown", "foo")).toBeNull();
  });

  test("用户名首部 @ 去掉、特殊字符编码、空白/空串返回 null", () => {
    expect(buildSocialProfileUrl("x", "@jack")).toBe("https://x.com/jack");
    expect(buildSocialProfileUrl("youtube", "@foo")).toBe(
      "https://www.youtube.com/@foo",
    );
    expect(buildSocialProfileUrl("github", "a b")).toBe(
      "https://github.com/a%20b",
    );
    expect(buildSocialProfileUrl("github", "小明")).toBe(
      "https://github.com/%E5%B0%8F%E6%98%8E",
    );
    expect(buildSocialProfileUrl("github", "   ")).toBeNull();
    expect(buildSocialProfileUrl("github", "@")).toBeNull();
  });

  test("平台常量与展示名", () => {
    const keys = SOCIAL_PLATFORMS.map((platform) => platform.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of [
      "weibo",
      "xiaohongshu",
      "douyin",
      "bilibili",
      "wechat",
      "qq",
      "zhihu",
      "douban",
      "github",
      "instagram",
      "x",
      "youtube",
      "facebook",
      "tiktok",
      "telegram",
    ] as const) {
      expect(keys).toContain(key);
    }
    expect(socialPlatformLabel("weibo")).toBe("微博");
    expect(socialPlatformLabel("bilibili")).toBe("哔哩哔哩");
    expect(socialPlatformLabel("x")).toBe("X（Twitter）");
    expect(socialPlatformLabel("wechat")).toBe("微信");
    // 未知 key 原样返回，不抛错
    expect(socialPlatformLabel("mystery")).toBe("mystery");
  });
});

describe("socialLinkSchema 校验", () => {
  test("用户名 trim、qrKey 缺省为 null", () => {
    expect(
      socialLinkSchema.parse({ platform: "github", username: "  foo  " }),
    ).toEqual({ platform: "github", username: "foo", qrKey: null });
  });

  test("qrKey 可为 null 或非空字符串；空串拒绝", () => {
    expect(
      socialLinkSchema.parse({
        platform: "wechat",
        username: "wx",
        qrKey: "settings/social-qr-abc.png",
      }).qrKey,
    ).toBe("settings/social-qr-abc.png");
    expect(
      socialLinkSchema.parse({
        platform: "wechat",
        username: "wx",
        qrKey: null,
      }).qrKey,
    ).toBeNull();
    expect(
      socialLinkSchema.safeParse({
        platform: "wechat",
        username: "wx",
        qrKey: "",
      }).success,
    ).toBe(false);
  });

  test("拒绝未知平台、空/纯空白/超长用户名", () => {
    expect(
      socialLinkSchema.safeParse({ platform: "myspace", username: "foo" })
        .success,
    ).toBe(false);
    for (const username of ["", "   ", "字".repeat(101)]) {
      expect(
        socialLinkSchema.safeParse({ platform: "github", username }).success,
      ).toBe(false);
    }
    expect(
      socialLinkSchema.safeParse({
        platform: "github",
        username: "字".repeat(100),
      }).success,
    ).toBe(true);
  });

  test("legacyUrl 可选且须为合法 URL", () => {
    expect(
      socialLinkSchema.parse({
        platform: "other",
        username: "个人网站",
        legacyUrl: "https://example.com/about",
      }).legacyUrl,
    ).toBe("https://example.com/about");
    expect(
      socialLinkSchema.safeParse({
        platform: "other",
        username: "个人网站",
        legacyUrl: "not-a-url",
      }).success,
    ).toBe(false);
  });

  test("updateSiteSettingInputSchema 限制 socialLinks 最多 20 条", () => {
    const link = { platform: "github", username: "foo", qrKey: null };
    expect(
      updateSiteSettingInputSchema.safeParse({
        socialLinks: Array.from({ length: 20 }, () => link),
      }).success,
    ).toBe(true);
    expect(
      updateSiteSettingInputSchema.safeParse({
        socialLinks: Array.from({ length: 21 }, () => link),
      }).success,
    ).toBe(false);
  });
});

describe("旧数据转换 normalizeSocialLink(s)", () => {
  test("旧 label 命中平台：从 URL 解析用户名", () => {
    expect(
      normalizeSocialLink({ label: "微博", url: "https://weibo.com/u/123456" }),
    ).toEqual({ platform: "weibo", username: "123456", qrKey: null });
    expect(
      normalizeSocialLink({
        label: "GitHub",
        url: "https://github.com/octocat",
      }),
    ).toEqual({ platform: "github", username: "octocat", qrKey: null });
    expect(
      normalizeSocialLink({
        label: "B站",
        url: "https://space.bilibili.com/42",
      }),
    ).toEqual({ platform: "bilibili", username: "42", qrKey: null });
    expect(
      normalizeSocialLink({
        label: "小红书",
        url: "https://www.xiaohongshu.com/user/profile/abc?x=1",
      }),
    ).toEqual({ platform: "xiaohongshu", username: "abc", qrKey: null });
    expect(
      normalizeSocialLink({
        label: "YouTube",
        url: "https://www.youtube.com/@foo",
      }),
    ).toEqual({ platform: "youtube", username: "foo", qrKey: null });
    expect(
      normalizeSocialLink({
        label: "X（Twitter）",
        url: "https://x.com/@jack",
      }),
    ).toEqual({ platform: "x", username: "jack", qrKey: null });
    expect(
      normalizeSocialLink({
        label: "微信",
        url: "https://weixin.qq.com/r/wxabc",
      }),
    ).toEqual({ platform: "wechat", username: "wxabc", qrKey: null });
  });

  test("label 未命中时按 URL host 映射平台", () => {
    expect(
      normalizeSocialLink({
        label: "我的主页",
        url: "https://github.com/foo/bar",
      }),
    ).toEqual({ platform: "github", username: "foo", qrKey: null });
    expect(
      normalizeSocialLink({
        label: "账号",
        url: "https://www.zhihu.com/people/zhu",
      }),
    ).toEqual({ platform: "zhihu", username: "zhu", qrKey: null });
    expect(
      normalizeSocialLink({
        label: "旧账号",
        url: "https://twitter.com/jack",
      }),
    ).toEqual({ platform: "x", username: "jack", qrKey: null });
  });

  test("未知平台归 other：保留旧 label 与旧链接（不丢数据）", () => {
    expect(
      normalizeSocialLink({
        label: "个人网站",
        url: "https://example.com/about",
      }),
    ).toEqual({
      platform: "other",
      username: "个人网站",
      qrKey: null,
      legacyUrl: "https://example.com/about",
    });
  });

  test("解析失败兜底不报错：合法平台用 label 兜底用户名", () => {
    expect(normalizeSocialLink({ label: "微博", url: "not-a-url" })).toEqual({
      platform: "weibo",
      username: "微博",
      qrKey: null,
    });
    expect(normalizeSocialLink({ label: "", url: "not-a-url" })).toEqual({
      platform: "other",
      username: "not-a-url",
      qrKey: null,
    });
  });

  test("新结构原样规范化（含 qrKey / 未知平台 → other）", () => {
    expect(
      normalizeSocialLink({
        platform: "wechat",
        username: " wx123 ",
        qrKey: "settings/social-qr-abc.png",
      }),
    ).toEqual({
      platform: "wechat",
      username: "wx123",
      qrKey: "settings/social-qr-abc.png",
    });
    expect(
      normalizeSocialLink({ platform: "myspace", username: "foo" }),
    ).toEqual({ platform: "other", username: "foo", qrKey: null });
  });

  test("脏数据跳过且不抛错；非数组返回空数组", () => {
    expect(normalizeSocialLink(null)).toBeNull();
    expect(normalizeSocialLink("x")).toBeNull();
    expect(normalizeSocialLink({})).toBeNull();
    expect(normalizeSocialLink([])).toBeNull();
    expect(normalizeSocialLinks("bad")).toEqual([]);
    expect(normalizeSocialLinks(null)).toEqual([]);
    expect(
      normalizeSocialLinks([
        null,
        42,
        {},
        { label: "GitHub", url: "https://github.com/foo" },
        { platform: "wechat", username: "wx", qrKey: null },
      ]),
    ).toEqual([
      { platform: "github", username: "foo", qrKey: null },
      { platform: "wechat", username: "wx", qrKey: null },
    ]);
  });
});

function settingRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const now = new Date("2026-12-30T00:00:00.000Z");
  return {
    id: "singleton",
    siteName: "测试站",
    siteDescription: "",
    about: "",
    contactEmail: null,
    wechatQrKey: null,
    socialLinks: null,
    netdiskDailyScan: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService(
  initial: Record<string, unknown> = {},
  options: {
    failDelete?: boolean;
    failList?: boolean;
    files?: Array<{ key: string; lastModified: Date }>;
  } = {},
) {
  let row = settingRow(initial);
  const updates: Array<Record<string, unknown>> = [];
  const prisma = {
    siteSetting: {
      upsert: async () => row,
      update: async (args: { data: Record<string, unknown> }) => {
        updates.push(args.data);
        row = { ...row, ...args.data, updatedAt: new Date() };
        return row;
      },
    },
  } as unknown as PrismaService;
  const puts: Array<{ key: string; data: Buffer }> = [];
  const deleted: string[][] = [];
  const listCalls: string[] = [];
  const storage = {
    put: async (key: string, data: Buffer) => {
      puts.push({ key, data });
    },
    deleteMany: async (keys: string[]) => {
      deleted.push(keys);
      if (options.failDelete) {
        throw new Error("storage down");
      }
    },
    list: async (prefix: string) => {
      listCalls.push(prefix);
      if (options.failList) {
        throw new Error("storage list down");
      }
      return options.files ?? [];
    },
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as StorageService;
  const service = new SettingsService(prisma, storage);
  return {
    service,
    updates,
    puts,
    deleted,
    listCalls,
    getRow: () => row,
  };
}

describe("SettingsService", () => {
  test("getPublic：旧/新混合数据序列化为平台 + URL + 二维码", async () => {
    const { service } = makeService({
      wechatQrKey: "settings/wechat-qr-old.png",
      socialLinks: [
        { label: "微博", url: "https://weibo.com/u/123456" },
        {
          platform: "github",
          username: "octocat",
          qrKey: "settings/social-qr-aaaa.png",
        },
        { platform: "wechat", username: "wxid", qrKey: null },
        {
          platform: "other",
          username: "个人网站",
          qrKey: null,
          legacyUrl: "https://example.com/about",
        },
      ],
    });

    const result = await service.getPublic();

    expect(result.wechatQrUrl).toBe("/media/settings/wechat-qr-old.png");
    expect(result.socialLinks).toEqual([
      {
        platform: "weibo",
        label: "微博",
        username: "123456",
        url: "https://weibo.com/123456",
        qrUrl: null,
      },
      {
        platform: "github",
        label: "GitHub",
        username: "octocat",
        url: "https://github.com/octocat",
        qrUrl: "/media/settings/social-qr-aaaa.png",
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
    expect(publicSiteSettingSchema.parse(result)).toEqual(result);
  });

  test("get：读取旧结构 / 脏数据不报错", async () => {
    const { service } = makeService({
      socialLinks: [
        { label: "GitHub", url: "https://github.com/foo" },
        "bad-entry",
        null,
      ],
    });

    const result = await service.get();

    expect(result.socialLinks).toEqual([
      { platform: "github", username: "foo", qrKey: null },
    ]);
    expect(siteSettingSchema.parse(result)).toEqual(result);
  });

  test("update：保存规范化后的 socialLinks，并清理被替换/删除的旧二维码", async () => {
    const { service, updates, deleted } = makeService({
      socialLinks: [
        {
          platform: "github",
          username: "old",
          qrKey: "settings/social-qr-old.png",
        },
        {
          platform: "wechat",
          username: "keep",
          qrKey: "settings/social-qr-keep.png",
        },
        {
          platform: "qq",
          username: "gone",
          qrKey: "settings/social-qr-gone.png",
        },
      ],
    });

    const updated = await service.update({
      socialLinks: [
        {
          platform: "github",
          username: " new ",
          qrKey: "settings/social-qr-new.png",
        },
        {
          platform: "wechat",
          username: "keep",
          qrKey: "settings/social-qr-keep.png",
        },
      ],
    });

    expect(updates[0].socialLinks).toEqual([
      {
        platform: "github",
        username: "new",
        qrKey: "settings/social-qr-new.png",
      },
      {
        platform: "wechat",
        username: "keep",
        qrKey: "settings/social-qr-keep.png",
      },
    ]);
    expect(deleted).toEqual([
      ["settings/social-qr-old.png", "settings/social-qr-gone.png"],
    ]);
    expect(updated.socialLinks).toHaveLength(2);
  });

  test("update：二维码未变化不删除；旧文件清理失败不影响保存", async () => {
    const sameKey = "settings/social-qr-same.png";
    const keepCase = makeService({
      socialLinks: [{ platform: "wechat", username: "wx", qrKey: sameKey }],
    });
    await keepCase.service.update({
      socialLinks: [{ platform: "wechat", username: "wx2", qrKey: sameKey }],
    });
    expect(keepCase.deleted).toEqual([]);

    const failCase = makeService(
      {
        socialLinks: [
          {
            platform: "wechat",
            username: "wx",
            qrKey: "settings/social-qr-old.png",
          },
        ],
      },
      { failDelete: true },
    );
    const updated = await failCase.service.update({
      socialLinks: [{ platform: "wechat", username: "wx", qrKey: null }],
    });
    expect(updated.socialLinks).toEqual([
      { platform: "wechat", username: "wx", qrKey: null },
    ]);
    expect(failCase.deleted).toEqual([["settings/social-qr-old.png"]]);
  });

  test("uploadSocialQr：按 MIME 存 settings/social-qr-<hex>.<ext> 并返回 qrKey", async () => {
    const { service, puts } = makeService();

    const png = await service.uploadSocialQr({
      mimetype: "image/png",
      buffer: Buffer.from("png"),
    } as Express.Multer.File);
    expect(png.qrKey).toMatch(/^settings\/social-qr-[0-9a-f]{12}\.png$/);
    expect(puts[0]).toEqual({ key: png.qrKey, data: Buffer.from("png") });

    const jpeg = await service.uploadSocialQr({
      mimetype: "image/jpeg",
      buffer: Buffer.from("jpg"),
    } as Express.Multer.File);
    expect(jpeg.qrKey).toMatch(/^settings\/social-qr-[0-9a-f]{12}\.jpg$/);

    const webp = await service.uploadSocialQr({
      mimetype: "image/webp",
      buffer: Buffer.from("webp"),
    } as Express.Multer.File);
    expect(webp.qrKey).toMatch(/^settings\/social-qr-[0-9a-f]{12}\.webp$/);
  });

  test("uploadSocialQr：不支持的类型拒绝且不写 storage", async () => {
    const { service, puts } = makeService();
    await expect(
      service.uploadSocialQr({
        mimetype: "image/gif",
        buffer: Buffer.from("gif"),
      } as Express.Multer.File),
    ).rejects.toThrow(BadRequestException);
    expect(puts).toHaveLength(0);
  });

  test("旧微信二维码上传（updateQr）功能不变", async () => {
    const { service, puts, deleted } = makeService({
      wechatQrKey: "settings/wechat-qr-prev.png",
    });

    const updated = await service.updateQr({
      mimetype: "image/png",
      buffer: Buffer.from("png"),
    } as Express.Multer.File);

    expect(updated.wechatQrKey).toMatch(
      /^settings\/wechat-qr-[0-9a-f]{12}\.png$/,
    );
    expect(puts[0].key).toBe(updated.wechatQrKey ?? "");
    expect(deleted).toEqual([["settings/wechat-qr-prev.png"]]);
  });

  test("deleteSocialQr：未保存引用的二维码 key 直接删除", async () => {
    const { service, deleted } = makeService({
      socialLinks: [
        {
          platform: "github",
          username: "octocat",
          qrKey: "settings/social-qr-0a1b2c3d4e5f.png",
        },
      ],
    });

    await service.deleteSocialQr("settings/social-qr-9f8e7d6c5b4a.webp");

    expect(deleted).toEqual([["settings/social-qr-9f8e7d6c5b4a.webp"]]);
  });

  test("deleteSocialQr：已被已保存 socialLinks 引用时不删除", async () => {
    const { service, deleted } = makeService({
      socialLinks: [
        {
          platform: "github",
          username: "octocat",
          qrKey: "settings/social-qr-0a1b2c3d4e5f.png",
        },
      ],
    });

    await service.deleteSocialQr("settings/social-qr-0a1b2c3d4e5f.png");

    expect(deleted).toEqual([]);
  });

  test("deleteSocialQr：非法 key 拒绝（防路径穿越/删任意对象）", async () => {
    const { service, deleted } = makeService();
    for (const bad of [
      "../photos/a.webp",
      "settings/social-qr-../wechat-qr-x.png",
      "settings/wechat-qr-abc.png",
      "settings/social-qr-abc.gif",
      "settings/social-qr-ABC.png",
      "settings/social-qr-unsaved.png",
      "",
    ]) {
      await expect(service.deleteSocialQr(bad)).rejects.toThrow(
        BadRequestException,
      );
    }
    expect(deleted).toEqual([]);
  });

  test("deleteSocialQr：存储删除失败不影响响应（best effort）", async () => {
    const { service } = makeService({}, { failDelete: true });
    await expect(
      service.deleteSocialQr("settings/social-qr-9f8e7d6c5b4a.png"),
    ).resolves.toBeUndefined();
  });

  test("孤儿清理：上传/保存时扫描并只删超过保护期且未引用的对象", async () => {
    const now = Date.now();
    const old = new Date(now - 2 * 60 * 60 * 1000);
    const fresh = new Date(now);
    const keep = "settings/social-qr-keep.png";
    const oldOrphan = "settings/social-qr-old-orphan.png";
    const freshOrphan = "settings/social-qr-fresh.png";
    const files = [
      { key: keep, lastModified: old },
      { key: oldOrphan, lastModified: old },
      { key: freshOrphan, lastModified: fresh },
    ];

    const uploadCase = makeService(
      {
        socialLinks: [{ platform: "wechat", username: "wx", qrKey: keep }],
      },
      { files },
    );
    await uploadCase.service.uploadSocialQr({
      mimetype: "image/png",
      buffer: Buffer.from("png"),
    } as Express.Multer.File);
    expect(uploadCase.listCalls).toEqual(["settings/social-qr-"]);
    expect(uploadCase.deleted).toEqual([[oldOrphan]]);

    const updateCase = makeService(
      {
        socialLinks: [{ platform: "wechat", username: "wx", qrKey: keep }],
      },
      { files },
    );
    await updateCase.service.update({ netdiskDailyScan: false });
    expect(updateCase.listCalls).toEqual(["settings/social-qr-"]);
    expect(updateCase.deleted).toEqual([[oldOrphan]]);
  });

  test("孤儿清理失败（list 抛错）不影响上传与保存", async () => {
    const uploadCase = makeService({}, { failList: true });
    const uploaded = await uploadCase.service.uploadSocialQr({
      mimetype: "image/png",
      buffer: Buffer.from("png"),
    } as Express.Multer.File);
    expect(uploaded.qrKey).toMatch(/^settings\/social-qr-/);

    const updateCase = makeService({}, { failList: true });
    const updated = await updateCase.service.update({ siteDescription: "x" });
    expect(updated.siteDescription).toBe("x");
  });

  test("update：删除旧二维码前按最新已落库配置再校验（并发保存安全）", async () => {
    const oldKey = "settings/social-qr-old.png";
    const now = new Date();
    let row = settingRow({
      socialLinks: [{ platform: "wechat", username: "wx", qrKey: oldKey }],
    });
    const prisma = {
      siteSetting: {
        upsert: async () => row,
        update: async (args: { data: Record<string, unknown> }) => {
          row = { ...row, ...args.data, updatedAt: now };
          // 模拟并发保存：另一标签页刚把旧 key 存回配置
          row = {
            ...row,
            socialLinks: [
              { platform: "wechat", username: "wx", qrKey: oldKey },
            ],
          };
          return row;
        },
      },
    } as unknown as PrismaService;
    const deleted: string[][] = [];
    const storage = {
      deleteMany: async (keys: string[]) => {
        deleted.push(keys);
      },
      list: async () => [],
      publicUrl: (key: string) => `/media/${key}`,
    } as unknown as StorageService;
    const service = new SettingsService(prisma, storage);

    await service.update({
      socialLinks: [{ platform: "wechat", username: "wx", qrKey: null }],
    });

    expect(deleted).toEqual([]);
  });

  test("sweepOrphanSocialQr：后台扫描清理过期孤儿，保留引用中与保护期内对象", async () => {
    const now = Date.now();
    const old = new Date(now - 2 * 60 * 60 * 1000);
    const fresh = new Date(now);
    const keep = "settings/social-qr-keep.png";
    const oldOrphan = "settings/social-qr-old-orphan.png";
    const freshOrphan = "settings/social-qr-fresh.png";
    const { service, deleted, listCalls } = makeService(
      {
        socialLinks: [{ platform: "wechat", username: "wx", qrKey: keep }],
      },
      {
        files: [
          { key: keep, lastModified: old },
          { key: oldOrphan, lastModified: old },
          { key: freshOrphan, lastModified: fresh },
        ],
      },
    );

    const swept = await service.sweepOrphanSocialQr();

    expect(listCalls).toEqual(["settings/social-qr-"]);
    expect(swept).toEqual([oldOrphan]);
    expect(deleted).toEqual([[oldOrphan]]);
  });

  test("sweepOrphanSocialQr：读取已落库引用失败时跳过清理（不盲删）", async () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const prisma = {
      siteSetting: {
        upsert: async () => {
          throw new Error("db down");
        },
        update: async () => {
          throw new Error("db down");
        },
      },
    } as unknown as PrismaService;
    const deleted: string[][] = [];
    const listCalls: string[] = [];
    const storage = {
      deleteMany: async (keys: string[]) => {
        deleted.push(keys);
      },
      list: async (prefix: string) => {
        listCalls.push(prefix);
        return [{ key: "settings/social-qr-old.png", lastModified: old }];
      },
      publicUrl: (k: string) => `/media/${k}`,
    } as unknown as StorageService;
    const service = new SettingsService(prisma, storage);

    await expect(service.sweepOrphanSocialQr()).resolves.toEqual([]);
    expect(listCalls).toEqual([]);
    expect(deleted).toEqual([]);
  });

  test("sweepOrphanSocialQr：串行防重入，失败不影响主流程", async () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const { service, listCalls, deleted } = makeService(
      {},
      {
        files: [
          { key: "settings/social-qr-old-orphan.png", lastModified: old },
        ],
      },
    );

    const [first, second] = await Promise.all([
      service.sweepOrphanSocialQr(),
      service.sweepOrphanSocialQr(),
    ]);

    expect(listCalls).toHaveLength(1);
    expect(first).toEqual(["settings/social-qr-old-orphan.png"]);
    expect(second).toEqual([]);
    expect(deleted).toEqual([["settings/social-qr-old-orphan.png"]]);

    const failing = makeService({}, { failList: true });
    await expect(failing.service.sweepOrphanSocialQr()).resolves.toEqual([]);
  });

  test("onApplicationBootstrap：启动立即清理历史遗留孤儿；定时器生命周期正确", async () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const oldOrphan = "settings/social-qr-legacy-orphan.png";
    const { service, deleted, listCalls } = makeService(
      {},
      {
        files: [{ key: oldOrphan, lastModified: old }],
      },
    );
    let unrefCalled = 0;
    const fakeTimer = {
      unref: () => {
        unrefCalled += 1;
      },
    } as unknown as ReturnType<typeof setInterval>;
    const fakeSetInterval = (() => fakeTimer) as unknown as typeof setInterval;
    const setIntervalSpy = spyOn(globalThis, "setInterval").mockImplementation(
      fakeSetInterval,
    );
    const clearIntervalSpy = spyOn(
      globalThis,
      "clearInterval",
    ).mockImplementation((() => undefined) as unknown as typeof clearInterval);
    try {
      await service.onApplicationBootstrap();
      expect(deleted).toEqual([[oldOrphan]]);
      expect(listCalls).toEqual(["settings/social-qr-"]);
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(setIntervalSpy.mock.calls[0]?.[1]).toBe(
        SOCIAL_QR_ORPHAN_SWEEP_INTERVAL_MS,
      );
      expect(unrefCalled).toBe(1);

      // 重复 bootstrap 幂等：不重复注册定时器
      await service.onApplicationBootstrap();
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);

      service.onModuleDestroy();
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
      expect(clearIntervalSpy.mock.calls[0]?.[0]).toBe(fakeTimer);

      service.onModuleDestroy();
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    } finally {
      service.onModuleDestroy();
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });
});

describe("deleteSocialQrInputSchema", () => {
  test("接受上传接口生成的 key 格式", () => {
    for (const qrKey of [
      "settings/social-qr-0123456789ab.png",
      "settings/social-qr-abcdef012345.jpg",
      "settings/social-qr-deadbeef.webp",
    ]) {
      expect(deleteSocialQrInputSchema.parse({ qrKey })).toEqual({ qrKey });
    }
  });

  test("拒绝非平台二维码 key / 路径穿越 / 非法扩展名", () => {
    for (const qrKey of [
      "settings/wechat-qr-0123456789ab.png",
      "settings/social-qr-../../etc/passwd.png",
      "photos/abc/thumb.webp",
      "settings/social-qr-0123456789ab.gif",
      "settings/social-qr-0123456789AB.png",
      "settings/social-qr-unsaved.png",
      "",
    ]) {
      expect(deleteSocialQrInputSchema.safeParse({ qrKey }).success).toBe(
        false,
      );
    }
  });
});

describe("租户社交平台二维码 key（JIANGLIUER-562）", () => {
  test("tenantSocialQrPrefix 生成 tenants/<tenantId>/social-qr- 前缀", () => {
    expect(tenantSocialQrPrefix("tenant_a")).toBe(
      "tenants/tenant_a/social-qr-",
    );
  });

  test("isTenantSocialQrKey：仅接受本租户前缀的合法 key", () => {
    const own = "tenants/tenant_a/social-qr-0123456789ab.png";
    expect(isTenantSocialQrKey(own, "tenant_a")).toBe(true);
    expect(
      isTenantSocialQrKey(
        "tenants/tenant_a/social-qr-deadbeef.webp",
        "tenant_a",
      ),
    ).toBe(true);
    expect(
      isTenantSocialQrKey("tenants/tenant_a/social-qr-abcdef.jpg", "tenant_a"),
    ).toBe(true);
    for (const key of [
      // 他人租户
      "tenants/tenant_b/social-qr-0123456789ab.png",
      // 前缀相近的租户（tenant_ab 不是 tenant_a 的前缀匹配）
      "tenants/tenant_ab/social-qr-0123456789ab.png",
      // 站点设置前缀
      "settings/social-qr-0123456789ab.png",
      // 路径穿越 / 非法扩展名 / 大写 hex / 空 hex
      "tenants/tenant_a/../tenant_b/social-qr-0123456789ab.png",
      "tenants/tenant_a/social-qr-0123456789ab.gif",
      "tenants/tenant_a/social-qr-ABC.png",
      "tenants/tenant_a/social-qr-.png",
      "",
    ]) {
      expect(isTenantSocialQrKey(key, "tenant_a")).toBe(false);
    }
    expect(isTenantSocialQrKey(own, "")).toBe(false);
  });

  test("deleteTenantSocialQrInputSchema 校验泛格式", () => {
    for (const qrKey of [
      "tenants/t1/social-qr-0a1b2c.png",
      "tenants/tenant_a/social-qr-abcdef012345.jpg",
      "tenants/tenant_a/social-qr-deadbeef.webp",
    ]) {
      expect(deleteTenantSocialQrInputSchema.parse({ qrKey })).toEqual({
        qrKey,
      });
    }
    for (const qrKey of [
      "settings/social-qr-0a1b2c.png",
      "tenants/t1/social-qr-../../etc/passwd.png",
      "tenants/t1/social-qr-0a1b2c.gif",
      "tenants/t1/social-qr-ABC.png",
      "tenants/t1/wechat-qr-0a1b2c.png",
      "",
    ]) {
      expect(deleteTenantSocialQrInputSchema.safeParse({ qrKey }).success).toBe(
        false,
      );
    }
  });

  test("updateProfileInputSchema：nickname / socialLinks 至少一个，socialLinks 最多 20 条", () => {
    const link = { platform: "github", username: "foo", qrKey: null };
    expect(
      updateProfileInputSchema.safeParse({ socialLinks: [link] }).success,
    ).toBe(true);
    expect(
      updateProfileInputSchema.safeParse({ nickname: "小明" }).success,
    ).toBe(true);
    expect(updateProfileInputSchema.safeParse({}).success).toBe(false);
    expect(
      updateProfileInputSchema.safeParse({
        socialLinks: Array.from({ length: 20 }, () => link),
      }).success,
    ).toBe(true);
    expect(
      updateProfileInputSchema.safeParse({
        socialLinks: Array.from({ length: 21 }, () => link),
      }).success,
    ).toBe(false);
  });
});
