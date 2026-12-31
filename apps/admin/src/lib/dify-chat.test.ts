import { describe, expect, test } from "bun:test";
import {
  buildDifyChatConfig,
  createBrowserDifyChatDom,
  createDifyChatController,
  DIFY_BUBBLE_BUTTON_ID,
  DIFY_BUBBLE_WINDOW_ID,
  DIFY_CHAT_ROUTE_SEGMENT,
  DIFY_MOBILE_MEDIA_QUERY,
  type DifyChatConfig,
  type DifyChatDom,
  type DifyChatScriptOptions,
  difyEmbedScriptUrl,
  installDifyMobileBackdropDismiss,
  isDifyChatWindowOpen,
  resolveDifyChatSettings,
} from "./dify-chat";

/**
 * 租户后台 Dify 聊天助手单测（ADR 0009 / JIANGLIUER-538）：
 * 覆盖 config 组装、env 缺失不注入、重复调用只注入一次、失败静默、清理逻辑。
 */

const ENV = {
  VITE_DIFY_BASE_URL: "https://dify.jiangliuer.online",
  VITE_DIFY_WEBAPP_TOKEN: "webapp-token",
};

interface FakeNode {
  id: string;
  remove(): void;
}

interface FakeElement {
  id: string;
  remove(): void;
}

/** 控制器测试用的最小 DOM 替身：记录全局配置、气泡节点、样式与脚本标签。 */
function createFakeDom() {
  const events: string[] = [];
  const state = {
    config: undefined as DifyChatConfig | undefined,
    nodes: new Map<string, FakeNode>(),
    injectedStyles: 0,
    scripts: [] as DifyChatScriptOptions[],
    removedScripts: [] as { id: string; src: string }[],
  };
  const dom: DifyChatDom = {
    getConfig: () => state.config,
    setConfig: (config) => {
      events.push(config ? "setConfig" : "clearConfig");
      state.config = config;
    },
    removeNode: (id) => {
      events.push(`removeNode:${id}`);
      state.nodes.delete(id);
    },
    removeInjectedStyles: () => {
      events.push("removeStyles");
      state.injectedStyles = 0;
    },
    appendScript: (options) => {
      events.push("appendScript");
      state.scripts.push(options);
    },
    removeScript: ({ id, src }) => {
      events.push("removeScript");
      state.removedScripts.push({ id, src });
      const index = state.scripts.findIndex(
        (item) => item.id === id && item.src === src,
      );
      if (index >= 0) {
        state.scripts.splice(index, 1);
      }
    },
  };
  return { events, state, dom };
}

type FakeDomState = ReturnType<typeof createFakeDom>["state"];

function addNode(state: FakeDomState, id: string) {
  state.nodes.set(id, {
    id,
    remove: () => {
      state.nodes.delete(id);
    },
  });
}

/** 模拟 embed.min.js 执行：生成气泡按钮/窗口与 head 里的 <style>。 */
function simulateEmbedExecution(state: FakeDomState) {
  addNode(state, DIFY_BUBBLE_BUTTON_ID);
  addNode(state, DIFY_BUBBLE_WINDOW_ID);
  state.injectedStyles += 1;
}

describe("resolveDifyChatSettings", () => {
  test("读取 env 并规范化：trim、去尾部斜杠", () => {
    expect(
      resolveDifyChatSettings({
        VITE_DIFY_BASE_URL: "  https://dify.jiangliuer.online/  ",
        VITE_DIFY_WEBAPP_TOKEN: " token-1 ",
      }),
    ).toEqual({
      baseUrl: "https://dify.jiangliuer.online",
      token: "token-1",
    });
  });

  test("任一缺失/为空 → null（功能静默关闭）", () => {
    expect(resolveDifyChatSettings(undefined)).toBeNull();
    expect(resolveDifyChatSettings({})).toBeNull();
    expect(
      resolveDifyChatSettings({
        VITE_DIFY_BASE_URL: "https://dify.jiangliuer.online",
      }),
    ).toBeNull();
    expect(
      resolveDifyChatSettings({ VITE_DIFY_WEBAPP_TOKEN: "token" }),
    ).toBeNull();
    expect(
      resolveDifyChatSettings({
        VITE_DIFY_BASE_URL: "   ",
        VITE_DIFY_WEBAPP_TOKEN: "   ",
      }),
    ).toBeNull();
  });

  test("非 https 或非法 URL → null（后台 HTTPS 不允许混合内容）", () => {
    expect(
      resolveDifyChatSettings({
        VITE_DIFY_BASE_URL: "http://dify.jiangliuer.online",
        VITE_DIFY_WEBAPP_TOKEN: "token",
      }),
    ).toBeNull();
    expect(
      resolveDifyChatSettings({
        VITE_DIFY_BASE_URL: "dify.jiangliuer.online",
        VITE_DIFY_WEBAPP_TOKEN: "token",
      }),
    ).toBeNull();
    expect(
      resolveDifyChatSettings({
        VITE_DIFY_BASE_URL: "https://",
        VITE_DIFY_WEBAPP_TOKEN: "token",
      }),
    ).toBeNull();
  });
});

describe("buildDifyChatConfig", () => {
  test("按 ADR 0009 组装 window.difyChatbotConfig", () => {
    const settings = resolveDifyChatSettings(ENV);
    expect(settings).not.toBeNull();
    if (!settings) return;
    expect(buildDifyChatConfig(settings, "alice")).toEqual({
      token: "webapp-token",
      baseUrl: "https://dify.jiangliuer.online",
      routeSegment: "chat",
      inputs: { username: "alice", nickname: "alice" },
      systemVariables: { user_id: "alice" },
      dynamicScript: true,
    });
    expect(DIFY_CHAT_ROUTE_SEGMENT).toBe("chat");
    expect(difyEmbedScriptUrl(settings.baseUrl)).toBe(
      "https://dify.jiangliuer.online/embed.min.js",
    );
  });

  test("超管 admin 同样注入 username，nickname 未设置时回落 username", () => {
    const settings = resolveDifyChatSettings(ENV);
    if (!settings) throw new Error("settings should resolve");
    const config = buildDifyChatConfig(settings, "admin");
    expect(config.inputs).toEqual({ username: "admin", nickname: "admin" });
    expect(config.systemVariables.user_id).toBe("admin");
  });

  test("昵称：有昵称注入昵称，空/null/纯空白回落用户名（JIANGLIUER-540 昵称修订）", () => {
    const settings = resolveDifyChatSettings(ENV);
    if (!settings) throw new Error("settings should resolve");
    expect(buildDifyChatConfig(settings, "alice", "爱丽丝")).toEqual({
      token: "webapp-token",
      baseUrl: "https://dify.jiangliuer.online",
      routeSegment: "chat",
      inputs: { username: "alice", nickname: "爱丽丝" },
      systemVariables: { user_id: "alice" },
      dynamicScript: true,
    });
    for (const nickname of [null, undefined, "", "   "]) {
      const config = buildDifyChatConfig(settings, "alice", nickname);
      expect(config.inputs).toEqual({ username: "alice", nickname: "alice" });
      expect(config.systemVariables.user_id).toBe("alice");
    }
    expect(buildDifyChatConfig(settings, "alice", "  阿丽  ").inputs).toEqual({
      username: "alice",
      nickname: "阿丽",
    });
  });
});

describe("createDifyChatController", () => {
  test("env 缺失/为空不注入：不写配置也不插脚本", () => {
    for (const env of [
      undefined,
      {},
      { VITE_DIFY_BASE_URL: "https://dify.jiangliuer.online" },
      { VITE_DIFY_WEBAPP_TOKEN: "token" },
      {
        VITE_DIFY_BASE_URL: "http://dify.jiangliuer.online",
        VITE_DIFY_WEBAPP_TOKEN: "token",
      },
    ]) {
      const { events, state, dom } = createFakeDom();
      createDifyChatController(env, dom).mount("alice");
      expect(state.config).toBeUndefined();
      expect(state.scripts).toHaveLength(0);
      expect(state.removedScripts).toHaveLength(0);
      expect(events).toEqual([]);
    }
  });

  test("先设置全局配置，再插入 id=token、defer 的脚本", () => {
    const { events, state, dom } = createFakeDom();
    createDifyChatController(ENV, dom).mount("alice");

    expect(events).toEqual(["setConfig", "appendScript"]);
    expect(state.config).toEqual({
      token: "webapp-token",
      baseUrl: "https://dify.jiangliuer.online",
      routeSegment: "chat",
      inputs: { username: "alice", nickname: "alice" },
      systemVariables: { user_id: "alice" },
      dynamicScript: true,
    });
    expect(state.scripts).toHaveLength(1);
    const script = state.scripts[0];
    expect(script?.id).toBe("webapp-token");
    expect(script?.src).toBe("https://dify.jiangliuer.online/embed.min.js");
    expect(script?.defer).toBe(true);
    expect(script?.src.startsWith("https://")).toBe(true);
  });

  test("重复调用同用户名+昵称只注入一次（StrictMode 双挂载 / SPA 路由切换）", () => {
    const { events, state, dom } = createFakeDom();
    const controller = createDifyChatController(ENV, dom);
    controller.mount("alice");
    controller.mount("alice");
    controller.mount("alice");

    expect(state.scripts).toHaveLength(1);
    expect(events.filter((event) => event === "appendScript")).toHaveLength(1);
    expect(events.filter((event) => event === "setConfig")).toHaveLength(1);

    // 显式传入与回落值相同的昵称同样幂等
    const withNickname = createFakeDom();
    const controllerWithNickname = createDifyChatController(
      ENV,
      withNickname.dom,
    );
    controllerWithNickname.mount("alice", "爱丽丝");
    controllerWithNickname.mount("alice", "爱丽丝");
    expect(withNickname.state.scripts).toHaveLength(1);
    expect(
      withNickname.events.filter((event) => event === "appendScript"),
    ).toHaveLength(1);
  });

  test("同用户名改昵称：清理旧气泡并按新昵称重新注入", () => {
    const { state, dom } = createFakeDom();
    const controller = createDifyChatController(ENV, dom);
    controller.mount("alice");
    simulateEmbedExecution(state);

    controller.mount("alice", "爱丽丝");

    expect(state.nodes.size).toBe(0);
    expect(state.config?.inputs).toEqual({
      username: "alice",
      nickname: "爱丽丝",
    });
    expect(state.config?.systemVariables.user_id).toBe("alice");
    expect(state.scripts).toHaveLength(1);
    expect(state.removedScripts).toHaveLength(1);
  });

  test("登出清理：移除气泡 DOM、注入样式、脚本标签与全局配置", () => {
    const { events, state, dom } = createFakeDom();
    const controller = createDifyChatController(ENV, dom);
    controller.mount("alice");
    simulateEmbedExecution(state);
    expect(state.nodes.size).toBe(2);
    expect(state.injectedStyles).toBe(1);

    controller.cleanup();

    expect(state.nodes.size).toBe(0);
    expect(state.injectedStyles).toBe(0);
    expect(state.config).toBeUndefined();
    expect(state.scripts).toHaveLength(0);
    expect(state.removedScripts).toEqual([
      {
        id: "webapp-token",
        src: "https://dify.jiangliuer.online/embed.min.js",
      },
    ]);
    expect(events).toContain(`removeNode:${DIFY_BUBBLE_BUTTON_ID}`);
    expect(events).toContain(`removeNode:${DIFY_BUBBLE_WINDOW_ID}`);
    expect(events).toContain("removeStyles");

    // 幂等：再次清理不抛错
    expect(() => controller.cleanup()).not.toThrow();
  });

  test("换用户名：先清理旧气泡再注入新配置", () => {
    const { state, dom } = createFakeDom();
    const controller = createDifyChatController(ENV, dom);
    controller.mount("alice");
    simulateEmbedExecution(state);

    controller.mount("bob");

    expect(state.nodes.size).toBe(0);
    expect(state.injectedStyles).toBe(0);
    expect(state.config?.inputs).toEqual({
      username: "bob",
      nickname: "bob",
    });
    expect(state.config?.systemVariables.user_id).toBe("bob");
    expect(state.scripts).toHaveLength(1);
    expect(state.scripts[0]?.src).toBe(
      "https://dify.jiangliuer.online/embed.min.js",
    );
    expect(state.removedScripts).toHaveLength(1);
  });

  test("脚本加载失败静默清理，不抛异常，后续 mount 可重试", () => {
    const { state, dom } = createFakeDom();
    const controller = createDifyChatController(ENV, dom);
    controller.mount("alice");
    const script = state.scripts[0];
    expect(script).toBeDefined();

    expect(() => script?.onError()).not.toThrow();
    expect(state.config).toBeUndefined();
    expect(state.scripts).toHaveLength(0);
    expect(state.removedScripts).toHaveLength(1);

    controller.mount("alice");
    expect(state.config?.inputs).toEqual({
      username: "alice",
      nickname: "alice",
    });
    expect(state.scripts).toHaveLength(1);
  });

  test("过期脚本（清理后才加载完）：未登录时兜底清 DOM，不误删重新登录后的新气泡", () => {
    // 场景 1：登出清理后过期脚本才 load —— 兜底移除它生成的 DOM
    const first = createFakeDom();
    const controller1 = createDifyChatController(ENV, first.dom);
    controller1.mount("alice");
    const staleScript = first.state.scripts[0];
    controller1.cleanup();
    simulateEmbedExecution(first.state);
    staleScript?.onLoad();
    expect(first.state.nodes.size).toBe(0);
    expect(first.state.injectedStyles).toBe(0);

    // 场景 2：已重新登录（新注入生效），旧脚本 load 不得删掉新气泡
    const second = createFakeDom();
    const controller2 = createDifyChatController(ENV, second.dom);
    controller2.mount("alice");
    const oldScript = second.state.scripts[0];
    controller2.cleanup();
    controller2.mount("alice");
    simulateEmbedExecution(second.state);
    oldScript?.onLoad();
    expect(second.state.nodes.has(DIFY_BUBBLE_BUTTON_ID)).toBe(true);
    expect(second.state.nodes.has(DIFY_BUBBLE_WINDOW_ID)).toBe(true);
    expect(second.state.injectedStyles).toBeGreaterThan(0);
  });

  test("空用户名不注入；已注入后传空用户名会清理", () => {
    const { state, dom } = createFakeDom();
    const controller = createDifyChatController(ENV, dom);
    controller.mount("   ");
    expect(state.config).toBeUndefined();
    expect(state.scripts).toHaveLength(0);

    controller.mount("alice");
    simulateEmbedExecution(state);
    controller.mount("");
    expect(state.config).toBeUndefined();
    expect(state.nodes.size).toBe(0);
    expect(state.scripts).toHaveLength(0);
  });
});

/** 浏览器 DOM 适配层测试用的最小 window/document 替身。 */
function createFakeBrowserEnv() {
  type Listener = () => void;
  interface FakeScript extends FakeElement {
    src: string;
    defer: boolean;
    listeners: Map<string, Listener>;
    getAttribute(name: string): string | null;
    addEventListener(type: string, listener: Listener): void;
  }
  interface FakeStyle {
    textContent: string;
    sheet: { cssRules: Array<{ cssText: string }> } | null;
    remove(): void;
  }

  const elements = new Map<string, FakeElement>();
  const scripts: FakeScript[] = [];
  const styles: FakeStyle[] = [];

  const win = { difyChatbotConfig: undefined } as unknown as Window;
  const doc = {
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tag: string) => {
      if (tag !== "script") {
        throw new Error(`unexpected tag: ${tag}`);
      }
      const script: FakeScript = {
        id: "",
        src: "",
        defer: false,
        listeners: new Map<string, Listener>(),
        getAttribute: (name) => (name === "src" ? script.src : null),
        addEventListener: (type, listener) => {
          script.listeners.set(type, listener);
        },
        remove: () => {
          elements.delete(script.id);
          const index = scripts.indexOf(script);
          if (index >= 0) scripts.splice(index, 1);
        },
      };
      return script;
    },
    // 真实 DOM 的 querySelectorAll 返回静态 NodeList，移除节点不影响本次遍历
    querySelectorAll: (selector: string) =>
      selector === "script" ? [...scripts] : [],
    head: {
      querySelectorAll: (selector: string) =>
        selector === "style" ? [...styles] : [],
      appendChild: (node: unknown) => {
        const script = node as FakeScript;
        scripts.push(script);
        elements.set(script.id, script);
      },
    },
  } as unknown as Document;

  function makeStyle(options: {
    textContent?: string;
    rules?: string[];
  }): FakeStyle {
    const style: FakeStyle = {
      textContent: options.textContent ?? "",
      sheet: options.rules
        ? { cssRules: options.rules.map((cssText) => ({ cssText })) }
        : null,
      remove: () => {
        const index = styles.indexOf(style);
        if (index >= 0) styles.splice(index, 1);
      },
    };
    return style;
  }

  return { win, doc, elements, scripts, styles, makeStyle };
}

describe("createBrowserDifyChatDom", () => {
  test("写入/删除全局配置，插入带事件监听与 defer 的脚本标签并清理", () => {
    const env = createFakeBrowserEnv();
    const dom = createBrowserDifyChatDom(env.win, env.doc);
    const config = buildDifyChatConfig(
      { baseUrl: "https://dify.jiangliuer.online", token: "tok" },
      "alice",
    );

    dom.setConfig(config);
    expect(env.win.difyChatbotConfig).toEqual(config);
    expect(dom.getConfig()).toEqual(config);

    let loaded = 0;
    let failed = 0;
    dom.appendScript({
      id: "tok",
      src: "https://dify.jiangliuer.online/embed.min.js",
      defer: true,
      onLoad: () => {
        loaded += 1;
      },
      onError: () => {
        failed += 1;
      },
    });
    expect(env.scripts).toHaveLength(1);
    const script = env.scripts[0];
    expect(script?.id).toBe("tok");
    expect(script?.src).toBe("https://dify.jiangliuer.online/embed.min.js");
    expect(script?.defer).toBe(true);
    script?.listeners.get("load")?.();
    script?.listeners.get("error")?.();
    expect([loaded, failed]).toEqual([1, 1]);

    // 气泡按钮由 embed 生成；清理按 id 移除
    const button: FakeElement = {
      id: DIFY_BUBBLE_BUTTON_ID,
      remove: () => {
        env.elements.delete(DIFY_BUBBLE_BUTTON_ID);
      },
    };
    env.elements.set(DIFY_BUBBLE_BUTTON_ID, button);
    dom.removeNode(DIFY_BUBBLE_BUTTON_ID);
    expect(env.elements.has(DIFY_BUBBLE_BUTTON_ID)).toBe(false);

    // 按 id 或 src 都能移除脚本标签
    dom.removeScript({
      id: "not-the-script-id",
      src: "https://dify.jiangliuer.online/embed.min.js",
    });
    expect(env.scripts).toHaveLength(0);
    expect(env.elements.has("tok")).toBe(false);

    dom.setConfig(undefined);
    expect(env.win.difyChatbotConfig).toBeUndefined();
    expect("difyChatbotConfig" in env.win).toBe(false);
  });

  test("只清理 embed 注入的 <style>（按规则内容识别），保留后台自身样式", () => {
    const env = createFakeBrowserEnv();
    const dom = createBrowserDifyChatDom(env.win, env.doc);

    const embedStyle = env.makeStyle({
      rules: [
        `#${DIFY_BUBBLE_BUTTON_ID} { position: fixed; bottom: 1rem; width: 48px; }`,
      ],
    });
    const textStyle = env.makeStyle({
      textContent: `#${DIFY_BUBBLE_BUTTON_ID} { position: fixed; }`,
    });
    const adminStyle = env.makeStyle({
      rules: [":root { --admin-bg: #0a0a0a; }"],
    });
    env.styles.push(embedStyle, textStyle, adminStyle);

    dom.removeInjectedStyles();

    expect(env.styles).toEqual([adminStyle]);
  });
});

describe("移动端 Dify 抽屉遮罩关闭（JIANGLIUER-579）", () => {
  interface BackdropEnvOptions {
    mobile: boolean;
    windowStyle?: string;
    withWindow?: boolean;
    withButton?: boolean;
  }

  function createBackdropEnv(options: BackdropEnvOptions) {
    const listeners = new Set<(event: MouseEvent) => void>();
    const body = { id: "body" };
    let clicks = 0;
    const bubbleWindow = {
      getAttribute: (name: string) =>
        name === "style" ? (options.windowStyle ?? "") : null,
    };
    const button = {
      click: () => {
        clicks += 1;
      },
    };
    const doc = {
      body,
      getElementById: (id: string) => {
        if (id === DIFY_BUBBLE_WINDOW_ID) {
          return options.withWindow === false ? null : bubbleWindow;
        }
        if (id === DIFY_BUBBLE_BUTTON_ID) {
          return options.withButton === false ? null : button;
        }
        return null;
      },
      addEventListener: (
        type: string,
        listener: (event: MouseEvent) => void,
      ) => {
        if (type === "click") {
          listeners.add(listener);
        }
      },
      removeEventListener: (
        type: string,
        listener: (event: MouseEvent) => void,
      ) => {
        if (type === "click") {
          listeners.delete(listener);
        }
      },
    };
    const win = {
      matchMedia: (query: string) => ({
        matches: options.mobile && query === DIFY_MOBILE_MEDIA_QUERY,
      }),
    };
    const install = () =>
      installDifyMobileBackdropDismiss(
        win as unknown as Window,
        doc as unknown as Document,
      );
    const dispatchClick = (target: unknown) => {
      for (const listener of [...listeners]) {
        listener({ target } as MouseEvent);
      }
    };
    return {
      body,
      bubbleWindow,
      button,
      listeners,
      install,
      dispatchClick,
      getClicks: () => clicks,
    };
  }

  test("isDifyChatWindowOpen：节点存在且内联 style 未含 display: none", () => {
    const lookup = (style: string | null) => ({
      getElementById: (id: string) =>
        id !== DIFY_BUBBLE_WINDOW_ID
          ? null
          : {
              getAttribute: (name: string) => (name === "style" ? style : null),
            },
    });
    expect(isDifyChatWindowOpen({ getElementById: () => null })).toBe(false);
    expect(isDifyChatWindowOpen(lookup(null))).toBe(true);
    expect(isDifyChatWindowOpen(lookup("display: block; width: 48%;"))).toBe(
      true,
    );
    expect(isDifyChatWindowOpen(lookup("display: none;"))).toBe(false);
    expect(isDifyChatWindowOpen(lookup("width: 48%; display: none;"))).toBe(
      false,
    );
  });

  test("移动端窗口展开时点 body 遮罩：触发 Dify 气泡按钮关闭", () => {
    const env = createBackdropEnv({
      mobile: true,
      windowStyle: "display: block;",
    });
    const release = env.install();
    expect(env.listeners.size).toBe(1);

    env.dispatchClick(env.body);
    expect(env.getClicks()).toBe(1);

    release();
    expect(env.listeners.size).toBe(0);
    env.dispatchClick(env.body);
    expect(env.getClicks()).toBe(1);
  });

  test("桌面端 / 点窗口或气泡自身 / 窗口已关闭：不触发气泡按钮", () => {
    const desktop = createBackdropEnv({ mobile: false, windowStyle: "" });
    desktop.install();
    desktop.dispatchClick(desktop.body);
    expect(desktop.getClicks()).toBe(0);

    const mobile = createBackdropEnv({ mobile: true, windowStyle: "" });
    mobile.install();
    mobile.dispatchClick(mobile.bubbleWindow);
    mobile.dispatchClick(mobile.button);
    expect(mobile.getClicks()).toBe(0);

    const closed = createBackdropEnv({
      mobile: true,
      windowStyle: "display: none;",
    });
    closed.install();
    closed.dispatchClick(closed.body);
    expect(closed.getClicks()).toBe(0);
  });

  test("气泡按钮缺失或窗口尚未注入：点击不抛错", () => {
    const noButton = createBackdropEnv({
      mobile: true,
      withButton: false,
    });
    noButton.install();
    expect(() => noButton.dispatchClick(noButton.body)).not.toThrow();

    const noWindow = createBackdropEnv({
      mobile: true,
      withWindow: false,
    });
    noWindow.install();
    expect(() => noWindow.dispatchClick(noWindow.body)).not.toThrow();
    expect(noWindow.getClicks()).toBe(0);
  });
});

describe("admin index.css", () => {
  test("不包含气泡按钮 id 字面量：避免开发模式 removeInjectedStyles 误删后台样式", async () => {
    const css = await Bun.file(new URL("../index.css", import.meta.url)).text();
    expect(css).not.toContain(`#${DIFY_BUBBLE_BUTTON_ID}`);
  });

  test("桌面固定粘附：Dify 窗口 fixed 距气泡上方 12px（4.75rem），不再用 8.5rem 覆盖", async () => {
    const css = await Bun.file(new URL("../index.css", import.meta.url)).text();
    const compact = css.replace(/\s+/g, " ");
    // 气泡贴右下 1rem，与聊天室球 right-4 右缘对齐（只写变量名，不写按钮 id 字面量）
    expect(css).toContain("--dify-chatbot-bubble-button-bottom: 1rem");
    expect(css).toContain("--dify-chatbot-bubble-button-right: 1rem");
    // 常态、展开态、移动端三处均改 position: fixed，top/left 归 auto，right 对齐气泡右缘
    expect(
      css.match(/position: fixed !important/g)?.length ?? 0,
    ).toBeGreaterThanOrEqual(3);
    expect(css).toContain("top: auto !important");
    expect(css).toContain("left: auto !important");
    expect(css).toContain(
      "right: var(--dify-chatbot-bubble-button-right, 1rem) !important",
    );
    // bottom 改用 embed 公式：气泡 bottom(1rem) + 气泡高(48px) + 12px 间隙 = 4.75rem
    expect(compact).toContain(
      "bottom: calc( var(--dify-chatbot-bubble-button-bottom, 1rem) + var(--dify-chatbot-bubble-button-height, 48px) + 12px ) !important",
    );
    // 高度上限扣除 4.75rem 底距 + 1rem 顶部安全距
    expect(css).toContain(
      "max-height: calc(100dvh - 4.75rem - 1rem) !important",
    );
    expect(css).not.toContain("8.5rem");
  });

  test("移动端底部抽屉：近全宽贴底圆角 + 遮罩 + 气泡抬升/聊天 drawer 打开时移出视口", async () => {
    const css = await Bun.file(new URL("../index.css", import.meta.url)).text();
    expect(css).toContain("@media (max-width: 640px)");
    for (const rule of [
      "left: 0 !important",
      "right: 0 !important",
      "bottom: 0 !important",
      "width: 100% !important",
      "max-width: 100% !important",
      "min-width: 0 !important",
      "height: min(85dvh, 640px) !important",
      "max-height: 85dvh !important",
      "border-radius: 1rem 1rem 0 0 !important",
    ]) {
      expect(css).toContain(rule);
    }
    // 遮罩：Dify 窗口可见时铺满视口，z-index 在 Dify 窗口 2147483640 之下
    expect(css).toContain(
      'body:has(#dify-chatbot-bubble-window:not([style*="display: none"]))::after',
    );
    expect(css).toContain("z-index: 2147483639");
    // 抽屉打开时气泡抬到抽屉上沿之上；聊天室移动 drawer 打开时把气泡移出视口
    expect(css).toContain(
      "--dify-chatbot-bubble-button-bottom: calc(min(85dvh, 640px) + 0.5rem)",
    );
    expect(css).toContain(
      'body:has([data-slot="chat-widget"][data-drawer-open="true"])',
    );
    expect(css).toContain("--dify-chatbot-bubble-button-bottom: -10rem");
  });
});
