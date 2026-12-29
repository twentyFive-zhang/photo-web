import { displayNameOf, MAIN_TENANT_NAME } from "@photo/shared";
import type { PrismaService } from "../prisma/prisma.service.js";

/** 取主租户（admin）id：存量数据与超管网盘导入照片的归属租户。 */
export async function getMainTenantId(prisma: PrismaService): Promise<string> {
  const tenant = await prisma.tenant.findUnique({
    where: { name: MAIN_TENANT_NAME },
    select: { id: true },
  });
  if (!tenant) {
    throw new Error(
      `主租户 ${MAIN_TENANT_NAME} 不存在（请确认迁移 / 启动 bootstrap 已完成）`,
    );
  }
  return tenant.id;
}

/** 公开接口作者展示名：主租户不显示（保持原站观感）；其余租户昵称优先、空则回落用户名。 */
export function publicAuthorOf(tenant: {
  name: string;
  nickname: string | null;
}): string | null {
  return tenant.name === MAIN_TENANT_NAME
    ? null
    : displayNameOf(tenant.nickname, tenant.name);
}
