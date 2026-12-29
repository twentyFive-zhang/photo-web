import "reflect-metadata";
import { describe, expect, test } from "bun:test";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { StorageService } from "../storage/storage.service.js";
import { netdiskLibraryFilename, netdiskLibraryPath } from "./netdisk-paths.js";
import { NetdiskSyncService } from "./netdisk-sync.service.js";

/**
 * ADR 0008 网盘推送落点：/apps/{appName}/library/{username}/{publicId}.{ext}
 * （主租户 username = admin）。用假百度 API 断言 precreate/create 的 path 含用户名。
 */

describe("netdiskLibraryPath", () => {
  test("按 username 分目录，文件名 {publicId}.{ext}（ext 来自 originalKey）", () => {
    expect(
      netdiskLibraryPath({
        appDir: "/apps/photo-app",
        username: "alice",
        publicId: "abc123def456",
        originalKey: "photos/abc123def456/original.jpg",
      }),
    ).toBe("/apps/photo-app/library/alice/abc123def456.jpg");

    expect(
      netdiskLibraryPath({
        appDir: "/apps/photo-app",
        username: "admin",
        publicId: "pub001",
        originalKey: "photos/pub001/original.png",
      }),
    ).toBe("/apps/photo-app/library/admin/pub001.png");
  });

  test("filename 推导扩展名", () => {
    expect(
      netdiskLibraryFilename({
        publicId: "p1",
        originalKey: "photos/p1/original.webp",
      }),
    ).toBe("p1.webp");
  });
});

interface PushCapture {
  precreatePaths: string[];
  locatePaths: string[];
  superfilePaths: string[];
  createPaths: string[];
}

function makeSyncService(options: {
  tenantName: string;
  netdiskFsId?: string | null;
  publicId?: string;
  originalKey?: string;
}) {
  const capture: PushCapture = {
    precreatePaths: [],
    locatePaths: [],
    superfilePaths: [],
    createPaths: [],
  };
  const updateData: Record<string, unknown>[] = [];
  const deleteIfExistsKeys: string[] = [];
  const deletedFailureWhere: unknown[] = [];

  const photo = {
    id: "photo-1",
    publicId: options.publicId ?? "pub001",
    originalKey: options.originalKey ?? "photos/pub001/original.jpg",
    netdiskFsId: options.netdiskFsId ?? null,
    tenant: { name: options.tenantName },
  };

  const prisma = {
    photo: {
      findUnique: async () => photo,
      update: async (args: {
        where: unknown;
        data: Record<string, unknown>;
      }) => {
        updateData.push(args.data);
        return photo;
      },
    },
    netdiskPushFailure: {
      deleteMany: async (args: { where: unknown }) => {
        deletedFailureWhere.push(args.where);
        return { count: 0 };
      },
    },
  } as unknown as PrismaService;

  const baiduApi = {
    list: async () => ({ list: [] }),
    precreate: async (_token: string, params: { path: string }) => {
      capture.precreatePaths.push(params.path);
      return { uploadid: "up-1" };
    },
    locateupload: async (_token: string, path: string) => {
      capture.locatePaths.push(path);
      return "https://upload.example.com";
    },
    superfile2: async (_token: string, params: { path: string }) => {
      capture.superfilePaths.push(params.path);
    },
    create: async (_token: string, params: { path: string }) => {
      capture.createPaths.push(params.path);
      return 12345;
    },
  };

  const credentials = {
    withAccessToken: async <T>(fn: (token: string) => Promise<T>): Promise<T> =>
      fn("token-1"),
  };

  const storage = {
    get: async () => Buffer.from("fake-image-bytes"),
    deleteIfExists: async (key: string) => {
      deleteIfExistsKeys.push(key);
    },
  } as unknown as StorageService;

  const config = {
    get: (key: string) => (key === "BAIDU_APP_NAME" ? "photo-app" : undefined),
  };

  const queue = {} as never;

  const service = new NetdiskSyncService(
    prisma,
    baiduApi as never,
    credentials as never,
    storage,
    config as never,
    queue,
  );

  return {
    service,
    capture,
    updateData,
    deleteIfExistsKeys,
    deletedFailureWhere,
  };
}

describe("NetdiskSyncService.pushPhoto 落点", () => {
  test("普通租户 alice：推送路径含用户名 /library/alice/", async () => {
    const { service, capture, updateData, deleteIfExistsKeys } =
      makeSyncService({ tenantName: "alice" });

    await service.pushPhoto("photo-1");

    const expected = "/apps/photo-app/library/alice/pub001.jpg";
    expect(capture.precreatePaths).toEqual([expected]);
    expect(capture.locatePaths).toEqual([expected]);
    expect(capture.superfilePaths).toEqual([expected]);
    expect(capture.createPaths).toEqual([expected]);
    expect(updateData).toEqual([
      { netdiskFsId: "12345", netdiskPath: expected },
    ]);
    // 推送成功后删除本地暂存原件
    expect(deleteIfExistsKeys).toEqual(["photos/pub001/original.jpg"]);
  });

  test("主租户 admin：推送路径 /library/admin/", async () => {
    const { service, capture, updateData } = makeSyncService({
      tenantName: "admin",
      publicId: "mainpub",
      originalKey: "photos/mainpub/original.png",
    });

    await service.pushPhoto("photo-1");

    const expected = "/apps/photo-app/library/admin/mainpub.png";
    expect(capture.precreatePaths).toEqual([expected]);
    expect(capture.createPaths).toEqual([expected]);
    expect(updateData[0].netdiskPath).toBe(expected);
  });

  test("已同步照片（netdiskFsId 已设）：不再上传，仅清失败记录并清理残留原件", async () => {
    const {
      service,
      capture,
      updateData,
      deleteIfExistsKeys,
      deletedFailureWhere,
    } = makeSyncService({ tenantName: "alice", netdiskFsId: "999" });

    await service.pushPhoto("photo-1");

    expect(capture.precreatePaths).toEqual([]);
    expect(capture.createPaths).toEqual([]);
    expect(updateData).toEqual([]);
    expect(deletedFailureWhere).toEqual([{ photoId: { in: ["photo-1"] } }]);
    expect(deleteIfExistsKeys).toEqual(["photos/pub001/original.jpg"]);
  });
});
