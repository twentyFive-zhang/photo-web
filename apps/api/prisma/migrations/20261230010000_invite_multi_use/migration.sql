-- 邀请码一码多人（JIANGLIUER-557）
-- 1) 新增 InviteRedemption 兑换记录表：一张邀请码可被多个新用户注册使用；
-- 2) 回填存量 InviteCode.usedById/usedAt 为兑换记录（关联对应用户与租户）；
-- 3) 移除 InviteCode.usedById/usedAt 单值使用字段（及旧外键）。
-- 说明：usedById 已为空（原 usedBy onDelete SetNull：该注册用户已被删除）的历史行
-- 无用户/租户可关联，不回填；新语义下按 0 次兑换处理（仍可继续使用）。

-- CreateTable
CREATE TABLE "InviteRedemption" (
    "id" TEXT NOT NULL,
    "inviteId" TEXT NOT NULL,
    "userId" TEXT,
    "tenantId" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InviteRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InviteRedemption_inviteId_userId_key" ON "InviteRedemption"("inviteId", "userId");
CREATE UNIQUE INDEX "InviteRedemption_inviteId_tenantId_key" ON "InviteRedemption"("inviteId", "tenantId");
CREATE INDEX "InviteRedemption_inviteId_idx" ON "InviteRedemption"("inviteId");
CREATE INDEX "InviteRedemption_tenantId_idx" ON "InviteRedemption"("tenantId");

-- AddForeignKey
ALTER TABLE "InviteRedemption" ADD CONSTRAINT "InviteRedemption_inviteId_fkey" FOREIGN KEY ("inviteId") REFERENCES "InviteCode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InviteRedemption" ADD CONSTRAINT "InviteRedemption_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InviteRedemption" ADD CONSTRAINT "InviteRedemption_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 回填存量：历史上已使用的邀请码 → 兑换记录（id 由邀请码 id 派生，保证唯一）
INSERT INTO "InviteRedemption" ("id", "inviteId", "userId", "tenantId", "usedAt")
SELECT 'invite_redemption_' || i."id", i."id", i."usedById", u."tenantId", COALESCE(i."usedAt", i."createdAt")
FROM "InviteCode" i
JOIN "User" u ON u."id" = i."usedById"
WHERE i."usedById" IS NOT NULL;

-- 移除单值使用字段（回填完成后）
ALTER TABLE "InviteCode" DROP CONSTRAINT "InviteCode_usedById_fkey";
ALTER TABLE "InviteCode" DROP COLUMN "usedById",
DROP COLUMN "usedAt";
