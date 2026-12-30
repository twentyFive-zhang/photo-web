import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  // 监听地址（可选）；未设置时 development/test 绑 127.0.0.1，production 绑 0.0.0.0
  HOST: z.string().optional(),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://photo:photo@localhost:5432/photo?schema=public"),
  REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
  SITE_URL: z.url().default("http://localhost:3000"),
  ADMIN_URL: z.url().default("http://localhost:5173/admin"),
  APP_ENCRYPTION_KEY: z.string().min(16).default("dev-only-encryption-key"),
  SWAGGER_ENABLED: z
    .string()
    .optional()
    .transform((value) => value !== "false"),
  SWAGGER_USER: z.string().default("admin"),
  SWAGGER_PASSWORD: z.string().optional(),
  BAIDU_APP_KEY: z.string().optional(),
  BAIDU_APP_SECRET: z.string().optional(),
  BAIDU_REDIRECT_URI: z.url().optional(),
  // 应用名 = 网盘里 /我的应用数据/{应用名}/ 的目录名；创建应用时填写的名称
  BAIDU_APP_NAME: z.string().optional(),
  COS_SECRET_ID: z.string().optional(),
  COS_SECRET_KEY: z.string().optional(),
  COS_BUCKET: z.string().optional(),
  COS_REGION: z.string().optional(),
  // 相对路径 = 同源 /media（dev 由 web/admin 代理到 API）；生产配 CDN 绝对地址
  CDN_BASE_URL: z.string().default("/media"),
  // 本地磁盘存储根目录（相对 API 进程 cwd）；生产 COS 部署后仅作上传暂存
  STORAGE_DIR: z.string().default("var/storage"),
  // 聊天消息保留天数（每日清理超过该天数的消息；默认 30，JIANGLIUER-567）
  CHAT_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  // 聊天室「常在客服」Dify Service API（JIANGLIUER-570）：服务端调 Dify chatflow；
  // 对应房间 key 缺失则该房间客服静默禁用并 warn。key 只存 VPS env，不进仓库/前端。
  DIFY_SERVICE_API_BASE: z.url().default("https://dify.jiangliuer.online/v1"),
  DIFY_FRONT_CHAT_API_KEY: z.string().optional(),
  DIFY_ADMIN_CHAT_API_KEY: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    throw new Error(`Invalid environment variables: ${parsed.error.message}`);
  }
  return parsed.data;
}
