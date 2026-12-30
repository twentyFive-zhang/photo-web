-- 站点更名（JIANGLIUER-550）：江流儿摄影 → 江流儿的奇奇怪怪收集站。
-- 1) siteName 列默认值改为新站名（与 schema.prisma 对齐）；
-- 2) 存量站点设置单例从旧名迁到新名，并同步更新站点描述。
-- 幂等：重复执行时 UPDATE 只命中仍为旧名的行，已迁移的行不受影响。
ALTER TABLE "SiteSetting" ALTER COLUMN "siteName" SET DEFAULT '江流儿的奇奇怪怪收集站';
UPDATE "SiteSetting"
  SET "siteName" = '江流儿的奇奇怪怪收集站',
      "siteDescription" = '收集奇奇怪怪的瞬间与物件',
      "updatedAt" = CURRENT_TIMESTAMP
  WHERE "siteName" = '江流儿摄影';
