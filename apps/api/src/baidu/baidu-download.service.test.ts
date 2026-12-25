import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type INestApplicationContext, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import "reflect-metadata";

/**
 * BaiduDownloadService 真实 Nest DI 回归（JIANGLIUER-508）。
 *
 * bun 直接跑 TS 源不会发射 design:paramtypes，所以先按项目 tsconfig.build.json
 * 用 tsc 编到临时目录，再对编译产物起真实 Nest 容器：
 * - 修复前：类缺 @Injectable 且无 design:paramtypes，Nest 零参构造，
 *   downloadByFsId 抛 `Cannot read properties of undefined (reading 'getValidAccessToken')`；
 * - 修复后：按 paramtypes 注入 BaiduApiService / BaiduCredentialService 替身，下载成功。
 */

const API_ROOT = resolve(import.meta.dir, "../..");
const OUT_DIR = join(API_ROOT, "var", `baidu-download-di-test-${process.pid}`);

interface CompiledDownloadService {
  downloadByFsId(
    fsId: number,
  ): Promise<{ buffer: Buffer; path: string | null }>;
}

type CompiledToken = new (...args: never[]) => unknown;

interface Call {
  method: string;
  args: unknown[];
}

function findTsc(): string {
  const candidates = [
    join(API_ROOT, "node_modules", ".bin", "tsc"),
    join(API_ROOT, "..", "..", "node_modules", ".bin", "tsc"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error("找不到本地 tsc，请先 bun install");
  }
  return found;
}

let app: INestApplicationContext | undefined;
let DownloadServiceToken: CompiledToken;
let ApiToken: CompiledToken;
let CredentialToken: CompiledToken;
let downloadService: CompiledDownloadService;
const calls: Call[] = [];

beforeAll(async () => {
  mkdirSync(OUT_DIR, { recursive: true });
  const compiled = spawnSync(
    findTsc(),
    [
      "-p",
      "tsconfig.build.json",
      "--outDir",
      OUT_DIR,
      "--incremental",
      "false",
    ],
    { cwd: API_ROOT, encoding: "utf8" },
  );
  if (compiled.status !== 0) {
    throw new Error(
      `tsc 编译 apps/api 失败：\n${compiled.stdout}\n${compiled.stderr}`,
    );
  }

  const downloadModule = (await import(
    pathToFileURL(join(OUT_DIR, "baidu", "baidu-download.service.js")).href
  )) as { BaiduDownloadService: CompiledToken };
  const apiModule = (await import(
    pathToFileURL(join(OUT_DIR, "baidu", "baidu-api.service.js")).href
  )) as { BaiduApiService: CompiledToken };
  const credentialModule = (await import(
    pathToFileURL(join(OUT_DIR, "baidu", "baidu-credential.service.js")).href
  )) as { BaiduCredentialService: CompiledToken };

  DownloadServiceToken = downloadModule.BaiduDownloadService;
  ApiToken = apiModule.BaiduApiService;
  CredentialToken = credentialModule.BaiduCredentialService;

  const fakeApi = {
    filemetas: async (accessToken: string, fsIds: number[]) => {
      calls.push({ method: "filemetas", args: [accessToken, fsIds] });
      return [
        {
          fs_id: fsIds[0],
          dlink: "https://example.invalid/dlink",
          path: "/apps/photo/library/a.jpg",
        },
      ];
    },
    download: async (dlink: string, accessToken: string) => {
      calls.push({ method: "download", args: [dlink, accessToken] });
      return Buffer.from("image-bytes");
    },
  };
  const fakeCredentials = {
    getValidAccessToken: async () => {
      calls.push({ method: "getValidAccessToken", args: [] });
      return "fake-access-token";
    },
  };

  class DiRegressionModule {}
  Module({
    providers: [
      DownloadServiceToken,
      { provide: ApiToken, useValue: fakeApi },
      { provide: CredentialToken, useValue: fakeCredentials },
    ],
  })(DiRegressionModule);

  app = await NestFactory.createApplicationContext(DiRegressionModule, {
    logger: false,
  });
  downloadService = app.get<CompiledDownloadService>(DownloadServiceToken);
}, 30_000);

afterAll(async () => {
  await app?.close();
  rmSync(OUT_DIR, { recursive: true, force: true });
});

describe("BaiduDownloadService 真实 Nest DI（JIANGLIUER-508）", () => {
  test("tsc 编译产物带 design:paramtypes 元数据", () => {
    expect(
      Reflect.getMetadata("design:paramtypes", DownloadServiceToken),
    ).toEqual([ApiToken, CredentialToken]);
  });

  test("容器注入依赖后 downloadByFsId 正常走完取 token → filemetas → download", async () => {
    calls.length = 0;

    const result = await downloadService.downloadByFsId(12345);

    expect(result).toEqual({
      buffer: Buffer.from("image-bytes"),
      path: "/apps/photo/library/a.jpg",
    });
    expect(calls).toEqual([
      { method: "getValidAccessToken", args: [] },
      { method: "filemetas", args: ["fake-access-token", [12345]] },
      {
        method: "download",
        args: ["https://example.invalid/dlink", "fake-access-token"],
      },
    ]);
  });
});
