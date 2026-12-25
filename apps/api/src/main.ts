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

  // 后台零登录后的 CSRF 防线：仅针对 /api/admin/* 的写请求——带 Origin 必须命中白名单，
  // 无 Origin（curl / 隧道命令行）放行；不依赖 Referer。
  const allowedAdminOrigins = new Set(
    [adminUrl, siteUrl, "http://localhost:5173", "http://127.0.0.1:5173"].map(
      (value) => new URL(value).origin,
    ),
  );
  app.use("/api/admin", (req: Request, res: Response, next: NextFunction) => {
    if (req.method === "GET" || req.method === "HEAD") {
      next();
      return;
    }
    const origin = req.headers.origin;
    if (origin && !allowedAdminOrigins.has(normalizeOrigin(origin))) {
      res.status(403).json({ statusCode: 403, message: "跨源请求被拒绝" });
      return;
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

function normalizeOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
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
