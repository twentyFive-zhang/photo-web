import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConfigService } from "@nestjs/config";
import { StorageService } from "./storage.service.js";

/** StorageService.list（孤儿对象清理用）：按目录+文件名前缀列出 key 与 mtime。 */
describe("StorageService.list", () => {
  let root: string;
  let storage: StorageService;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "photo-storage-test-"));
    storage = new StorageService({
      get: (key: string, fallback?: unknown) =>
        key === "STORAGE_DIR" ? root : fallback,
    } as unknown as ConfigService);
    await storage.put("settings/social-qr-a.png", Buffer.from("a"));
    await storage.put("settings/social-qr-b.webp", Buffer.from("b"));
    await storage.put("settings/wechat-qr-c.png", Buffer.from("c"));
    await storage.put("photos/p1/thumb.webp", Buffer.from("p"));
    const fixed = new Date("2026-01-01T00:00:00.000Z");
    await utimes(join(root, "settings/social-qr-a.png"), fixed, fixed);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("按前缀列出同目录匹配文件及最后修改时间，忽略其他文件", async () => {
    const files = await storage.list("settings/social-qr-");
    expect(files.map((file) => file.key).sort()).toEqual([
      "settings/social-qr-a.png",
      "settings/social-qr-b.webp",
    ]);
    const a = files.find((file) => file.key === "settings/social-qr-a.png");
    expect(a?.lastModified.getTime()).toBe(
      new Date("2026-01-01T00:00:00.000Z").getTime(),
    );
  });

  test("目录不存在返回空数组", async () => {
    expect(await storage.list("missing/social-qr-")).toEqual([]);
  });
});
