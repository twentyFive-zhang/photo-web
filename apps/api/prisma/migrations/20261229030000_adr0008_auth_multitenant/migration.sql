-- ADR 0008 后台内置登录 + 多租户 + 邀请码
-- 新增 Tenant / User / InviteCode；Photo / Album / Tag 加 tenantId 并回填主租户 admin；
-- Photo.sha256 唯一约束改 (tenantId, sha256)；Tag.name 唯一约束改 (tenantId, name)。

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('super_admin', 'user');

-- CreateTable: Tenant
CREATE TABLE "Tenant" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_name_key" ON "Tenant"("name");

-- 主租户 admin：存量数据全部归属该租户（username = admin）
INSERT INTO "Tenant" ("id", "name", "createdAt", "updatedAt")
VALUES ('tenant_admin', 'admin', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- CreateTable: User
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'user',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "tenantId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable: InviteCode
CREATE TABLE "InviteCode" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "usedById" TEXT,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InviteCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InviteCode_code_key" ON "InviteCode"("code");
CREATE INDEX "InviteCode_createdById_idx" ON "InviteCode"("createdById");

-- AddForeignKey
ALTER TABLE "InviteCode" ADD CONSTRAINT "InviteCode_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InviteCode" ADD CONSTRAINT "InviteCode_usedById_fkey" FOREIGN KEY ("usedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Album.tenantId：存量回填主租户
ALTER TABLE "Album" ADD COLUMN "tenantId" TEXT;
UPDATE "Album" SET "tenantId" = 'tenant_admin' WHERE "tenantId" IS NULL;
ALTER TABLE "Album" ALTER COLUMN "tenantId" SET NOT NULL;
CREATE INDEX "Album_tenantId_idx" ON "Album"("tenantId");
ALTER TABLE "Album" ADD CONSTRAINT "Album_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Photo.tenantId：存量回填主租户；sha256 唯一约束改 (tenantId, sha256)
ALTER TABLE "Photo" ADD COLUMN "tenantId" TEXT;
UPDATE "Photo" SET "tenantId" = 'tenant_admin' WHERE "tenantId" IS NULL;
ALTER TABLE "Photo" ALTER COLUMN "tenantId" SET NOT NULL;
DROP INDEX "Photo_sha256_key";
CREATE UNIQUE INDEX "Photo_tenantId_sha256_key" ON "Photo"("tenantId", "sha256");
CREATE INDEX "Photo_tenantId_idx" ON "Photo"("tenantId");
ALTER TABLE "Photo" ADD CONSTRAINT "Photo_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tag.tenantId：存量回填主租户；name 唯一约束改 (tenantId, name)
ALTER TABLE "Tag" ADD COLUMN "tenantId" TEXT;
UPDATE "Tag" SET "tenantId" = 'tenant_admin' WHERE "tenantId" IS NULL;
ALTER TABLE "Tag" ALTER COLUMN "tenantId" SET NOT NULL;
DROP INDEX "Tag_name_key";
CREATE UNIQUE INDEX "Tag_tenantId_name_key" ON "Tag"("tenantId", "name");
CREATE INDEX "Tag_tenantId_idx" ON "Tag"("tenantId");
ALTER TABLE "Tag" ADD CONSTRAINT "Tag_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
