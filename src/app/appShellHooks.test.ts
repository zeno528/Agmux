import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MouseEvent } from "react";

const mocks = vi.hoisted(() => ({
  getState: vi.fn(),
  getDesktopProcessStatus: vi.fn(),
  startWindowDrag: vi.fn().mockResolvedValue(undefined),
  isMacWindow: false,
  stateUpdates: [] as unknown[],
  errorUpdates: [] as string[],
  stateHookCalls: 0,
}));

vi.mock("../api", () => ({
  api: { getState: mocks.getState, getDesktopProcessStatus: mocks.getDesktopProcessStatus, startWindowDrag: mocks.startWindowDrag },
  get isMacWindow() { return mocks.isMacWindow; },
  isTauri: false,
}));

vi.mock("react", () => ({
  useCallback: <T,>(callback: T) => callback,
  useEffect: () => undefined,
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => {
    const hookIndex = mocks.stateHookCalls++;
    const setValue = (value: unknown) => {
      if (hookIndex === 0) mocks.stateUpdates.push(value);
      if (hookIndex === 2) mocks.errorUpdates.push(String(value));
    };
    return [typeof initial === "function" ? initial() : initial, setValue];
  },
}));

describe("顶部拖窗热区", () => {
  it.each([
    ["页头空白或标题", false, true, false, false, 1, 1, "drag"],
    ["双击页头", false, true, false, false, 1, 2, "maximize"],
    ["按钮及其内部图标", false, true, true, false, 1, 1, null],
    ["搜索输入框", false, true, true, false, 1, 1, null],
    ["正文区域", false, false, false, false, 1, 1, null],
    ["已有原生拖动热区", false, true, false, true, 1, 1, null],
    ["鼠标右键", false, true, false, false, 2, 1, null],
    ["macOS 标题栏拖动", true, false, false, true, 1, 1, "native"],
    ["macOS 页头拖动", true, true, false, false, 1, 1, "native"],
    ["macOS 标题栏双击", true, false, false, true, 1, 2, "native"],
    ["macOS 页头按钮", true, true, true, false, 1, 1, null],
  ] as const)("%s", async (_label, mac, inHeader, interactive, nativeDrag, buttons, detail, action) => {
    mocks.getState.mockResolvedValue({ settings: {} });
    mocks.isMacWindow = mac;
    mocks.startWindowDrag.mockClear();
    const { handleWindowDrag } = await import("./appShellHooks");
    const appWindow = { startDragging: vi.fn().mockResolvedValue(undefined), toggleMaximize: vi.fn().mockResolvedValue(undefined) };
    const event = {
      buttons, detail,
      target: {
        closest: (selector: string) => (selector.startsWith(".apple-page-bar") ? inHeader : interactive) ? {} : null,
        hasAttribute: () => nativeDrag,
      },
      preventDefault: vi.fn(),
    } as unknown as MouseEvent<HTMLElement>;
    try {
      await handleWindowDrag(event, appWindow);
      expect(mocks.startWindowDrag).toHaveBeenCalledTimes(action === "native" ? 1 : 0);
      expect(appWindow.startDragging).toHaveBeenCalledTimes(action === "drag" ? 1 : 0);
      expect(appWindow.toggleMaximize).toHaveBeenCalledTimes(action === "maximize" ? 1 : 0);
      expect(event.preventDefault).toHaveBeenCalledTimes(action ? 1 : 0);
    } finally {
      mocks.isMacWindow = false;
    }
  });
});

describe("asAppView 坏值回落", () => {
  it("合法 AppView 原样通过，非法值与空值回落默认页", async () => {
    // 模块顶层消费预发 get_state：先给 mock 一个实现再加载
    mocks.getState.mockResolvedValue({ settings: {} });
    const { asAppView } = await import("./appShellHooks");
    expect(asAppView("claudeProfiles")).toBe("claudeProfiles");
    expect(asAppView("agentTools")).toBe("settings");
    expect(asAppView("bogus")).toBe("codexProfiles");
    expect(asAppView(null)).toBe("codexProfiles");
  });
});

it("记住各客户端的侧栏显示设置，重新显示时不影响其他客户端", async () => {
  mocks.getState.mockResolvedValue({ settings: {} });
  const { useSidebarClientVisibility } = await import("./appShellHooks");
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  try {
    expect(useSidebarClientVisibility().hiddenClients.size).toBe(0);
    useSidebarClientVisibility().setClientVisible("codexProfiles", false);
    useSidebarClientVisibility().setClientVisible("claudeDesktopProfiles", false);
    expect([...useSidebarClientVisibility().hiddenClients]).toEqual(["codexProfiles", "claudeDesktopProfiles"]);
    useSidebarClientVisibility().setClientVisible("codexProfiles", true);
    expect([...useSidebarClientVisibility().hiddenClients]).toEqual(["claudeDesktopProfiles"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("useAppState 启动状态读取", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.getState.mockReset();
    mocks.stateUpdates.length = 0;
    mocks.errorUpdates.length = 0;
    mocks.stateHookCalls = 0;
  });

  it("预发请求失败后，下一次 refresh 重新请求并恢复状态", async () => {
    const startupError = new Error("startup failed");
    const recoveredState = { settings: { language: "zh-CN" } };
    let rejectStartup: (reason?: unknown) => void = () => undefined;
    const startupRequest = new Promise<never>((_, reject) => {
      rejectStartup = reject;
    });
    mocks.getState.mockReturnValueOnce(startupRequest);

    const { useAppState } = await import("./appShellHooks");
    const appState = useAppState();

    rejectStartup(startupError);
    await appState.refresh();
    expect(mocks.errorUpdates).toEqual([String(startupError)]);
    expect(mocks.getState).toHaveBeenCalledTimes(1);

    mocks.getState.mockResolvedValueOnce(recoveredState);
    await appState.refresh();

    expect(mocks.getState).toHaveBeenCalledTimes(2);
    expect(mocks.stateUpdates).toEqual([recoveredState]);
    expect(mocks.errorUpdates[mocks.errorUpdates.length - 1]).toBe("");
  });

  it("成功启动时首个 refresh 只消费预发请求，后续 refresh 才发新请求", async () => {
    const startupState = { settings: { language: "zh-CN" } };
    const refreshedState = { settings: { language: "en-US" } };
    mocks.getState.mockResolvedValueOnce(startupState);

    const { useAppState } = await import("./appShellHooks");
    const appState = useAppState();

    await appState.refresh();
    expect(mocks.getState).toHaveBeenCalledTimes(1);

    mocks.getState.mockResolvedValueOnce(refreshedState);
    await appState.refresh();

    expect(mocks.getState).toHaveBeenCalledTimes(2);
    expect(mocks.stateUpdates).toEqual([startupState, refreshedState]);
  });

  it("Codex 运行中失去匹配时直接清除标记，不重复请求", async () => {
    const active = { codex: { running: true }, active_codex_profile_id: "profile-1" };
    const unmatched = { ...active, active_codex_profile_id: null };
    mocks.getState.mockResolvedValueOnce(active).mockResolvedValueOnce(unmatched);
    const { useAppState } = await import("./appShellHooks");
    const app = useAppState();
    await app.refresh();
    await app.refresh();
    expect(mocks.stateUpdates).toEqual([active, unmatched]);
    expect(mocks.getState).toHaveBeenCalledTimes(2);
  });

  it("聚焦刷新晚于重启刷新返回，旧结果不能覆盖新配置", async () => {
    mocks.getState.mockResolvedValueOnce({ active_codex_profile_id: "profile-2" });
    const { useAppState } = await import("./appShellHooks");
    const app = useAppState();
    await app.refresh();
    let finish!: (value: unknown) => void;
    mocks.getState.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ active_codex_profile_id: "profile-1" });
    const focus = app.refresh();
    await app.refresh();
    finish({ active_codex_profile_id: null });
    await focus;
    expect(app.stateRef.current?.active_codex_profile_id).toBe("profile-1");
  });

  it("Codex 状态轮询只在运行状态、路径或来源变化时更新外壳", async () => {
    const codex = { running: false, display_path: "/apps/Codex", source: "auto" };
    const claude_desktop = { running: false, members: ["a"] };
    mocks.getState.mockResolvedValueOnce({ codex, claude_desktop });
    const { useAppState } = await import("./appShellHooks");
    const app = useAppState();
    await app.refresh();

    app.updateDesktopStatus({ ...codex }, false);
    expect(mocks.stateUpdates).toHaveLength(1);

    const running = { ...codex, running: true };
    const moved = { ...running, display_path: "/other/Codex" };
    const newSource = { ...moved, source: "another-source" };
    for (const status of [running, moved, newSource]) {
      app.updateDesktopStatus(status, false);
      expect(app.stateRef.current?.codex).toEqual(status);
    }
    expect(mocks.stateUpdates).toEqual([codex, running, moved, newSource].map((status) => ({ codex: status, claude_desktop })));
    app.updateDesktopStatus({ ...newSource }, true);
    expect(app.stateRef.current?.codex).toBe(newSource);
    expect(app.stateRef.current?.claude_desktop).toEqual({ ...claude_desktop, running: true });
    app.updateDesktopStatus(codex, false);
    expect(mocks.stateUpdates).toHaveLength(6);
    expect(app.stateRef.current).toEqual({ codex, claude_desktop });
  });

  it("桌面轮询失败后恢复，重启前的迟到结果不覆盖全局刷新，停止后不再请求", async () => {
    const codex = { running: false, display_path: "/apps/Codex", source: "auto" };
    mocks.getState.mockResolvedValueOnce({ codex, claude_desktop: { running: false } });
    const { useAppState, useDesktopStatusPolling } = await import("./appShellHooks");
    const app = useAppState();
    await app.refresh();
    const poll = useDesktopStatusPolling(app.stateRef, app.updateDesktopStatus);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.useFakeTimers();
    vi.stubGlobal("document", { hidden: false });
    vi.stubGlobal("window", globalThis);
    try {
      let finish!: (result: unknown) => void;
      mocks.getDesktopProcessStatus.mockRejectedValueOnce(new Error("failed"))
        .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
        .mockResolvedValueOnce([codex, true]);
      poll.start();
      await vi.advanceTimersByTimeAsync(6000);
      expect(warn).toHaveBeenCalledOnce();
      expect(mocks.stateUpdates).toHaveLength(1);
      mocks.getState.mockResolvedValueOnce({ codex: { ...codex, running: true }, claude_desktop: { running: false } });
      await app.refresh();
      finish([codex, false]);
      await vi.advanceTimersByTimeAsync(0);
      expect(app.stateRef.current?.codex.running).toBe(true);
      await vi.advanceTimersByTimeAsync(3000);
      expect(app.stateRef.current?.claude_desktop.running).toBe(true);
      poll.stop();
      await vi.advanceTimersByTimeAsync(3000);
      expect(mocks.getDesktopProcessStatus).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("保存聚合草稿后只更新已选成员，不重新读取全局状态", async () => {
    const desktop = { running: true, mode: "route", members: ["old"], selected_members: null };
    mocks.getState.mockResolvedValueOnce({ claude_desktop: desktop });
    const { useAppState } = await import("./appShellHooks");
    const app = useAppState();
    await app.refresh();

    app.updateClaudeDesktopMembers(["next"]);

    expect(app.stateRef.current?.claude_desktop).toEqual({ ...desktop, selected_members: ["next"] });
    expect(mocks.getState).toHaveBeenCalledOnce();
  });
});
