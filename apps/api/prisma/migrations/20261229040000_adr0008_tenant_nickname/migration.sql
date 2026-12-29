-- ADR 0008 修订：租户昵称（展示名，允许中文；为空时展示回落用户名 name）。
-- 存量租户保持 NULL；不要求唯一，不改变租户名/用户名规则。
ALTER TABLE "Tenant" ADD COLUMN "nickname" TEXT;
