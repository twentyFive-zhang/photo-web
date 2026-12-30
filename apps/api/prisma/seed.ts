import { PrismaClient } from "@prisma/client";

process.env.DATABASE_URL ??=
  "postgresql://photo:photo@localhost:5432/photo?schema=public";

const prisma = new PrismaClient();

// 后台零登录（JIANGLIUER-498）：不再创建 Admin 账号，种子数据仅保留站点设置单例。
try {
  await prisma.siteSetting.upsert({
    where: { id: "singleton" },
    update: {},
    create: {
      id: "singleton",
      siteName: "江流儿的奇奇怪怪收集站",
      siteDescription: "收集奇奇怪怪的瞬间与物件",
    },
  });

  console.log("Seeded site settings.");
} finally {
  await prisma.$disconnect();
}
