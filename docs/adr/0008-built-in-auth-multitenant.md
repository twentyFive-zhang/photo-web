# 后台内置登录 + 多租户 + 邀请码：把公网后台边界收回应用层（取代零鉴权）

取代 homelab 仓库 ADR-0007 的「公网同源 `/admin/` 后台零鉴权」部署边界：后台不再裸奔，改为应用内登录 + 多租户账号体系。ADR 0006 的「系统永不删网盘文件」「目录结构无语义」继续有效，但母版落点加 `{username}/` 层；ADR 0007 的三 tab 弹窗对租户收窄为两个 tab（隐藏「网盘选」）。

## 决策

### 账户与租户模型

- **两种角色**：`super_admin`（超管，最高级）与 `user`（普通租户），结构预留扩展。
- **每个注册用户 = 一个独立租户**（1:1，租户名 = 用户名）；租户间后台数据完全隔离。默认主租户 `admin` 拥有全部存量数据。
- **用户名规范**：注册时统一转小写，3–20 位 `[a-z0-9_]`，全局唯一（大小写不敏感），登录大小写不敏感，注册后不可改名；删除租户后用户名永久占位、不可复用。用户名继续充当登录账号、网盘目录名与删除二次确认凭据；中文显示需求由租户**昵称**承担（见下「昵称」修订）。
- **新增表**：`Tenant`（含删除占位）、`User`（`passwordHash`、`role`、`mustChangePassword`、`disabled`）、`InviteCode`；`Photo` / `Album` / `Tag` 加 `tenantId`。
- **存量数据**：全部归主租户；`Photo.sha256` 由全局 `@unique` 改为 `(tenantId, sha256)` 复合唯一（不同租户可各存同图，不泄漏存在性）；`publicId` 仍全局唯一。
- **归属不变量**：照片归属租户创建后不可变；专辑归创建者所在租户；**照片只能加入同租户专辑**（超管也不能跨租户挑图，避免租户照片混入主租户公开专辑）。

### 昵称（2026-12-29 修订，JIANGLIUER-540）

- **目的**：租户希望用中文名展示，但用户名继续作为稳定 ASCII 标识（登录、网盘目录、删除确认、唯一占位）不变；因此新增租户级展示字段而非放开用户名。
- **数据模型**：`Tenant.nickname String?`（可空；迁移 `20261229040000_adr0008_tenant_nickname`）；存量租户为 `NULL`。不要求唯一，不改变租户名/用户名规则。
- **规范化与校验**（`@photo/shared` 的 `nicknameSchema`，注册与修改共用）：可选；NFC + trim；空串/全空白 = 清除（入库 `NULL`）；1–20 个 Unicode 码点（`[...v].length`，中文/单码点 emoji 各算 1）；拒绝 `\p{C}`（控制、零宽/格式、代理、私用、未分配）、双向控制字符（U+061C、U+202A–202E、U+2066–2069，含 ZWJ 组合 emoji）及常见不可见填充/空白符号（U+115F、U+1160、U+2800、U+3164、U+FFA0），并要求至少含一个可见基础字符（纯组合符号如 U+0301/U+FE0F 拒绝）；拒绝与保留名 `admin` 忽略大小写/全半角兼容形式（NFKC + lower）相同；其余可见字符（中英文、数字、空格、标点、单码点 emoji）允许；允许与其他用户名相同。同形异码（如西里尔字母 `а`）不做 confusable 折叠，属已知残余风险。
- **展示回落**：所有展示统一 `nickname || username`（`displayNameOf`）。接口返回原始字段：`AuthUser.nickname`（登录/注册/me 等）、`UserSummary.nickname`、`Album.ownerNickname` / `Photo.ownerNickname`（`ownerUsername` 保留）、`Invite.createdByNickname` / `Invite.tenants[].nickname`。
- **公开站作者**：`author = 昵称优先、回落用户名`；主租户 `admin` 仍恒为 `null`（即便设置了昵称也不显示）。
- **注册**：邀请码注册第二步新增可选「昵称」输入（maxLength 20，留空显示用户名）。
- **修改**：新增 `PATCH /api/admin/auth/profile`（body `{ nickname }`，返回 `AuthUser`；仅本人、非超管专属、首次改密前被守卫 403）；后台新增 `/profile`「个人资料」页（只读用户名 + 昵称输入，空保存 = 清除），顶栏当前显示名改为跳「个人资料」的链接；「修改密码」页独立保留。超管用户管理页仍以用户名识别账号并附加显示昵称。
- **不变项**：登录账号、删除确认 `confirmUsername`、网盘落点 `library/{username}/`、用户名唯一占位全部仍用 `username`；公开/后台所有展示点只换显示文本，不改权限与租户隔离。

### 初始化与安全

- **启动 bootstrap**：`User` 表为空 → 主租户下创建 `admin/123456`（scrypt 哈希、`mustChangePassword=true`）；只在空表时执行，不覆盖已有账号。
- **首次登录强制改密**：改密前只放行 `auth/me`、`auth/change-password`、`auth/logout`，其余 403；前端强跳 `/change-password`；改密后踢掉该账号其他 session（当前保留）。
- **密码规则**：≥ 6 位；哈希用 `node:crypto` scrypt（生产 `node dist/main.js`，不加新依赖）。
- **登录限速**：5 次/分钟/IP（`@nestjs/throttler`）；错误提示不泄漏敏感信息。

### 邀请码

- 任意已登录用户（含超管）可生成；每人同时最多 10 张可用（未撤销且未过期）；8 位大写字母数字随机。
- **一码多人**（2026-12-30 修订，JIANGLIUER-557）：同一张邀请码在未撤销且未过期期间可被任意多个新用户注册使用，每次注册在事务内新增一条 `InviteRedemption` 兑换记录（inviteId、userId、tenantId、usedAt；唯一约束 `(inviteId, userId)` / `(inviteId, tenantId)`）；不再用单个 `usedById/usedAt` 表达使用状态（存量已回填为兑换记录后移除）。
- **7 天过期**、可撤销（未撤销的均可撤销，含已有人使用过的；撤销后不能再被新用户使用，已注册租户不受影响）；状态优先级 `REVOKED` > `EXPIRED` > `USED`（已有 ≥1 条兑换记录，仍可继续使用）> `UNUSED`；列表显示状态 + 「已对应租户」（租户名 + 昵称，按兑换时间排序）+ 过期时间。
- 仅作注册准入，不绑定邀请人租户；普通用户只看/撤销自己的，超管可看/撤销全部。

### 登录 / 注册流程

- 未登录访问任意后台路由 → `/admin/login`；登录页含「账号密码登录」与「邀请码注册」。
- 注册两步：输入邀请码 → 后端校验（无效/过期/已撤销报错；已有人使用不阻断）→ 输入用户名、昵称（可选）+密码 → 创建独立租户 + 账号 + 兑换记录 → **自动登录**进自己后台。
- 登录成功且 `mustChangePassword` → 强跳改密页；否则进后台。

### 权限与菜单

- **超管**：全部功能；照片库显示全部租户照片（所有者标识 + 租户筛选）；可改元数据/删除任意租户照片、管理任意租户专辑；`/users` 用户/租户管理（列表、禁用/启用→立即踢 session、重置密码→超管设新密码并强制下次改密、删除→硬删 DB + 本地变体、二次确认输入用户名、网盘文件夹保留、用户名占位永不复用、「查看其照片」跳转筛选照片库）；`/invites` 全局邀请码。
- **普通租户导航**：专辑 / 邀请码 / 修改密码；顶栏显示名可点进「个人资料」（+退出）；隐藏 精选、网盘、站点设置、用户管理；「添加照片」弹窗只留「照片库」「本机上传」两个 tab（隐藏「网盘选」）。
- 标签按租户隔离（`Tag.tenantId`）；公开首页「精选」仅超管管理，且只从主租户照片里选。

### 上传与百度网盘

- 租户上传 = 专辑内「本机上传」，走现有管线：原图暂存本地 → 推网盘成功后删本地原件，本地保留 thumb/display 变体；推送失败留存原件 + 失败记录（仅超管可见可重试）。
- **网盘落点统一**：`/apps/{应用名}/library/{username}/{publicId}.{ext}`（主租户 username = `admin`）；现有主租户母版在 `library/{publicId}.{ext}` 原地不动（扫描按 fsId 兼容），仅新上传走新落点。
- 网盘页、扫描、全量推送、失败列表、网盘导入、百度授权/回调、托管文件、直传等全部仅超管（UI 隐藏 + 后端角色拦截）；超管网盘导入的照片归主租户。

### 公开站

- **租户可自行公开专辑**：恢复租户后台「分享/二维码」入口（PUBLIC / UNLISTED、查看/轮换 shareToken、二维码，能力同主租户）。
- **公开接口不再按租户过滤**：`GET /api/albums` 返回所有租户 visibility=PUBLIC 的专辑；`/albums/:publicId`、`/share/:shareToken` 按原语义对所有租户专辑开放；公开列表/详情显示作者展示名（昵称优先、回落用户名；主租户不显示作者标识，保持原站观感）。
- 公开站导航 / 首页精选仍只展示主租户；「精选」后台仍仅超管、且只从主租户照片里选。

### 路由 / 会话 / API

- SPA 新增：`/login`（登录 + 两步邀请码注册同页切换）、`/change-password`、`/profile`（个人资料：昵称）、`/invites`、`/users`（超管）；原有 `/featured`、`/netdisk`、`/settings` 仅超管；`/albums`、`/albums/$albumId` 双方可用。
- **免登录仅 4 个 API**：`POST /api/admin/auth/login`、邀请码校验、`POST /api/admin/auth/register`、`GET /api/admin/baidu/callback`；其余 `/api/admin/*` 未登录 401（含 `PATCH /api/admin/auth/profile`）。
- Session：cookie `photo_sid`（httpOnly、SameSite=Lax、prod Secure、7 天）+ Redis `photo:sess:<sid>`；logout 清 session；现有 CSRF Origin 检查与 CORS 保留。
- `/media/*` 静态公开维持现状（租户照片不出现在任何公开接口，URL 含随机 publicId 不可猜——记为已知残余风险）。

## 理由

- 公网后台零鉴权（homelab ADR-0007）下任何人知道 URL 即可写库；内置登录把边界收回应用层，邀请码给开放注册加门槛。
- 租户 = 独立租户 + 邀请码仅准入，隔离简单清晰；网盘按 `library/{username}/` 分目录，超管网盘页一树可见，扫描机制无需改动。
- 租户可自行公开专辑，公开站从纯个人作品集扩展为多租户画廊，但不改首页 / 精选的主租户叙事。

## 代价

- 新增 `Tenant` / `User` / `InviteCode` 表与全量租户过滤：每个 admin 接口需加租户作用域守卫与测试。
- `Photo.sha256` 复合唯一；删除租户清理本地文件为破坏性操作（二次确认）。
- 租户母版进超管百度网盘（同一账号，按用户名分目录）。
- 存量母版与 `library/admin/` 新文件并存（路径无语义，无兼容影响）。

2026-12-29 经 grilling 决策会确定全部分支（Q1–Q28 拍板）；实现随本 ADR 同步落地。
2026-12-29 经 `/grill-me 租户的用户名可以带中文` 修订：不改用户名规则，新增租户昵称（JIANGLIUER-540）。
