/**
 * 租户后台 Dify WebApp 悬浮聊天助手（ADR 0009）：scripts 脚本嵌入。
 *
 * 已登录时先写入 `window.difyChatbotConfig`，再动态插入
 * `<script src="{baseUrl}/embed.min.js" id="{token}" defer>`；
 * 登出/清理时移除气泡 DOM、embed 注入的 `<style>`、脚本标签与全局配置。
 * 构建期 env 任一缺失/为空或 baseUrl 非 https → 静默关闭；脚本加载失败静默降级。
 *
 * chatflow 侧输入变量（已完成，2026-12-29）：开始节点隐藏输入 `username`（稳定标识）
 * 与 `nickname`（展示称呼，未设置时回落 username），均 text-input/Hidden/非必填；
 * prompt 当前未引用，后续如需称呼可引用 `{{#start.nickname#}}` 并重新发布。
 */

export const DIFY_CHAT_ROUTE_SEGMENT = "chat";
export const DIFY_BUBBLE_BUTTON_ID = "dify-chatbot-bubble-button";
export const DIFY_BUBBLE_WINDOW_ID = "dify-chatbot-bubble-window";

/** 移动端断点（JIANGLIUER-579）：与 embed.min.js 的 window.innerWidth <= 640 判断一致。 */
export const DIFY_MOBILE_MEDIA_QUERY = "(max-width: 640px)";

/** embed.min.js 在 head 里注入的 <style> 只含这条规则，据此识别并清理。 */
const DIFY_STYLE_MARKER = `#${DIFY_BUBBLE_BUTTON_ID}`;

/** admin 构建期 env（Vite envDir = 仓库根 .env）中本功能读取的两个变量。 */
export interface DifyChatEnv {
  VITE_DIFY_BASE_URL?: string;
  VITE_DIFY_WEBAPP_TOKEN?: string;
}

export interface DifyChatSettings {
  baseUrl: string;
  token: string;
}

/**
 * 写入 `window.difyChatbotConfig` 的配置（字段与 Dify embed.min.js 约定一致）。
 * `dynamicScript: true` 是运行时动态插入脚本所必需：embed.min.js 里以
 * `p?.dynamicScript ? e() : document.body.onload = e` 选择初始化时机，
 * 后台 SPA 挂载时 body load 早已触发，不置 true 气泡永远不会初始化。
 */
export interface DifyChatConfig {
  token: string;
  baseUrl: string;
  routeSegment: typeof DIFY_CHAT_ROUTE_SEGMENT;
  inputs: { username: string; nickname: string };
  systemVariables: { user_id: string };
  dynamicScript: true;
}

declare global {
  interface Window {
    difyChatbotConfig?: DifyChatConfig;
  }
}

export interface DifyChatScriptOptions {
  id: string;
  src: string;
  defer: boolean;
  onLoad: () => void;
  onError: () => void;
}

/** 注入/清理所需的 DOM 能力（单测用替身，生产走浏览器实现）。 */
export interface DifyChatDom {
  getConfig(): DifyChatConfig | undefined;
  setConfig(config: DifyChatConfig | undefined): void;
  removeNode(id: string): void;
  removeInjectedStyles(): void;
  appendScript(options: DifyChatScriptOptions): void;
  removeScript(options: { id: string; src: string }): void;
}

/**
 * 规范化并校验构建期配置：任一缺失/为空、URL 非法或非 https → null（功能静默关闭）。
 * 后台生产为 HTTPS，http 会被混合内容拦截（ADR 0009）。
 */
export function resolveDifyChatSettings(
  env: DifyChatEnv | undefined,
): DifyChatSettings | null {
  const baseUrl =
    typeof env?.VITE_DIFY_BASE_URL === "string"
      ? env.VITE_DIFY_BASE_URL.trim().replace(/\/+$/, "")
      : "";
  const token =
    typeof env?.VITE_DIFY_WEBAPP_TOKEN === "string"
      ? env.VITE_DIFY_WEBAPP_TOKEN.trim()
      : "";
  if (!baseUrl || !token) {
    return null;
  }
  try {
    if (new URL(baseUrl).protocol !== "https:") {
      return null;
    }
  } catch {
    return null;
  }
  return { baseUrl, token };
}

/** 规范化昵称：空/纯空白回落 username（展示称呼用，JIANGLIUER-540 昵称修订）。 */
function resolveDifyNickname(
  username: string,
  nickname?: string | null,
): string {
  const trimmed = typeof nickname === "string" ? nickname.trim() : "";
  return trimmed || username;
}

/** 组装 window.difyChatbotConfig（ADR 0009 约定字段）。 */
export function buildDifyChatConfig(
  settings: DifyChatSettings,
  username: string,
  nickname?: string | null,
): DifyChatConfig {
  return {
    token: settings.token,
    baseUrl: settings.baseUrl,
    routeSegment: DIFY_CHAT_ROUTE_SEGMENT,
    inputs: { username, nickname: resolveDifyNickname(username, nickname) },
    systemVariables: { user_id: username },
    dynamicScript: true,
  };
}

export function difyEmbedScriptUrl(baseUrl: string): string {
  return `${baseUrl}/embed.min.js`;
}

/** isDifyChatWindowOpen 所需的最小 DOM 能力（单测替身即可满足）。 */
export interface DifyWindowElementLookup {
  getElementById(
    id: string,
  ): { getAttribute(name: string): string | null } | null;
}

/**
 * Dify 悬浮窗口是否展开：节点存在且内联 style 未含 `display: none`
 * （与 index.css 遮罩规则的 `:not([style*="display: none"])` 判据一致）。
 */
export function isDifyChatWindowOpen(doc: DifyWindowElementLookup): boolean {
  const bubbleWindow = doc.getElementById(DIFY_BUBBLE_WINDOW_ID);
  if (!bubbleWindow) {
    return false;
  }
  const style = bubbleWindow.getAttribute("style") ?? "";
  return !style.includes("display: none");
}

/**
 * 移动端 Dify 抽屉点遮罩关闭（JIANGLIUER-579）：遮罩是 index.css 的 `body::after` 伪元素，
 * 命中测试归到 body（点击 target 为 body）。仅当视口 ≤640px、Dify 窗口展开且点击落在
 * body（遮罩）上时，触发 Dify 气泡按钮收回抽屉；气泡按钮自身在遮罩之上，点它不误判。
 */
export function installDifyMobileBackdropDismiss(
  win: Pick<Window, "matchMedia">,
  doc: Pick<
    Document,
    "addEventListener" | "removeEventListener" | "getElementById" | "body"
  >,
): () => void {
  const handleClick = (event: MouseEvent) => {
    if (!win.matchMedia(DIFY_MOBILE_MEDIA_QUERY).matches) {
      return;
    }
    if (event.target !== doc.body) {
      return;
    }
    if (!isDifyChatWindowOpen(doc)) {
      return;
    }
    doc.getElementById(DIFY_BUBBLE_BUTTON_ID)?.click();
  };
  doc.addEventListener("click", handleClick);
  return () => {
    doc.removeEventListener("click", handleClick);
  };
}

function isDifyInjectedStyle(style: HTMLStyleElement): boolean {
  if (style.textContent?.includes(DIFY_STYLE_MARKER)) {
    return true;
  }
  const sheet = style.sheet;
  if (!sheet) {
    return false;
  }
  try {
    return Array.from(sheet.cssRules).some((rule) =>
      rule.cssText.includes(DIFY_STYLE_MARKER),
    );
  } catch {
    // 不可读样式表（极少见）：忽略，避免影响清理流程
    return false;
  }
}

/** 浏览器 DOM 实现；win/doc 可注入以便单测。 */
export function createBrowserDifyChatDom(
  win: Window = window,
  doc: Document = document,
): DifyChatDom {
  return {
    getConfig() {
      return win.difyChatbotConfig;
    },
    setConfig(config) {
      if (config === undefined) {
        delete win.difyChatbotConfig;
      } else {
        win.difyChatbotConfig = config;
      }
    },
    removeNode(id) {
      doc.getElementById(id)?.remove();
    },
    removeInjectedStyles() {
      for (const style of doc.head.querySelectorAll("style")) {
        if (isDifyInjectedStyle(style)) {
          style.remove();
        }
      }
    },
    appendScript({ id, src, defer, onLoad, onError }) {
      const script = doc.createElement("script");
      script.id = id;
      script.src = src;
      script.defer = defer;
      // 加载失败只清理自身，不抛未捕获异常、不影响后台其他功能
      script.addEventListener("load", onLoad);
      script.addEventListener("error", onError);
      doc.head.appendChild(script);
    },
    removeScript({ id, src }) {
      doc.getElementById(id)?.remove();
      for (const script of doc.querySelectorAll("script")) {
        if (script.getAttribute("src") === src || script.src === src) {
          script.remove();
        }
      }
    },
  };
}

export interface DifyChatController {
  /** 已登录时注入；同用户名+昵称重复调用只注入一次，变更时先清理再注入。 */
  mount(username: string, nickname?: string | null): void;
  /** 移除气泡 DOM / 注入样式 / 脚本标签 / 全局配置（幂等）。 */
  cleanup(): void;
}

/**
 * 注入/清理状态机：
 * - 同用户名重复 mount（StrictMode 双挂载、SPA 路由切换）不重复插入脚本；
 * - cleanup 后递增 generation，过期脚本的 load/error 回调不会误伤新的注入；
 * - 脚本加载失败静默清理，下次 mount 可重试。
 */
export function createDifyChatController(
  env: DifyChatEnv | undefined,
  dom: DifyChatDom,
): DifyChatController {
  const settings = resolveDifyChatSettings(env);
  let activeUsername: string | null = null;
  let activeNickname: string | null = null;
  let generation = 0;

  function removeWidgetDom() {
    dom.removeNode(DIFY_BUBBLE_BUTTON_ID);
    dom.removeNode(DIFY_BUBBLE_WINDOW_ID);
    dom.removeInjectedStyles();
  }

  function cleanup() {
    generation += 1;
    activeUsername = null;
    activeNickname = null;
    removeWidgetDom();
    dom.setConfig(undefined);
    if (settings) {
      dom.removeScript({
        id: settings.token,
        src: difyEmbedScriptUrl(settings.baseUrl),
      });
    }
  }

  function handleLoad(gen: number) {
    if (gen === generation) {
      return;
    }
    // 清理/登出后才执行完的过期脚本：未重新登录时兜底移除它生成的 DOM；
    // 已重新登录则交给当前注入的 cleanup 管理，避免误删新气泡。
    if (activeUsername === null) {
      removeWidgetDom();
    }
  }

  function handleError(gen: number) {
    if (gen !== generation) {
      return;
    }
    // Dify 不可达 / 脚本加载失败：静默清理，不阻塞、不抛异常
    cleanup();
  }

  function mount(username: string, nickname?: string | null) {
    const normalized = username.trim();
    // env 缺失/为空：功能静默关闭，不触碰 DOM
    if (!settings) {
      return;
    }
    if (!normalized) {
      cleanup();
      return;
    }
    const normalizedNickname = resolveDifyNickname(normalized, nickname);
    if (
      activeUsername === normalized &&
      activeNickname === normalizedNickname
    ) {
      return;
    }
    if (activeUsername !== null) {
      cleanup();
    }
    activeUsername = normalized;
    activeNickname = normalizedNickname;
    const gen = generation;
    // 必须先写全局配置再插脚本：embed.min.js 执行时立即读取该配置
    dom.setConfig(
      buildDifyChatConfig(settings, normalized, normalizedNickname),
    );
    dom.appendScript({
      id: settings.token,
      src: difyEmbedScriptUrl(settings.baseUrl),
      defer: true,
      onLoad: () => handleLoad(gen),
      onError: () => handleError(gen),
    });
  }

  return { mount, cleanup };
}
