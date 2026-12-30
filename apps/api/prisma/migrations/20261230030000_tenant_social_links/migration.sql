-- 租户级社交平台（JIANGLIUER-562）
-- Tenant 增加 socialLinks：结构与 SiteSetting.socialLinks 相同（{ platform, username, qrKey }[]），
-- 与站点级社交平台互不影响；租户平台二维码 key 前缀 tenants/<tenantId>/social-qr-。
ALTER TABLE "Tenant" ADD COLUMN "socialLinks" JSONB;
