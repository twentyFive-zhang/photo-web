import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: "/admin/",
  // 读取仓库根目录的 .env（VITE_PUBLIC_BASE_URL 等客户端可见变量）
  envDir: "../..",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./src"),
    },
  },
  server: {
    // 默认只绑本机回环（dev 不暴露局域网）；需要 LAN 访问时显式 `vite --host`
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
        // 聊天 WebSocket（/api/chat/ws）经同一代理升级
        ws: true,
        // 透传原始 Host 到 X-Forwarded-Host，供 API 同源 CSRF 校验（含 --host 局域网）
        xfwd: true,
      },
      "/media": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
        xfwd: true,
      },
    },
  },
});
