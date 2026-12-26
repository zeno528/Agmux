import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent, MutableRefObject } from "react";
import type { Window as AppWindow } from "@tauri-apps/api/window";
import { api, isMacWindow, isTauri } from "../api";
import type { AppView, AppState, AuthStatus, ClientSidebarView, CodexAppStatus, Settings } from "../types";

export type { AppView };

/** 页头和标题栏拖窗，交互控件自行处理。 */
export function handleWindowDrag(event: MouseEvent<HTMLElement>, appWindow: Pick<AppWindow, "startDragging" | "toggleMaximize"> | null) {
  if (!appWindow || event.buttons !== 1) return;
  const target = event.target as Element;
  const nativeDrag = target.hasAttribute("data-tauri-drag-region");
  if (nativeDrag && !isMacWindow) return;
  if (!nativeDrag && !target.closest(".apple-page-bar, .apple-sidebar-brand-row")) return;
  if (target.closest('button, a, input, select, textarea, label, [role="button"], [contenteditable]')) return;
  event.preventDefault();
  // macOS 的拖动和双击统一由 AppKit 的真实鼠标事件决定。
  const action = isMacWindow ? api.startWindowDrag()
    : event.detail === 2 ? appWindow.toggleMaximize() : appWindow.startDragging();
  return action
    .catch((error: unknown) => console.warn("window-drag", error));
}

/** 设置里的 startup_view 是透传字符串，手改坏值在此回落默认页。 */
export function asAppView(value: string | null | undefined): AppView {
  if (value === "agentTools") return "settings";
  const appViews: AppView[] = ["codexProfiles", "claudeProfiles", "claudeDesktopProfiles", "plugins", "accounts", "mcp", "skills", "settings"];
  return appViews.includes(value as AppView) ? value as AppView : "codexProfiles";
}

// 启动期预发 get_state：IPC 与脚本求值、React 挂载并行，首个 refresh 直接吃这份在途结果，
// 省掉"挂载完 effect 才发请求"的一轮串行等待。只消费一次；激活/聚焦后的 refresh 照常发新请求。
// 失败后清空占位，下一次 refresh 可以重新读取。
let pendingStartupState: Promise<AppState> | null = api.getState(true);
// 首个 refresh 必然消费它；万一没消费到也不抛 unhandled rejection，错误处理在 refresh 里
pendingStartupState.catch(() => undefined);

export function useAppState() {
  const [state, setState] = useState<AppState | null>(null);
  const [authStatusReady, setAuthStatusReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const stateRef = useRef<AppState | null>(null);

  const refreshId = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++refreshId.current;
    const request = pendingStartupState;
    pendingStartupState = null;
    try {
      const nextState = await (request ?? api.getState());
      if (id !== refreshId.current) return;
      const merged = stateRef.current ? { ...nextState, auth_status: stateRef.current.auth_status } : nextState;
      stateRef.current = merged;
      setState(merged);
      setLoadError("");
    } catch (error) {
      if (id === refreshId.current) setLoadError(String(error));
    }
  }, []);

  const updateAuthStatus = useCallback((auth_status: AuthStatus) => {
    const previous = stateRef.current;
    if (!previous) return;
    const next = { ...previous, auth_status };
    stateRef.current = next;
    setState(next);
    setAuthStatusReady(true);
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      updateAuthStatus(await api.authGetStatus());
    } catch {
      // 首屏已经显示时，后台认证刷新失败保留旧快照。
      setAuthStatusReady(true);
    }
  }, [updateAuthStatus]);

  const updateDesktopStatus = useCallback((codex: CodexAppStatus, running: boolean) => {
    const previous = stateRef.current;
    if (!previous) return;
    const sameCodex = previous.codex.running === codex.running
      && previous.codex.display_path === codex.display_path
      && previous.codex.source === codex.source;
    const desktop = previous.claude_desktop;
    if (sameCodex && desktop.running === running) return;
    const next = {
      ...previous,
      codex: sameCodex ? previous.codex : codex,
      claude_desktop: desktop.running === running ? desktop : { ...desktop, running },
    };
    stateRef.current = next;
    setState(next);
  }, []);

  const updateClaudeDesktopMembers = useCallback((selected_members: string[]) => {
    const previous = stateRef.current;
    if (!previous) return;
    const next = { ...previous, claude_desktop: { ...previous.claude_desktop, selected_members } };
    stateRef.current = next;
    setState(next);
  }, []);

  const updateSettings = useCallback((settings: Settings) => {
    const previous = stateRef.current;
    if (!previous) return;
    const next = { ...previous, settings };
    stateRef.current = next;
    setState(next);
  }, []);

  const previewTheme = useCallback((theme: Settings["theme"]) => {
    const previous = stateRef.current;
    if (!previous) return;
    const next = { ...previous, settings: { ...previous.settings, theme } };
    stateRef.current = next;
    setState(next);
  }, []);

  return { state, stateRef, loadError, authStatusReady, refresh, refreshAuthStatus, updateAuthStatus, updateDesktopStatus, updateClaudeDesktopMembers, updateSettings, previewTheme };
}

export function useThemeMode(theme: Settings["theme"] | undefined) {
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  // 设置加载期间不下发临时主题，首屏提交时统一更新页面和原生窗口。
  const isDark = theme === undefined ? undefined : theme === "dark" || (theme === "system" && systemDark);
  useLayoutEffect(() => {
    if (isDark === undefined) return;
    const root = document.documentElement;
    root.classList.add("theme-switching");
    root.classList.toggle("dark", isDark);
    const frame = requestAnimationFrame(() => root.classList.remove("theme-switching"));
    if (isTauri) void api.setWindowTheme(isDark).catch((error: unknown) => console.warn("set_window_theme", error));
    return () => cancelAnimationFrame(frame);
  }, [isDark]);
}

export function useDesktopStatusPolling(
  stateRef: MutableRefObject<AppState | null>,
  updateDesktopStatus: (codex: CodexAppStatus, running: boolean) => void,
) {
  const pollTimer = useRef<number | undefined>(undefined);
  const polling = useRef(false);

  const pollStatus = useCallback(async () => {
    if (polling.current || !stateRef.current) return;
    polling.current = true;
    try {
      const previous = stateRef.current.codex;
      const status = await api.getDesktopProcessStatus();
      // 重启后的全局刷新已替换快照时，丢弃更早发出的轮询。
      if (stateRef.current?.codex === previous) updateDesktopStatus(...status);
    } catch (error) {
      console.warn("get_desktop_process_status", error);
    } finally {
      polling.current = false;
    }
  }, [stateRef, updateDesktopStatus]);

  const stop = useCallback(() => {
    if (pollTimer.current !== undefined) {
      window.clearInterval(pollTimer.current);
      pollTimer.current = undefined;
    }
  }, []);

  const start = useCallback(() => {
    if (document.hidden || !stateRef.current) {
      stop();
      return;
    }
    if (pollTimer.current === undefined) {
      pollTimer.current = window.setInterval(() => void pollStatus(), 3000);
    }
  }, [pollStatus, stateRef, stop]);

  return { start, stop };
}

export function useActivationRefresh() {
  const [activationEpoch, setActivationEpoch] = useState(0);
  const activeRef = useRef(!document.hidden);
  const activate = useCallback(() => {
    if (activeRef.current) return false;
    activeRef.current = true;
    setActivationEpoch((value) => value + 1);
    return true;
  }, []);
  const deactivate = useCallback(() => {
    if (!activeRef.current) return false;
    activeRef.current = false;
    return true;
  }, []);
  return { activationEpoch, activate, deactivate };
}

export function useSidebar() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem("agmux.sidebar-collapsed") === "1",
  );
  const [sidebarFlyoutArmed, setSidebarFlyoutArmed] = useState(true);

  const toggleSidebar = () => {
    setSidebarFlyoutArmed(false);
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      localStorage.setItem("agmux.sidebar-collapsed", next ? "1" : "0");
      return next;
    });
  };

  return {
    sidebarCollapsed,
    sidebarFlyoutArmed,
    setSidebarFlyoutArmed,
    toggleSidebar,
  };
}

const hiddenClientsKey = "agmux.sidebar-hidden-clients";

export function useSidebarClientVisibility() {
  const [hiddenClients, setHiddenClients] = useState(
    () => new Set((localStorage.getItem(hiddenClientsKey) ?? "").split(",").filter(Boolean)),
  );

  const setClientVisible = (client: ClientSidebarView, visible: boolean) => {
    const next = new Set(hiddenClients);
    if (visible) next.delete(client);
    else next.add(client);
    localStorage.setItem(hiddenClientsKey, [...next].join(","));
    setHiddenClients(next);
  };

  return { hiddenClients, setClientVisible };
}
