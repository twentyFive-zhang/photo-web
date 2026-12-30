import type { Dirent } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Injectable } from "@nestjs/common";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ConfigService } from "@nestjs/config";

/**
 * 存储抽象：M3 用本地磁盘（root 目录 + /media 静态服务）。
 * M6 部署时替换为 COS 实现，接口不变。
 * key 形如 `photos/{publicId}/thumb.webp`，不含 media 前缀。
 */
@Injectable()
export class StorageService {
  private readonly root: string;
  private readonly baseUrl: string;

  constructor(config: ConfigService) {
    this.root = resolve(config.get<string>("STORAGE_DIR", "var/storage"));
    this.baseUrl = config
      .get<string>("CDN_BASE_URL", "/media")
      .replace(/\/+$/, "");
  }

  /** 静态服务挂载点（main.ts 使用）。 */
  get rootPath(): string {
    return this.root;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const target = join(this.root, key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }

  /** 读取存储内容（网盘上行推送原件用）。 */
  async get(key: string): Promise<Buffer> {
    return readFile(join(this.root, key));
  }

  /**
   * 删除单个文件：不存在时忽略；其他错误抛出，由调用方决定是否记日志
   * （暂存原件推送成功后的删除属 best-effort，失败只记日志，ADR 0005）。
   */
  async deleteIfExists(key: string): Promise<void> {
    const target = join(this.root, key);
    try {
      await unlink(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  /** 尽力删除：文件不存在时忽略；删除后若父目录为空则一并移除。 */
  async deleteMany(keys: string[]): Promise<void> {
    const dirs = new Set<string>();
    await Promise.all(
      keys.map((key) => {
        const target = join(this.root, key);
        dirs.add(dirname(target));
        return unlink(target).catch(() => undefined);
      }),
    );
    await Promise.all(
      [...dirs].map((dir) => rmdir(dir).catch(() => undefined)),
    );
  }

  publicUrl(key: string): string {
    return `${this.baseUrl}/${key}`;
  }

  /**
   * 列出指定 key 前缀（同一目录 + 文件名前缀）的文件及其最后修改时间，
   * 用于清理未保存引用的孤儿对象；目录不存在返回空数组。
   */
  async list(
    prefix: string,
  ): Promise<Array<{ key: string; lastModified: Date }>> {
    const dirRel = dirname(prefix);
    const namePrefix = basename(prefix);
    const dir = join(this.root, dirRel);
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
    const results: Array<{ key: string; lastModified: Date }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.startsWith(namePrefix)) continue;
      const info = await stat(join(dir, entry.name));
      const key =
        dirRel === "."
          ? entry.name
          : `${dirRel.replaceAll("\\", "/")}/${entry.name}`;
      results.push({ key, lastModified: info.mtime });
    }
    return results;
  }
}
