-- 后台零登录（JIANGLIUER-498）：删除 Admin 账号表。
-- 后台访问边界改由 VPS Caddy 回环隧道承担：公网 /api/admin/* 一律 404，仅 127.0.0.1:8444 私有站点可达；
-- 公网仅 GET /api/admin/baidu/callback 精确豁免。
DROP TABLE "Admin";
