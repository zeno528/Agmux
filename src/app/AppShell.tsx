import { Activity, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Minus, Blocks, BookOpenText, CircleUserRound, PanelLeft, Settings as SettingsIcon, Square, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { api, isMacWindow, isTauri } from "../api";
import { McpIcon } from "../components/McpIcon";
import { useDialogMotion } from "../components/useDialogMotion";
import { FeedbackProvider, useFeedback } from "./Feedback";
import { authQuotaErrorKind } from "./authQuotaCache";
import { armCliUpdateTicker, getCachedCliUpdate, getMcpDiffBadge, loadClaudeDesktopProfiles, loadClaudeMcpServers, loadClaudeProfiles, loadMcpServers, loadPluginMarketplaces, loadPlugins, loadSkills, mcpDiffBadgeText, setMcpDiffBadge, subscribeCliUpdate, subscribeMcpDiffBadge } from "./managementDataCache";
import { asAppView, handleWindowDrag, useActivationRefresh, useAppState, useDesktopStatusPolling, useSidebar, useSidebarClientVisibility, useThemeMode, type AppView } from "./appShellHooks";
import CodexProfilesView from "../features/codex/CodexProfilesView";
import McpView from "../features/mcp/McpView";
import PluginsView from "../features/plugins/PluginsView";
import SkillsView from "../features/skills/SkillsView";
import ClaudeProfilesView from "../features/claude/ClaudeProfilesView";
import ClaudeDesktopProfilesView from "../features/claudeDesktop/ClaudeDesktopProfilesView";
import AccountsView from "../features/accounts/AccountsView";
import SettingsView, { type SettingsSection } from "../features/settings/SettingsView";
import { AppUpdateProvider, UpdateNotice } from "../features/updates/AppUpdateProvider";
import { setupI18n, type resources } from "../i18n";
import type { AppState } from "../types";

const appWindow = isTauri ? getCurrentWindow() : null;

/// 两端差异检查：结果写入共享角标缓存。
/// 启动后延迟一次、窗口激活时一次，两处共用这一条规则——放在模块作用域是为了
/// 引用稳定，激活那条 effect 不需要把它挂进依赖数组。
/// 失败不静默：写回 error 态，让"config.toml 坏了"在切回窗口那一刻就可见，
/// 而不是等用户点进 MCP 页才发现。
const checkMcpDiff = () => Promise.all((["codex", "claude"] as const).map((target) =>
  (target === "codex" ? api.codexMcpSyncPreview() : api.claudeMcpSyncPreview())
    .then((preview) => setMcpDiffBadge({ count: preview.entries.length, error: false }, target))
    .catch(() => setMcpDiffBadge({ count: 0, error: true }, target))));

// 页内进场动画不包含设置页签。
const PAGE_ENTER_TARGET =
  ".apple-page-enter :is(.apple-scroll-page, .apple-edit-page) > .apple-edit-content";

/// 侧栏条目的文案 key：直接从 common/nav 资源推导，新增导航项自动跟随。
type SidebarLabelKey = `nav.${keyof (typeof resources)["zh-CN"]["common"]["nav"]}`;

/// 页面进场动画：沿原 cubic-bezier(0.16,1,0.35,1) 曲线做 8px 上浮，但位移逐帧量化到整设备像素。
/// Chromium 渲染合成变换时本就按整设备像素取样：曲线尾段的亚像素爬行不会产生更细腻的运动，
/// 只会让文字在减速段反复发虚（DPR 1.5 的 4K 屏最明显），归零瞬间还会留一次亚像素跳变。
/// 这里按曲线穿过每个整设备像素边界的时刻生成步进关键帧：每帧文字都锐利，末段整像素自然
/// 减速落零、最后一步与其他步等大，且动画随之结束——原 700ms 里可见运动本就止于 ~330ms。
function animatePageEnter(el: Element) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const dpr = window.devicePixelRatio || 1;
  // cubic-bezier(0.16,1,0.35,1)：两控制点纵坐标均为 1，故 y(t)=3t(1-t)+t³；x(t) 按横坐标控制点求值
  const yAt = (t: number) => 3 * t * (1 - t) + t * t * t;
  const xAt = (t: number) => 3 * (1 - t) * (1 - t) * t * 0.16 + 3 * (1 - t) * t * t * 0.35 + t * t * t;
  const tForY = (y: number) => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      if (yAt(mid) < y) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const steps = Math.max(1, Math.round(8 * dpr));
  // times[i] = 渲染偏移从 (steps-i) 跌到 (steps-i-1) 个设备像素的时刻
  const times: number[] = [];
  for (let k = steps; k >= 1; k--) {
    times.push(xAt(tForY(1 - (k - 0.5) / (8 * dpr))) * 700);
  }
  const total = times[times.length - 1];
  const frames = times.map((_, i) => ({
    transform: `translateY(${(steps - i) / dpr}px)`,
    offset: i === 0 ? 0 : times[i - 1] / total,
    easing: "steps(1, end)",
  }));
  frames.push({ transform: "translateY(0px)", offset: 1, easing: "linear" });
  el.animate(frames, { duration: Math.round(total) });
}

/// 一级切页不补播；页内只在可见正文切换时播放，隐藏页面的增删不影响当前页。
function usePageEnterAnimation(mainRef: { current: HTMLElement | null }, view: AppView) {
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const visibleTarget = () => [...main.querySelectorAll(PAGE_ENTER_TARGET)]
      .find((el) => (el as HTMLElement).offsetParent !== null) ?? null;
    let activeTarget = visibleTarget();
    const scan = (mutations: MutationRecord[]) => {
      const pageStructure = ".apple-scroll-page, .apple-edit-page, .apple-edit-content";
      // 编辑器滚动时会替换可见行，只有页容器变化才需要重扫进场目标。
      if (!mutations.some(({ addedNodes, removedNodes }) =>
        [...addedNodes, ...removedNodes].some((node) =>
          node instanceof Element && (node.matches(pageStructure) || node.querySelector(pageStructure)),
        ),
      )) return;

      // 同级列表内容互换（MCP 客户端切换）不播放；编辑页进出会替换页面容器，仍照常播放。
      const peerSwitch = (["addedNodes", "removedNodes"] as const).every((key) =>
        mutations.some((mutation) => Array.from(mutation[key]).some((node) => node instanceof Element && node.matches(".apple-edit-content"))),
      );
      const target = visibleTarget();
      if (target === activeTarget) return;
      activeTarget = target;
      if (target && !peerSwitch) animatePageEnter(target);
    };
    const observer = new MutationObserver(scan);
    observer.observe(main, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [mainRef, view]);
}

type TraySwitchResult =
  | { kind: "applied" }
  | { kind: "desktop_restart_required" }
  | { kind: "error"; message: string };

function TrayFeedback({ refresh }: { refresh: () => Promise<void> }) {
  const feedback = useFeedback();
  const { t } = useTranslation("profiles");
  const latest = useRef({ feedback, t, refresh });
  latest.current = { feedback, t, refresh };

  useEffect(() => {
    if (!isTauri) return;
    const listener = listen<TraySwitchResult>("tray-switch-result", async ({ payload }) => {
      const { feedback, t, refresh } = latest.current;
      await refresh();
      if (payload.kind === "error") {
        feedback.error(authQuotaErrorKind(payload.message) === "auth_expired"
          ? t("balance.authInvalidToast") : payload.message);
      } else {
        feedback.success(payload.kind === "desktop_restart_required"
          ? t("status.applyRestartHint", { ns: "claudeDesktop" })
          : t("feedback.applySuccess", { ns: "common" }));
      }
    }).catch((error: unknown) => console.warn("tray-switch-result", error));
    return () => { void listener.then((unlisten) => unlisten?.()); };
  }, []);
  return null;
}

type SidebarGroup = { key: string; items: { view: AppView; labelKey: SidebarLabelKey; icon: ReactNode; badgeDot?: boolean; syncFailed?: boolean; titleText?: string; onSelect: () => void }[] };

// 收缩和悬停只更新侧栏，避免带着正文列表与编辑器一起重渲染。
function AppSidebar({ view, sidebarGroups }: { view: AppView; sidebarGroups: SidebarGroup[] }) {
  const sidebar = useSidebar();
  const { t } = useTranslation();
  const navClass = "apple-sidebar-nav-button app-selection-state";
  return (
    <aside data-tauri-drag-region className={`apple-sidebar relative flex h-full shrink-0 flex-col ${sidebar.sidebarCollapsed ? "apple-sidebar--collapsed" : ""}`}>
      <div className="apple-sidebar-brand-row" data-tauri-drag-region onMouseLeave={() => sidebar.setSidebarFlyoutArmed(true)}>
        <div className="apple-sidebar-brand flex w-fit items-center">
          {/* 折叠热区只在 logo 上：文字不参与点击，避免误触 */}
          <img
            src="/logo.svg"
            alt=""
            className="app-logo cursor-pointer"
            draggable="false"
            role="button"
            tabIndex={0}
            aria-label="Agmux"
            onClick={sidebar.toggleSidebar}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") sidebar.toggleSidebar();
            }}
          />
          <span className="apple-wordmark whitespace-nowrap">Agmux</span>
        </div>
        {sidebar.sidebarFlyoutArmed ? (
          <span className="apple-sidebar-flyout" aria-hidden="true">{t(sidebar.sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")}</span>
        ) : null}
        {!sidebar.sidebarCollapsed ? (
          <>
            <button
              type="button"
              className="apple-sidebar-collapse apple-icon-button muted absolute right-1.5 top-0"
              aria-label={t("sidebar.collapse")}
              onClick={sidebar.toggleSidebar}
            >
              <PanelLeft size={18} strokeWidth={2} className="[&_rect]:[rx:3.5px]" aria-hidden="true" />
            </button>
            {sidebar.sidebarFlyoutArmed ? <span className="apple-sidebar-flyout" aria-hidden="true">{t("sidebar.collapse")}</span> : null}
          </>
        ) : null}
      </div>
      <nav className="mt-3 flex flex-1 flex-col gap-3">
        {sidebarGroups.map((group) => group.items.length ? (
          <div key={group.key} className={`apple-sidebar-group ${group.key === "common" ? "apple-sidebar-group--content" : ""} ${group.key === "footer" ? "mt-auto pb-3" : ""}`} role="group">
            {group.key === "footer" ? <UpdateNotice className="update-notice--sidebar" sidebarCollapsed={sidebar.sidebarCollapsed} sidebarFlyoutArmed={sidebar.sidebarFlyoutArmed} onMouseEnter={() => sidebar.setSidebarFlyoutArmed(true)} /> : null}
            <div className="space-y-1">
              {group.items.map((item) => (
                <button key={item.view} type="button" className={navClass} data-active={view === item.view ? "true" : undefined} aria-label={item.syncFailed ? `${t(item.labelKey)} · ${t("writeback.failed")}` : t(item.labelKey)} title={item.syncFailed ? t("writeback.failed") : item.titleText} onClick={item.onSelect} onMouseEnter={() => sidebar.setSidebarFlyoutArmed(true)}>
                  <span className="relative flex shrink-0">
                    {item.icon}
                    {item.syncFailed ? <span className="apple-count-badge" aria-hidden="true">!</span> : item.badgeDot ? <span className="apple-sidebar-update-dot" aria-hidden="true" /> : null}
                  </span>
                  <span className="apple-sidebar-label" aria-hidden={sidebar.sidebarCollapsed}>{t(item.labelKey)}</span>
                  {sidebar.sidebarCollapsed && sidebar.sidebarFlyoutArmed ? <span className="apple-sidebar-flyout" aria-hidden="true">{t(item.labelKey)}</span> : null}
                </button>
              ))}
            </div>
          </div>
        ) : null)}
      </nav>
    </aside>
  );
}

export default function AppShell() {
  useDialogMotion();
  // 冷启动落页：首帧同步读缓存直出（与 sidebar-collapsed 同款 localStorage 先例），
  // 第二次冷启动起首帧即目标页不闪；settings 到达后由下方 effect 校准真值并刷新缓存。
  const [view, setView] = useState<AppView>(() => asAppView(localStorage.getItem("agmux.startup-view")));
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(() => localStorage.getItem("agmux.startup-view") === "agentTools" ? "codex" : "general");
  const { hiddenClients, setClientVisible } = useSidebarClientVisibility();
  // 重复点击当前视图的侧栏按钮 = 弹回该视图一级；点其他按钮 = 正常切换，目标视图保活现场不受影响。
  // popRequest 只对目标视图递增，各视图自带"无子页时零反应"守卫（一级时 setState 同值跳过）。
  const [popRequest, setPopRequest] = useState<{ view: AppView; epoch: number } | null>(null);
  const navTo = (target: AppView) => {
    if (target !== view) setView(target);
    else setPopRequest((current) => ({ view: target, epoch: (current?.epoch ?? 0) + 1 }));
  };
  const popEpochOf = (pageView: AppView) => (popRequest?.view === pageView ? popRequest.epoch : 0);
  // 切页记忆：进过的页面保活（Activity hidden），未访问页连渲染都不发生，冷启动零新增。
  const [visitedViews, setVisitedViews] = useState<ReadonlySet<AppView>>(() => new Set<AppView>(["codexProfiles"]));
  const [startupReady, setStartupReady] = useState(false);
  const [windowControlsHovered, setWindowControlsHovered] = useState(false);
  const { t } = useTranslation();
  // 侧栏角标复用 MCP 页的差异计数文案，避免同一件事在两处各写一份
  const { t: tMcp } = useTranslation("mcp");
  const { state, stateRef, loadError, authStatusReady, refresh, refreshAuthStatus, updateAuthStatus, updateCodex, updateClaudeDesktopRunning, updateClaudeDesktopMembers, updateSettings, previewTheme } = useAppState();
  useThemeMode(state?.settings.theme);
  // 设置保存后即时切换语言；托盘沿用已加载的状态，不增加原生冷启动读取。
  useEffect(() => {
    const language = setupI18n(state?.settings.language);
    if (isTauri && state) {
      void api.setTrayMenu(language).catch(() => undefined);
    }
  }, [state?.settings.language, state?.codex_profiles, state?.active_codex_profile_id, state?.active_claude_profile_id, state?.active_claude_desktop_profile_id]);
  const { start: startPolling, stop: stopPolling } = useDesktopStatusPolling(stateRef, updateCodex, updateClaudeDesktopRunning);
  const { activationEpoch, activate, deactivate } = useActivationRefresh();
  // 页面进场动画：只监听页内内容切换，一级切页不补播（见 usePageEnterAnimation）。
  const mainRef = useRef<HTMLElement>(null);
  usePageEnterAnimation(mainRef, view);
  // 首次进入的页面在渲染期就补进挂载清单（React 丢弃中间渲染、不提交空帧）。
  // 若放到 useEffect 里，切页第一帧是「旧页已隐藏、新页未挂载」的空白主区域——
  // 浏览器先画出这个空帧再补挂载，正是首次进入各页闪一下的来源；
  // 第二次进入已在清单内，单次渲染直接显隐切换，所以不闪。
  if (!visitedViews.has(view)) {
    setVisitedViews(new Set(visitedViews).add(view));
  }
  // 侧栏 MCP 角标：首屏只读缓存直出（同步读 localStorage，与 sidebar-collapsed 同级），
  // 真正查一次差异放到 startupReady 之后延迟执行，不进首屏与冷启动关键路径。
  const mcpDiffBadge = useSyncExternalStore(subscribeMcpDiffBadge, getMcpDiffBadge);
  const claudeMcpDiffBadge = useSyncExternalStore(subscribeMcpDiffBadge, () => getMcpDiffBadge("claude"));
  const mcpBadge = mcpDiffBadgeText(mcpDiffBadge) || mcpDiffBadgeText(claudeMcpDiffBadge);
  const mcpDiffCount = (mcpDiffBadge?.count ?? 0) + (claudeMcpDiffBadge?.count ?? 0);
  const mcpBadgeTitle = mcpDiffCount
    ? tMcp("list.updateDiffAria", { count: mcpDiffCount })
    : mcpDiffBadge?.error || claudeMcpDiffBadge?.error ? tMcp("list.diffUnavailable") : undefined;
  const codexCliUpdate = useSyncExternalStore(subscribeCliUpdate, () => getCachedCliUpdate("codex"), () => getCachedCliUpdate("codex"));
  const claudeCliUpdate = useSyncExternalStore(subscribeCliUpdate, () => getCachedCliUpdate("claude"), () => getCachedCliUpdate("claude"));

  // 冷启动落页：settings 首次到达时跳一次到设置的启动页；之后设置变化只刷新缓存，
  // 不再拽页——托盘/后台恢复与改设置都不打断当前所在页面（只对冷启动生效）。
  const startupViewApplied = useRef(false);
  const startupSetting = state?.settings.startup_view;
  useEffect(() => {
    if (startupSetting === undefined) return;
    const target = asAppView(startupSetting);
    localStorage.setItem("agmux.startup-view", startupSetting === "agentTools" ? startupSetting : target);
    if (startupViewApplied.current) return;
    startupViewApplied.current = true;
    setSettingsSection(startupSetting === "agentTools" ? "codex" : "general");
    setView((current) => (current === target ? current : target));
  }, [startupSetting]);

  useEffect(() => {
    let cancelled = false;
    let delayedAuth: number | undefined;
    const openTrayPage = (page: "settings" | "accounts") => {
      startupViewApplied.current = true;
      setView(page);
    };
    const trayNavigation = isTauri
      ? listen<"settings" | "accounts">("tray-open-page", ({ payload }) => {
        if (!cancelled) openTrayPage(payload);
      }).catch((error: unknown) => console.warn("tray-open-page", error))
      : undefined;
    void (async () => {
      await refresh();
      if (cancelled) return;
      // 语言必须在窗口显示前切好，否则用户会看到一帧系统语言。
      setupI18n(stateRef.current?.settings.language);
      // 首屏数据就绪里程碑：performance.now() 以文档导航起点为 0，与 native 埋点同一时间线对照
      if (isTauri) void api.reportStartupMark("state_ready", Math.round(performance.now())).catch(() => undefined);
      await trayNavigation;
      if (cancelled) return;
      const trayPage = isTauri
        ? await api.takeMainWindowDestination().catch((error: unknown) => {
          console.warn("take_main_window_destination", error);
          return null;
        })
        : null;
      if (cancelled) return;
      if (trayPage === "settings" || trayPage === "accounts") openTrayPage(trayPage);
      const showWindow = Boolean(trayPage) || !stateRef.current?.settings.silent_start;
      if (isTauri && showWindow) {
        // 等首绘（双 rAF ≈ 一帧完成）再显示，窗口出现即完整内容；
        // 更新重启等热启动下加载极快，不等首绘会闪出空白窗口。
        // 隐藏窗口里 rAF 可能被节流，150ms 兜底保证窗口必定显示。
        // 走了哪条路必须留痕：若冷启动总在吃 150ms 兜底，那是一笔可观的白等。
        // 上报放在 show 之前——探针在窗口可见后就杀进程，show 之后再报会被吃掉
        let rafPath = "fallback";
        const waitStart = performance.now();
        await Promise.race([
          new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => { rafPath = "raf"; resolve(null); }))),
          new Promise((resolve) => window.setTimeout(resolve, 150)),
        ]);
        if (cancelled) return;
        void api
          .reportStartupMark("window_pre_show", Math.round(performance.now()), `${rafPath} wait_ms=${Math.round(performance.now() - waitStart)}`)
          .catch(() => undefined);
      }
      if (isTauri) {
        const shown = await api.mainWindowReady(showWindow).catch((error: unknown) => {
          console.warn("main_window_ready", error);
          return false;
        });
        if (cancelled) return;
        if (shown) void api.reportStartupMark("window_shown", Math.round(performance.now())).catch(() => undefined);
      }
      setStartupReady(true);
      delayedAuth = window.setTimeout(() => {
        if (!cancelled) void refreshAuthStatus();
      }, 0);
      startPolling();
    })();
    return () => {
      cancelled = true;
      void trayNavigation?.then((unlisten) => unlisten?.());
      if (delayedAuth !== undefined) window.clearTimeout(delayedAuth);
      stopPolling();
    };
  }, [refresh, refreshAuthStatus, startPolling, stopPolling]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const onActive = () => {
      // 隐藏到托盘可能收不到 pointerleave，恢复后等鼠标移动再启用悬停样式。
      setWindowControlsHovered(false);
      if (!activate()) return;
      void refresh();
      void refreshAuthStatus();
      // 与 get_state 同源的顺带一步：读的是同一份 config.toml，只是比的对象换成 MCP 镜像。
      // 不在 MCP 页时也必须跑——侧栏角标就是为"不点进去也能发现"而存在的。
      checkMcpDiff();
      startPolling();
    };
    const onInactive = () => {
      setWindowControlsHovered(false);
      if (!deactivate()) return;
      stopPolling();
    };
    if (isTauri && appWindow) {
      void appWindow.onFocusChanged(({ payload: focused }) => {
        if (focused) {
          onActive();
          return;
        }
        // Windows 单 WebView 会把拖拽标题栏导致的 WebView 失焦合成为窗口失焦；
        // 仅当原生窗口也失焦时才停止轮询并允许下一次激活刷新。
        void appWindow.isFocused().then((windowFocused) => {
          if (!windowFocused) onInactive();
        });
      }).then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      });
      return () => {
        cancelled = true;
        unlisten?.();
      };
    }
    const onVisibility = () => (document.hidden ? onInactive() : onActive());
    window.addEventListener("focus", onActive);
    window.addEventListener("blur", onInactive);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onActive);
      window.removeEventListener("blur", onInactive);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activate, refresh, refreshAuthStatus, startPolling, stopPolling]);

  // 首屏稳定后再静默查一次 MCP 差异（实测单次 0.5ms 级，但绝不与首帧抢资源）。
  // 非静默启动时 onActive 已经在窗口聚焦那一刻查过了，这条定时器只补静默启动
  // （窗口不 show、拿不到焦点事件）那条路——不重复查第二遍。
  useEffect(() => {
    if (!startupReady) return;
    if (activationEpoch > 0) return;
    const timer = window.setTimeout(checkMcpDiff, 1500);
    return () => window.clearTimeout(timer);
  }, [startupReady, activationEpoch]);

  // 首屏稳定后预热管理页数据（MCP 列表 / Skill / 插件 / 市场 / Claude 两端供应商与 Claude MCP）：与差异检查同一波延迟，
  // fire-and-forget、失败无感——预热失败时页面进入仍走各页自己的加载路径。
  // 只在启动后跑一次；进页后的静默刷新由各页自持。各页首帧吃这批缓存直出（缓存在
  // useState 里同步初始化），启动后立刻点任何管理页都是整页内容，不出现转圈。
  useEffect(() => {
    if (!startupReady) return;
    const timer = window.setTimeout(() => {
      void loadMcpServers().catch(() => undefined);
      void loadSkills().catch(() => undefined);
      void loadPlugins().catch(() => undefined);
      void loadPluginMarketplaces().catch(() => undefined);
      void loadClaudeMcpServers().catch(() => undefined);
      void loadClaudeProfiles().catch(() => undefined);
      void loadClaudeDesktopProfiles().catch(() => undefined);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [startupReady]);

  // 首屏就绪后启动全局 CLI 检查，未打开设置页也能发现更新。
  useEffect(() => {
    if (!startupReady) return;
    return armCliUpdateTicker();
  }, [startupReady]);

  useEffect(() => {
    const main = document.querySelector("main");
    if (!main) return;
    const updateScrollbarSize = () => {
      document.documentElement.style.setProperty("--scrollbar-size", `${main.offsetWidth - main.clientWidth - main.clientLeft}px`);
    };
    updateScrollbarSize();
  }, []);

  // 切页 = setView 换 Activity 的显隐，不强制重挂载：进入过的页面保住工作现场（编辑草稿、弹窗、页内滚动）；
  // 重复点击当前页由 navTo 弹回该页一级（popRequest），托盘等程序化跳转照旧 setView。
  // 各页内容唯一清单：Record 保证新增 AppView 分支时漏页是编译错误。
  // 渲染时只挂载进过的页面，当前页 visible、其余 hidden——hidden 的页面 effects 已
  // 清理（不加载、不轮询），state 与 DOM 保留，切回即恢复现场，effects 重跑后数据照常刷新。
  const renderPages = (state: AppState) => {
    const pages: Record<AppView, ReactNode> = {
      codexProfiles: <CodexProfilesView state={state} authStatusReady={authStatusReady} activationEpoch={activationEpoch} coldStart={!startupReady} onRefresh={refresh} onManageChatgptAccounts={() => setView("accounts")} popEpoch={popEpochOf("codexProfiles")} />,
      mcp: <McpView activationEpoch={activationEpoch} popEpoch={popEpochOf("mcp")} />,
      plugins: <PluginsView state={state} activationEpoch={activationEpoch} popEpoch={popEpochOf("plugins")} />,
      skills: <SkillsView activationEpoch={activationEpoch} popEpoch={popEpochOf("skills")} />,
      claudeProfiles: <ClaudeProfilesView activeId={state.active_claude_profile_id} onChanged={refresh} activationEpoch={activationEpoch} coldStart={!startupReady} balanceCache={state.balance_cache} popEpoch={popEpochOf("claudeProfiles")} syncFailure={state.sync_failures.find((failure) => failure.client === "claude")} />,
      claudeDesktopProfiles: <ClaudeDesktopProfilesView activeId={state.active_claude_desktop_profile_id} status={state.claude_desktop} onChanged={refresh} onMembersSaved={updateClaudeDesktopMembers} activationEpoch={activationEpoch} coldStart={!startupReady} balanceCache={state.balance_cache} popEpoch={popEpochOf("claudeDesktopProfiles")} syncFailure={state.sync_failures.find((failure) => failure.client === "claude-desktop")} />,
      accounts: <AccountsView initialStatus={state.auth_status} balanceCache={state.balance_cache} onAuthStatusChange={updateAuthStatus} active={view === "accounts"} />,
      settings: <SettingsView state={state} onPreviewTheme={previewTheme} onRefresh={refresh} onSaved={updateSettings} active={view === "settings"} section={settingsSection} onSectionChange={setSettingsSection} hiddenClients={hiddenClients} onClientVisibilityChange={setClientVisible} />,
    };
    return (Object.keys(pages) as AppView[]).map((pageView) =>
      visitedViews.has(pageView) ? (
        <Activity key={pageView} mode={view === pageView ? "visible" : "hidden"}>{pages[pageView]}</Activity>
      ) : null,
    );
  };

  // 侧栏分组：客户端 / 功能入口 / 底部入口。新增页面 = 数组加一条，不再手写按钮块；
  // 客户端与功能入口沿用同一组按钮间距。icon 存 ReactNode 以保留各页现有图标形态。
  // labelKey 用本地 key 联合（与 common/nav 资源同步），既过 i18next 强类型又保持条目形状统一。
  const sidebarGroups: SidebarGroup[] = [
    {
      key: "clients",
      items: ([
        { view: "codexProfiles", labelKey: "nav.groupCodex", icon: <img src="/codex.svg" alt="" />, syncFailed: state?.sync_failures.some((failure) => failure.client === "codex"), badgeDot: Boolean(codexCliUpdate?.available), titleText: codexCliUpdate ? t("cliUpdate.upgradeTitle", { client: "Codex", version: codexCliUpdate.latest_version, channel: codexCliUpdate.channel }) : undefined, onSelect: () => navTo("codexProfiles") },
        { view: "claudeProfiles", labelKey: "nav.groupClaude", icon: <img src="/claude-code.svg" alt="" />, syncFailed: state?.sync_failures.some((failure) => failure.client === "claude"), badgeDot: Boolean(claudeCliUpdate?.available), titleText: claudeCliUpdate ? t("cliUpdate.upgradeTitle", { client: "Claude Code", version: claudeCliUpdate.latest_version, channel: claudeCliUpdate.channel }) : undefined, onSelect: () => navTo("claudeProfiles") },
        { view: "claudeDesktopProfiles", labelKey: "nav.groupClaudeDesktop", icon: <img src="/claude.svg" alt="" />, syncFailed: state?.sync_failures.some((failure) => failure.client === "claude-desktop"), onSelect: () => navTo("claudeDesktopProfiles") },
      ] satisfies SidebarGroup["items"]).filter((item) => !hiddenClients.has(item.view)),
    },
    {
      key: "common",
      items: [
        { view: "plugins", labelKey: "nav.plugins", icon: <Blocks strokeWidth={2} aria-hidden="true" />, onSelect: () => navTo("plugins") },
        { view: "mcp", labelKey: "nav.mcp", icon: <McpIcon />, badgeDot: Boolean(mcpBadge), titleText: mcpBadgeTitle, onSelect: () => navTo("mcp") },
        { view: "skills", labelKey: "nav.skills", icon: <BookOpenText strokeWidth={2} aria-hidden="true" />, onSelect: () => navTo("skills") },
      ],
    },
    {
      key: "footer",
      items: [
        { view: "accounts", labelKey: "nav.accounts", icon: <CircleUserRound strokeWidth={2} aria-hidden="true" />, onSelect: () => navTo("accounts") },
        { view: "settings", labelKey: "nav.settings", icon: <SettingsIcon strokeWidth={2} aria-hidden="true" />, onSelect: () => navTo("settings") },
      ],
    },
  ];

  return (
    <FeedbackProvider>
      <TrayFeedback refresh={refresh} />
      {/* 首次窗口完成显示后才启动静默检查，避免更新链路进入首屏/冷启动关键路径。 */}
      <AppUpdateProvider enabled={Boolean(state?.settings.auto_check_update)} ready={startupReady} proxyMode={state?.settings.proxy_mode} proxyUrl={state?.settings.proxy_url}>
      <div className={`flex h-full min-h-0 flex-col ${isMacWindow ? "is-mac" : ""}`} onMouseDown={(event) => void handleWindowDrag(event, appWindow)}>
        <div className="apple-window-chrome">
          {isMacWindow ? <div className="apple-chrome-inset" data-tauri-drag-region aria-hidden="true" /> : null}
          <div data-tauri-drag-region className="min-w-0 flex-1 self-stretch" />
          {!isMacWindow ? (
            <div
              className="flex h-full items-center"
              data-window-controls-hover={windowControlsHovered}
              onPointerMove={() => setWindowControlsHovered(true)}
              onPointerLeave={() => setWindowControlsHovered(false)}
            >
              <button type="button" className="window-control-button" aria-label={t("window.minimize")} onClick={() => void appWindow?.minimize()}><Minus strokeWidth={2} aria-hidden="true" /></button>
              <button type="button" className="window-control-button" aria-label={t("window.maximize")} onClick={() => void appWindow?.toggleMaximize()}><Square strokeWidth={2} aria-hidden="true" /></button>
              <button type="button" className="window-control-button window-control-button--close" aria-label={t("window.close")} onClick={() => void appWindow?.close()}><X strokeWidth={2} aria-hidden="true" /></button>
            </div>
          ) : null}
        </div>

        <div className="apple-workspace flex min-h-0 flex-1">
          <AppSidebar view={view} sidebarGroups={sidebarGroups} />

          <main ref={mainRef} className="apple-main-card min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
            {/* key 不含 view：view 变化只切 Activity 显隐，外层整树重挂载会清掉保活现场 */}
            <div key={state ? "app" : "loading"} className="apple-page-enter">
              {!state ? (
                <div className="startup-skeleton" aria-busy="true">
                  <div className="startup-skeleton__title" />
                  <div className="startup-skeleton__subtitle" />
                  <div className="startup-skeleton__panel" />
                  <div className="startup-skeleton__heading" />
                  <div className="startup-skeleton__list" />
                  {loadError ? <p className="muted mt-4 text-sm">{loadError}</p> : null}
                </div>
              ) : (
                renderPages(state)
              )}
            </div>
          </main>
        </div>
      </div>
      </AppUpdateProvider>
    </FeedbackProvider>
  );
}
