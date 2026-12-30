/** 已对应租户的展示文案：租户名 + 昵称（格式 `alice（小明）`）；未设置昵称只显示租户名。 */
export function formatInviteTenant(tenant: {
  name: string;
  nickname: string | null;
}): string {
  return tenant.nickname ? `${tenant.name}（${tenant.nickname}）` : tenant.name;
}
