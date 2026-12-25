import { timingSafeEqual } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import swaggerUi from "swagger-ui-express";
import { AppModule } from "./app.module.js";
import { buildOpenApiDocument } from "./openapi.js";
import { StorageService } from "./storage/storage.service.js";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.setGlobalPrefix("api");

  const config = app.get(ConfigService);
  const siteUrl = config.get<string>("SITE_URL", "http://localhost:3000");
  const adminUrl = config.get<string>(
    "ADMIN_URL",
    "http://localhost:5173/admin",
  );
  const adminOrigin = new URL(adminUrl).origin;
  const nodeEnv = config.get<string>("NODE_ENV", "development");

  app.enableCors({
    origin: [siteUrl, adminOrigin],
  });

  // 后台零登录后的 CSRF 防线：仅针对 /api/admin/* 的写请求——
  // 显式白名单（ADMIN_URL；非生产另含 vite dev origin）或同源（Origin host 等于
  // X-Forwarded-Host / Host，且 hostname 限回环/非生产内网，覆盖 vite --host 局域网
  // 与隧道端口别名）放行；无 Origin（curl / 隧道命令行）放行；不依赖 Referer。
  const isProduction = nodeEnv === "production";
  const allowedAdminOrigins = new Set([new URL(adminUrl).origin]);
  if (!isProduction) {
    allowedAdminOrigins.add("http://localhost:5173");
    allowedAdminOrigins.add("http://127.0.0.1:5173");
  }
  app.use("/api/admin", (req: Request, res: Response, next: NextFunction) => {
    if (req.method === "GET" || req.method === "HEAD") {
      next();
      return;
    }
    const origin = req.headers.origin;
    if (origin) {
      const originUrl = parseOrigin(origin);
      const sameHost =
        originUrl !== null &&
        isAllowedSameOriginHostname(originUrl.hostname, isProduction) &&
        [req.headers["x-forwarded-host"], req.headers.host].some((value) => {
          const host = firstHeaderHost(value);
          return host !== undefined && host === originUrl.host;
        });
      if (
        originUrl === null ||
        (!allowedAdminOrigins.has(originUrl.origin) && !sameHost)
      ) {
        res.status(403).json({ statusCode: 403, message: "跨源请求被拒绝" });
        return;
      }
    }
    next();
  });

  // 生产环境在 Caddy 反代后面，信任第一层代理以获得真实 IP（限流依赖）
  if (nodeEnv === "production") {
    const expressInstance = app.getHttpAdapter().getInstance();
    expressInstance.set("trust proxy", 1);
  }

  // 本地存储的公开文件（rendition / 原件）；M6 换 COS + CDN 后由 CDN 回源
  // biome-ignore lint/correctness/useHookAtTopLevel: NestJS 静态资源挂载方法，非 React hook
  app.useStaticAssets(app.get(StorageService).rootPath, { prefix: "/media" });

  if (config.get<boolean>("SWAGGER_ENABLED", true)) {
    const swaggerUser = config.get<string>("SWAGGER_USER", "admin");
    const swaggerPassword = config.get<string>("SWAGGER_PASSWORD");

    if (nodeEnv === "production" && !swaggerPassword) {
      throw new Error(
        "SWAGGER_PASSWORD is required when Swagger is enabled in production",
      );
    }

    const auth = swaggerPassword
      ? basicAuth(swaggerUser, swaggerPassword)
      : (_req: Request, _res: Response, next: NextFunction) => next();

    const document = buildOpenApiDocument();
    app.use("/api/docs", auth, swaggerUi.serve, swaggerUi.setup(document));
    app.use("/api/docs-json", auth, (_req: Request, res: Response) => {
      res.json(document);
    });
  }

  const port = config.get<number>("PORT", 3001);
  // 非生产默认只绑本机回环（dev 不暴露局域网）；生产绑 0.0.0.0（Caddy 容器经
  // host.docker.internal 访问 API）。可用可选 HOST 环境变量覆盖。
  const host =
    config.get<string>("HOST") ||
    (nodeEnv === "production" ? "0.0.0.0" : "127.0.0.1");
  await app.listen(port, host);
}

function basicAuth(username: string, password: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Basic ")) {
      res.setHeader("WWW-Authenticate", 'Basic realm="API docs"');
      res.status(401).send("Authentication required");
      return;
    }

    const [user, pass] = Buffer.from(header.slice(6), "base64")
      .toString()
      .split(":");

    if (safeEqual(user, username) && safeEqual(pass, password)) {
      next();
      return;
    }

    res.setHeader("WWW-Authenticate", 'Basic realm="API docs"');
    res.status(401).send("Authentication required");
  };
}

/** 解析 Origin 头；畸形、`null` 或非 http(s) 一律返回 null（按跨源拒绝）。 */
function parseOrigin(value: string): URL | null {
  try {
    const url = new URL(value);
    if (
      url.origin === "null" ||
      (url.protocol !== "http:" && url.protocol !== "https:")
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

/** 取 X-Forwarded-Host / Host 的首个值并规范为小写，用于与 URL.host 比较。 */
function firstHeaderHost(
  value: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const host = raw?.split(",")[0]?.trim().toLowerCase();
  return host || undefined;
}

/** 回环主机名（WHATWG URL.hostname 已规范小写，IPv6 带方括号）。 */
const loopbackHostnames = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * 同源 host 放行前的主机名白名单：任意环境仅回环；非生产另允许私网 IPv4 字面量
 * 与 `*.local`。防止隧道开放期间可重绑域名（如 attacker.com → 127.0.0.1）靠同源分支写入。
 */
function isAllowedSameOriginHostname(
  hostname: string,
  isProduction: boolean,
): boolean {
  if (loopbackHostnames.has(hostname)) {
    return true;
  }
  if (isProduction) {
    return false;
  }
  return hostname.endsWith(".local") || isPrivateIPv4(hostname);
}

/** 判断规范化 IPv4 hostname 是否属于 RFC1918 / 链路本地私网段。 */
function isPrivateIPv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return false;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return false;
    }
    const value = Number(part);
    if (value > 255) {
      return false;
    }
    octets.push(value);
  }
  const [a, b] = octets;
  if (a === undefined || b === undefined) {
    return false;
  }
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

function safeEqual(value: string | undefined, expected: string): boolean {
  if (value === undefined) {
    return false;
  }

  const left = Buffer.from(value);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

await bootstrap();
