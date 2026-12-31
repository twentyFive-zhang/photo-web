# 租户后台 Dify WebApp 聊天助手：脚本嵌入 + 前端注入租户用户名与昵称

在照片站多租户（ADR 0008）基础上，为所有已登录租户（含超管）提供 Dify chatflow 聊天入口：直接复用已建好的 Dify WebApp，不走照片站后端 `/v1` 代理。

## 决策

- **复用已有 Dify chatflow app**「你在找我吗」（`advanced-chat`；WebApp token `fzjw6WEGnZ4HVFSp`，链接 `https://dify.jiangliuer.online/chat/fzjw6WEGnZ4HVFSp`），采用 Dify「嵌入网站」第二种方式 **scripts 脚本嵌入**（`embed.min.js` + `window.difyChatbotConfig`）在后台全局加载右下角悬浮聊天气泡。
- **全局加载范围**：admin SPA 内所有已登录租户（含超管）在任意后台页面可见；未登录/登出不加载；不新增导航页/路由（此前的「AI 助手页」由全局悬浮气泡取代）。
- **聊天窗口宽度**：由 admin 静态 CSS（`apps/admin/src/index.css`）用 `!important` 覆盖 Dify 内联宽度实现视口自适应——桌面 `clamp(24rem, 34vw, 36rem)`，展开态 `clamp(24rem, 48vw, 40rem)`，`≤640px` 为 `min(calc(100vw - 2rem), calc(100% - 2rem))`；不依赖 embed 配置或 resize 脚本。
- **HTTPS 与 URL**：base URL 必须 `https://dify.jiangliuer.online`（后台为 HTTPS，http 会被浏览器混合内容拦截）；`routeSegment: 'chat'`；token 即 WebApp token。
- **用户名与昵称注入**：登录后从 `GET /admin/auth/me` 取值（ADR 0008 修订：`nickname` 为租户展示昵称，可能为 `null`），在注入脚本前写：
  - `window.difyChatbotConfig = { token, baseUrl, routeSegment: 'chat', inputs: { username, nickname: nickname || username }, systemVariables: { user_id: username } }`
  - `username` / `systemVariables.user_id` 仍为稳定小写租户名（作标识）；`nickname` 为展示称呼，未设置时回落用户名（`displayNameOf`）。
  - 再动态插入 `<script src="{baseUrl}/embed.min.js" id="{token}" defer>`；登出时清理气泡 DOM/脚本/全局配置（或跳 `/login` 整页重建）；超管登录同样按 `nickname || username` 注入（主租户未设昵称时即 `admin`；`username` / `user_id` 恒为 `admin`）；未配置 env 不加载。
- **chatflow 侧改动**（已完成，2026-12-29）：开始节点新增隐藏输入变量 `username` 与 `nickname`（均 text-input、Hidden、非必填、默认空，max_length 48），已发布新版本（published workflow `42e4e1a4-eb58-49a5-b247-ae230f567c9c`，app `c95c67c2-509a-4ef8-a950-b3fe7d4b2627`）；`memory` 会话变量保留。**prompt 未改动**（当前 prompt 未引用 username/nickname；后续如需称呼可引用 `{{#start.nickname#}}` 或 `{{#sys.user_id#}}`）。
- **会话 / 历史**：复用 Dify WebApp 自带会话管理（Dify/浏览器侧保存，不跨设备）；照片站不存聊天记录、不做历史页。
- **配置**：admin 构建期 env（Vite `envDir` = 仓库根 `.env`）：`VITE_DIFY_BASE_URL`（`https://dify.jiangliuer.online`）、`VITE_DIFY_WEBAPP_TOKEN`（`fzjw6WEGnZ4HVFSp`），写入 `.env.example`；改动需重新构建部署。
- **失败形态**：Dify 不可达（Mac 休眠 / Docker 停 → 502）或脚本加载失败 → 气泡不出现，后台其他功能不受影响（静默失败）；未配置 token/baseUrl 不注入。
- **安全口径**：WebApp 嵌入下用户名/昵称由前端注入、租户可在浏览器控制台篡改；Dify WebApp URL 本身公开（不登录照片站也能直接聊）。`username` / `nickname` **仅作称呼/上下文，不得用于鉴权或返回租户私密数据**；照片站入口只对已登录租户展示。

## 理由

- 复用已建好的 chatflow 与 Dify WebApp 原生会话/流式/UI，零后端代理、零 API key 管理；改 flow 只在 Dify 控制台。
- 全局悬浮气泡对租户零导航成本；前端从 `/auth/me` 取用户名注入是 WebApp 嵌入下的唯一可行方式（Dify WebApp 侧对 username 无服务端校验）。

## 代价 / 已知风险

- 用户名可被租户篡改；WebApp 公开 URL 可被站外直接访问聊天。若未来 chatflow 需要按租户返回私密数据，必须改为照片站后端代理 `/v1/chat-messages`（应用 API key 服务端保管、从 session 注入 `user`/`inputs`）。
- chatflow 开始节点隐藏变量（`username` + `nickname`）已手工添加并重新发布；换 app/重建 chatflow 时需保留，否则嵌入传 inputs 不生效。
- Dify 挂在 Mac（休眠/Docker 停 → 502）时助手不可用，静默降级。
- 构建期 env：换 app/token 需重新构建 admin。
- 宽度 CSS 覆盖依赖现网 `embed.min.js` 的 DOM id 与展开态内联样式字面量 `width: 48%`（`[style*="width: 48%"]`）；Dify 升级若改 id/展开比例/改用 class，展开态规则会静默失配退回常态宽度（不报错不溢出），升级后需复验。

2026-12-29 经 grilling 决策会确定全部分支（WebApp 嵌入轮 Q9–Q14 拍板）；实现随本 ADR 同步落地。

## 实现注记（JIANGLIUER-538）

- 前端实现：`apps/admin/src/lib/dify-chat.ts`（env 解析、config 组装、注入/清理控制器与浏览器 DOM 适配）、`apps/admin/src/lib/use-dify-chat-widget.ts`（`useDifyChatWidget(user)` 在 `AdminShell` 挂载，登录页在 user 为空时 `cleanupDifyChatWidget()` 清理），单测 `apps/admin/src/lib/dify-chat.test.ts`。清理范围：气泡按钮/窗口 DOM、embed 注入的 `<style>`、`<script>` 标签与 `window.difyChatbotConfig`。
- `window.difyChatbotConfig` 在决策字段之外补 `dynamicScript: true`：实测现网 `embed.min.js` 以 `p?.dynamicScript ? e() : document.body.onload = e` 选择初始化时机，后台 SPA 运行时动态插入脚本时 body load 早已触发，不置该标志气泡不会初始化（未改 ADR 决策字段语义，仅动态插入必需开关）。
- 昵称修订（JIANGLIUER-540）：`inputs` 为 `{ username, nickname }`，`username` 与 `systemVariables.user_id` 仍取 `user.username`（稳定标识），`nickname` 取 `user.nickname || user.username`（空/纯空白回落用户名）。
- chatflow 侧前置（已完成，2026-12-29）：Dify 编辑器给「开始」节点新增隐藏输入变量 `username`、`nickname`（均 text-input、Hidden、非必填）并重新发布；prompt 当前未引用这两个变量，后续如需展示称呼可引用 `{{#start.nickname#}}` 再发布。
- 悬浮球竖排与底部安全间距（JIANGLIUER-575）：后台右下角 Dify 气泡贴角（`bottom/right: 1rem`，由 `index.css` 的 CSS 变量 `--dify-chatbot-bubble-button-{bottom,right}` 声明，不写按钮 id 字面量），聊天室球改 `bottom-right` 并抬到其上方 12px（`bottomOffset={56}` → 距底 `4.75rem`，右缘 `right-4` 同为 `1rem` 对齐）；两面板底缘统一 `8.5rem`（`index.css` 用 `!important` 覆盖 Dify 窗口内联 `bottom`，`max-height: calc(100dvh - 8.5rem - 1rem)`，展开态同时归零内联 `min-height` 防短屏顶出）；`AdminShell` 根容器 `pb-36` 预留主内容底部安全间距，避免悬浮球遮挡末行可交互元素。
- 弹窗 fixed 粘附与移动端底部 Drawer（JIANGLIUER-579，取代 575 的 `8.5rem` 底距覆盖）：Dify 窗口从 `position: absolute`（随文档滚动）改为 `position: fixed` 相对视口粘附在 Dify 气泡上方 12px（`bottom: calc(var(--dify-chatbot-bubble-button-bottom, 1rem) + var(--dify-chatbot-bubble-button-height, 48px) + 12px)` = `4.75rem`，`right: var(--dify-chatbot-bubble-button-right, 1rem)`，`top/left: auto`；`max-height: calc(100dvh - 4.75rem - 1rem)`，展开态同样 fixed），打开/关闭不改 scrollY、不产生页面溢出；`≤640px` 时 Dify 窗口改底部抽屉（`height: min(85dvh, 640px)`、贴底、顶部圆角、`body::after` 半透明遮罩 + 点遮罩触发 Dify 气泡按钮关闭，抽屉打开时 Dify 气泡抬到上沿之上）；聊天室 `ChatWidget` 在 `≤640px` 改为同规格底部 drawer（portal 到 `document.body`、锁背景滚动、Esc/遮罩/X 关闭、输入区留 `env(safe-area-inset-bottom)`），移动 drawer 打开时根容器带 `data-drawer-open="true"`，`index.css` 借此把 Dify 气泡移出视口；桌面端（>640px）行为不变。
