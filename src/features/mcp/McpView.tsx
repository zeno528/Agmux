import { useMenuExit } from "../../components/useMenuExit";
import { Activity, ChevronRight, CircleDashed, GitCompare, Globe, MoreHorizontal, Pencil, Plus, Terminal } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Trans, useTranslation } from "react-i18next";
import { api } from "../../api";
import { useFeedback } from "../../app/Feedback";
import { beginMcpProbe, deleteCachedMcpProbe, getCachedClaudeMcpServers, getCachedMcpProbe, getCachedMcpServers, getMcpDiffBadge, loadClaudeMcpServers, loadMcpServers, mcpDiffBadgeText, setCachedMcpProbe, setClaudeMcpServersCache, setMcpDiffBadge, setMcpServersCache, subscribeMcpDiffBadge, type McpProbeCacheEntry, type McpProbeScope } from "../../app/managementDataCache";
import { AppSwitch } from "../../components/AppSwitch";
import { ClientTargetSwitch } from "../../components/ClientTargetSwitch";
import { EmptyStateCard } from "../../components/EmptyStateCard";
import { TrashIcon } from "../../components/TrashIcon";
import { ManagementPageTitle } from "../../components/ManagementPageTitle";
import { McpIcon } from "../../components/McpIcon";
import { useFixedMenuPosition } from "../../components/useFixedMenuPosition";
import { useMenuDismiss } from "../../components/useMenuDismiss";
import type { McpDiffEntryAction, McpProbeResult, McpServerSpec, McpSyncDiffEntry, McpSyncError, McpSyncPreview } from "../../types";
import ClaudeMcpEdit from "./ClaudeMcpEdit";
import McpDiffPage from "./McpDiffPage";
import McpEdit from "./McpEdit";

type Transport = "http" | "stdio" | "unknown";

export function mcpSyncFailure(error: unknown): McpSyncError {
  if (error !== null && typeof error === "object" && "message" in error && typeof error.message === "string") {
    return { message: error.message, config_invalid: "config_invalid" in error && error.config_invalid === true };
  }
  return { message: String(error), config_invalid: false };
}

export type McpDiffVerb = "adopt" | "revert";
export type McpTarget = "codex" | "claude";

interface McpHeaderState {
  count?: number;
  editing: boolean;
  onCreate: () => void;
  onDiff?: () => void;
}

interface McpClientViewProps {
  activationEpoch: number;
  /// 侧栏重复点击本视图时递增；视图据此弹回一级。一级时已是初始值，setState 同值跳过，零反应。
  popEpoch: number;
  onHeaderChange: (header: McpHeaderState) => void;
}

/// 差异动作：只指向单个条目的单侧（mirror=数据库镜像，live=config.toml）；
/// fragment 为空表示删除该侧的条目。
export type McpDiffAction = { side: "mirror" | "live" } & McpDiffEntryAction;

export function McpTargetSwitch({ value, onChange }: { value: McpTarget; onChange: (target: McpTarget) => void }) {
  const { t } = useTranslation("mcp");
  const codexBadge = useSyncExternalStore(subscribeMcpDiffBadge, getMcpDiffBadge, getMcpDiffBadge);
  const claudeBadge = useSyncExternalStore(subscribeMcpDiffBadge, () => getMcpDiffBadge("claude"), () => getMcpDiffBadge("claude"));
  const badges = { codex: mcpDiffBadgeText(codexBadge), claude: mcpDiffBadgeText(claudeBadge) };
  return (
    <ClientTargetSwitch
      className="mcp-target-switch"
      value={value}
      onChange={onChange}
      label={t("target.label")}
      labels={{ codex: t("target.codex"), claude: t("target.claude") }}
      badges={badges}
    />
  );
}

/// 差异×动词到外科手术原语的唯一映射——每条命令只碰单个条目的单侧（镜像或 live），
/// 不得使用 codexSaveMcpServer/codexDeleteMcpServer（它们会同时修改 live，无法表达只采纳镜像）：
/// 同步 = 采纳外部修改（live 片段写入镜像；外部已删除的删除镜像条目）；
/// 撤销 = 回退外部修改（数据库片段写回 live；外部新增的从 live 移除）。
export function mcpEntryAction(entry: McpSyncDiffEntry, verb: McpDiffVerb): McpDiffAction | null {
  if (verb === "adopt") {
    if (entry.kind === "db_only") return { side: "mirror", name: entry.name, fragment: null };
    return entry.live_toml ? { side: "mirror", name: entry.name, fragment: entry.live_toml } : null;
  }
  if (entry.kind === "live_only") return { side: "live", name: entry.name, fragment: null };
  return entry.db_toml ? { side: "live", name: entry.name, fragment: entry.db_toml } : null;
}

function mcpServerFingerprint(server: McpServerSpec) {
  const { enabled, startup_timeout_sec, tool_timeout_sec, ...connection } = server;
  let hash = 2166136261;
  for (const char of JSON.stringify(connection)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  // ponytail: 非加密哈希只用于缓存键；若未来要求抗碰撞，再换 Web Crypto。
  return (hash >>> 0).toString(36);
}

function cachedProbeEntries(servers: McpServerSpec[], scope: McpProbeScope) {
  const entries: Record<string, McpProbeCacheEntry> = {};
  for (const server of servers) {
    const entry = getCachedMcpProbe(server.name, mcpServerFingerprint(server), scope);
    if (entry) entries[server.name] = entry;
  }
  return entries;
}

/// MCP 探测状态机：Codex 与 Claude 两页共用同一套探测/工具清单/缓存逻辑，缓存按 scope 隔离。
/// probe 一条函数覆盖两条路径：includeTools=false 只验连通（结果连同细节入库缓存），
/// includeTools=true 拉工具清单，同时更新连接状态；工具清单自身的错误不改变连通结论。
/// manual 控制加载状态、用户反馈与后端日志级别。
export function useMcpProbes(scope: McpProbeScope, servers: McpServerSpec[]) {
  const feedback = useFeedback();
  const { t } = useTranslation("mcp");
  const [probingNames, setProbingNames] = useState<Record<string, boolean>>({});
  const [probeEntries, setProbeEntries] = useState(() => cachedProbeEntries(servers, scope));
  const [toolsOpen, setToolsOpen] = useState<Record<string, boolean>>({});
  const [toolsLoading, setToolsLoading] = useState<Record<string, boolean>>({});
  const loadingRequests = useRef<Record<string, { fingerprint: string; isCurrent: () => boolean }>>({});

  const notifyFailure = (name: string, message: string, state?: McpProbeResult["connection_state"]) => {
    if (state === "unknown") feedback.warning(t("list.connectionUnknown", { name }));
    else if (state === "authentication_required") feedback.warning(t("list.authenticationRequired", { name, client: scope === "codex" ? "Codex" : "Claude Code" }));
    else if (/(超时|timeout|timed out)/i.test(message)) feedback.warning(t("list.connectionTimeout", { name })); // i18n-exempt: 匹配后端错误原文
    else feedback.error(t("list.connectionFailed", { name }));
  };

  /// 列表刷新保留连接配置未变的展开项，避免后台刷新打断正在查看的工具。
  const applyCache = (nextServers: McpServerSpec[]) => {
    const previous = new Map(servers.map((server) => [server.name, mcpServerFingerprint(server)]));
    const unchanged = new Set(nextServers.flatMap((server) =>
      server.enabled !== false && previous.get(server.name) === mcpServerFingerprint(server) ? [server.name] : []));
    const retain = (flags: Record<string, boolean>) => Object.fromEntries(Object.entries(flags).filter(([name]) => unchanged.has(name)));
    setProbeEntries(cachedProbeEntries(nextServers, scope));
    setToolsOpen(retain);
    setToolsLoading(retain);
  };

  const probe = async (server: McpServerSpec, { includeTools = false, manual = true }: { includeTools?: boolean; manual?: boolean } = {}) => {
    const name = server.name;
    const fingerprint = mcpServerFingerprint(server);
    const toolRequest = loadingRequests.current[`tools:${name}`];
    if (!manual && !includeTools && toolRequest?.fingerprint === fingerprint && toolRequest.isCurrent()) return;
    const isCurrent = beginMcpProbe(name, scope);
    const loadingKey = `${includeTools ? "tools" : "connection"}:${name}`;
    const setLoading = includeTools ? setToolsLoading : setProbingNames;
    loadingRequests.current[loadingKey] = { fingerprint, isCurrent };
    const remember = (result: McpProbeResult) => {
      const fetchedTools = includeTools && result.ok && !result.tools_error;
      const cached = fetchedTools ? null : getCachedMcpProbe(name, fingerprint, scope);
      const entry = { fingerprint, result, toolsLoaded: fetchedTools || cached?.toolsLoaded === true };
      if (cached?.toolsLoaded) {
        entry.result = { ...result, tools: cached.result.tools, tools_truncated: cached.result.tools_truncated,
          tools_error: includeTools ? result.tools_error : cached.result.tools_error };
      }
      setProbeEntries((current) => ({ ...current, [name]: entry }));
      setCachedMcpProbe(name, entry, scope);
    };
    if (includeTools) setToolsOpen((current) => ({ ...current, [name]: true }));
    if (manual) setLoading((current) => ({ ...current, [name]: true }));
    try {
      const result = await api.probeMcpServer(name, includeTools, manual, scope);
      if (!isCurrent()) return;
      remember(result);
      if (includeTools) {
        if (!result.ok) throw new Error(result.error ?? t("list.connectionFailed", { name }));
        if (result.tools_error) throw new Error(result.tools_error);
      } else if (manual) {
        if (result.ok) feedback.success(t("list.connectionSuccess", { name, ms: result.latency_ms ?? "-" }));
        else notifyFailure(name, result.error ?? "", result.connection_state);
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (includeTools) {
        if (manual) feedback.error(String(error));
      } else {
        remember({ ok: false, connection_state: "unknown", latency_ms: null, status: null, protocol_version: null, server_info: null, tools: [], tools_truncated: false, error: String(error), tools_error: null });
        if (manual) notifyFailure(name, String(error), "unknown");
      }
    } finally {
      if (loadingRequests.current[loadingKey]?.isCurrent === isCurrent) {
        delete loadingRequests.current[loadingKey];
        setLoading((current) => { const next = { ...current }; delete next[name]; return next; });
      }
    }
  };

  const toggleTools = (server: McpServerSpec) => {
    if (server.enabled === false) return;
    const name = server.name;
    if (toolsOpen[name] || toolsLoading[name]) {
      setToolsOpen((current) => ({ ...current, [name]: !toolsOpen[name] }));
      return;
    }
    void probe(server, { includeTools: true });
  };

  /// 应用级开关：两页只差刷新策略（refreshAfter）与乐观回滚（optimistic）。
  /// optimistic 点击即翻列表与缓存，失败用其返回的回滚函数还原（模式对齐拆分前的旧实现）。
  const [togglingName, setTogglingName] = useState("");
  const toggleEnabled = async (server: McpServerSpec, enabled: boolean, refreshAfter: () => Promise<unknown>, optimistic?: (server: McpServerSpec, enabled: boolean) => () => void) => {
    if (togglingName) return;
    setTogglingName(server.name);
    const rollback = optimistic?.(server, enabled);
    try {
      await api.setMcpServerEnabled(server.name, scope, enabled);
      if (!enabled) deleteCachedMcpProbe(server.name, scope);
      await refreshAfter();
      feedback.success(t("feedback.updated"));
    } catch (error) {
      rollback?.();
      feedback.error(String(error));
    } finally {
      setTogglingName("");
    }
  };

  return { probingNames, probeEntries, toolsOpen, toolsLoading, probe, toggleTools, toggleEnabled, applyCache };
}

/// 开关的乐观翻转（Codex/Claude 两页共用，只差缓存写入口）：点击即翻列表与列表缓存，
/// 失败由 toggleEnabled 调用返回的回滚函数还原到点击前的 enabled 值（模式对齐拆分前旧实现）。
function optimisticToggleEnabled(setServers: (update: (current: McpServerSpec[]) => McpServerSpec[]) => void, writeCache: (items: McpServerSpec[]) => void) {
  return (server: McpServerSpec, enabled: boolean): () => void => {
    const previous = server.enabled;
    const apply = (value: boolean | null) => setServers((current) => {
      const next = current.map((item) => item.name === server.name ? { ...item, enabled: value } : item);
      writeCache(next);
      return next;
    });
    apply(enabled ? null : false);
    return () => apply(previous);
  };
}

function transportOf(server: McpServerSpec): Transport { return server.url ? "http" : server.command ? "stdio" : "unknown"; }

/// 列表排序：类型分组（stdio 本地 → http 远程 → unknown 兜底）优先，组内按名称。
const transportOrder: Record<Transport, number> = { stdio: 0, http: 1, unknown: 2 };

export function compareMcpServers(left: McpServerSpec, right: McpServerSpec): number {
  return transportOrder[transportOf(left)] - transportOrder[transportOf(right)] || left.name.localeCompare(right.name);
}

type McpServerRowProps = {
  server: McpServerSpec;
  result: McpProbeResult | undefined;
  probing: boolean;
  detailsVisible: boolean;
  toolsBusy: boolean;
  toolsLoaded: boolean;
  onEdit: (server: McpServerSpec) => void;
  onDelete: (server: McpServerSpec) => void;
  onProbe: (server: McpServerSpec) => void;
  onToggleTools: (server: McpServerSpec) => void;
  onToggleEnabled?: (server: McpServerSpec, enabled: boolean) => void;
};

export function McpServerRow({ server, result, probing, detailsVisible, toolsBusy, toolsLoaded, onEdit, onDelete, onProbe, onToggleTools, onToggleEnabled }: McpServerRowProps) {
  const { t } = useTranslation("mcp");
  const detailsId = useId();
  const unknown = result?.connection_state === "unknown";
  const needsAuth = result?.connection_state === "authentication_required";
  const connectionLabel = t(server.enabled === false ? "list.testConnectionDisabled"
    : probing ? "list.connectionStateChecking"
    : !result ? "list.connectionStateUntested"
    : unknown ? "list.connectionStateUnknown"
    : needsAuth ? "list.connectionStateAuthRequired"
    : result.ok ? "list.connectionStateConnected" : "list.connectionStateUnavailable");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuStyle = useFixedMenuPosition(menuOpen, menuTriggerRef.current, menuRef, "end");
  useMenuDismiss(menuOpen, menuTriggerRef, menuRef, setMenuOpen);
  useMenuExit(menuOpen, menuRef);
  const transport = transportOf(server);
  const Icon = transport === "http" ? Globe : transport === "stdio" ? Terminal : CircleDashed;
  const toolsTitle = t(detailsVisible ? "list.collapseTools" : "list.toolsButton", { name: server.name });
  const connection = server.url || (server.command && [server.command, ...server.args.slice(0, 2)].join(" "));
  const version = result?.server_info?.version;
  const detailError = result?.error || result?.tools_error;
  const tools = result?.tools.slice().sort((left, right) => left.name.localeCompare(right.name));
  const menu = (menuOpen || menuStyle) ? createPortal(
    <div ref={menuRef} className="app-select-menu app-popover" data-open={menuOpen} data-popover-in={menuOpen ? "" : undefined} inert={!menuOpen} role="menu" aria-label={t("list.moreTooltip")} style={{ ...menuStyle, minWidth: "10rem" }}>
      <button type="button" role="menuitem" className="app-select-option app-selection-state" onClick={() => { setMenuOpen(false); onEdit(server); }}>
        <span className="flex items-center gap-2"><Pencil className="h-4 w-4" strokeWidth={2} aria-hidden="true" />{t("list.editTooltip")}</span>
      </button>
      <button type="button" role="menuitem" className="app-select-option app-selection-state disabled:cursor-not-allowed disabled:opacity-40" disabled={probing || server.enabled === false} onClick={() => { setMenuOpen(false); onProbe(server); }}>
        <span className="flex items-center gap-2"><Activity className="h-4 w-4" strokeWidth={2} aria-hidden="true" />{t("list.testConnection")}</span>
      </button>
      <button type="button" role="menuitem" className="app-select-option app-selection-state app-select-option--danger" onClick={() => { setMenuOpen(false); onDelete(server); }}>
        <span className="flex items-center gap-2"><TrashIcon />{t("edit.uninstall")}</span>
      </button>
    </div>,
    document.body,
  ) : null;

  return (
    <li className={detailsVisible ? "apple-disclosure--open mcp-tools-disclosure" : undefined}>
      <div className="apple-list-row">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            className="apple-icon-button shrink-0 disabled:opacity-40"
            aria-label={toolsTitle}
            title={toolsTitle}
            aria-expanded={detailsVisible}
            aria-controls={detailsId}
            disabled={server.enabled === false}
            onClick={() => onToggleTools(server)}
          >
            <ChevronRight className="apple-disclosure__icon h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </button>
          <span className="settings-icon-tile grid h-8 w-8 shrink-0 place-items-center rounded-lg text-accent">
            <Icon className="h-4 w-4" strokeWidth={2} />
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-semibold leading-tight" title={server.name}>{server.name}</span>
              {version ? <span className="plan-badge max-w-28" title={version}><span className="truncate">{version}</span></span> : null}
            </div>
            <div className="mono muted meta-xs mt-0.5 truncate" title={connection ?? undefined}>
              {connection ? `${transport.toUpperCase()} · ${connection}` : t("transport.unknown")}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="muted meta-xs flex items-center gap-1.5 whitespace-nowrap" title={result?.error ?? connectionLabel}>
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${server.enabled === false || probing || !result || unknown ? "bg-(--text-secondary)" : needsAuth ? "bg-(--warning)" : result.ok ? "bg-success" : "bg-(--danger)"}`}
              aria-hidden="true"
            />
            {connectionLabel}
          </span>
          <button
            ref={menuTriggerRef}
            type="button"
            className="apple-icon-button text-[var(--text-secondary)] enabled:hover:text-accent"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={t("list.moreTooltip")}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MoreHorizontal className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </button>
          {onToggleEnabled ? <AppSwitch size="sm" checked={server.enabled !== false} label={t("list.enableServer", { name: server.name })} onCheckedChange={(value) => onToggleEnabled(server, value)} /> : null}
        </div>
      </div>
      <div id={detailsId} className="apple-disclosure__content" data-awaiting-tools={toolsBusy && !toolsLoaded && !tools?.length ? "" : undefined} aria-busy={toolsBusy} aria-hidden={!detailsVisible} inert={!detailsVisible}>
        <div className="apple-disclosure__body">
          <div className="pe-2 pb-3 ps-22 empty:hidden">
            {detailError && <p className="muted meta-xs break-words">{detailError}</p>}
            {result?.auth_status === "oAuth" && <span className="muted meta-xs me-2">{t("list.oauthAuthorized")}</span>}
            {toolsLoaded && <span className="muted meta-xs">{t("list.toolCount", { count: tools?.length ?? 0 })}</span>}
            {tools?.length ? (
              <ul className="apple-list-card mt-1 max-h-64 list-none overflow-y-auto" role="list" tabIndex={0}>
                {tools.map(({ name, description }) => (
                  <li key={name} className="grid min-h-8 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-4 text-xs">
                    <code className="mono truncate" title={name}>{name}</code>
                    <span className="muted truncate" title={description ?? undefined}>{description}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </div>
      {menu}
    </li>
  );
}

export function McpClientView({ target, activationEpoch, popEpoch, onHeaderChange }: McpClientViewProps & { target: McpTarget }) {
  const feedback = useFeedback();
  const { t } = useTranslation("mcp");
  const cachedServers = target === "codex" ? getCachedMcpServers() : getCachedClaudeMcpServers();
  const [servers, setServers] = useState<McpServerSpec[]>(() => cachedServers ?? []);
  const [loaded, setLoaded] = useState(cachedServers !== null);
  const [loadError, setLoadError] = useState("");
  const [editingServer, setEditingServer] = useState<{ server: McpServerSpec; source?: string | null } | null>(null);
  const editRequest = useRef<symbol | null>(null);
  const [creatingServer, setCreatingServer] = useState(false);
  const { probingNames, probeEntries, toolsOpen, toolsLoading, probe, toggleTools, toggleEnabled, applyCache } = useMcpProbes(target, servers);
  const optimisticToggle = optimisticToggleEnabled(setServers, target === "codex" ? setMcpServersCache : setClaudeMcpServersCache);
  const [syncPreview, setSyncPreview] = useState<McpSyncPreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [previewConfigInvalid, setPreviewConfigInvalid] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [resolving, setResolving] = useState(false);
  const previewInFlight = useRef(false);

  const closeEdit = () => {
    editRequest.current = null;
    setEditingServer(null);
    setCreatingServer(false);
  };

  // 侧栏重复点击本视图 = 弹回一级；只清子页状态，不刷新（保存流程自带刷新，弹回不产生数据变化）。
  useEffect(() => {
    if (!popEpoch) return;
    closeEdit();
    setDiffOpen(false);
  }, [popEpoch]);

  const loadPreview = async () => {
    if (previewInFlight.current) return;
    previewInFlight.current = true;
    try {
      const preview = await (target === "codex" ? api.codexMcpSyncPreview() : api.claudeMcpSyncPreview());
      setSyncPreview(preview);
      setPreviewError("");
      setPreviewConfigInvalid(false);
      if (!preview.entries.length) setDiffOpen(false);
      // 侧栏角标与页面同源：页面查到就写回共享缓存
      setMcpDiffBadge({ count: preview.entries.length, error: false }, target);
    }
    catch (error) {
      const failure = mcpSyncFailure(error);
      setPreviewError(failure.message);
      setPreviewConfigInvalid(failure.config_invalid);
      setSyncPreview(null);
      // 检查失败也写回侧栏；只有后端确认解析失败才允许重建。
      setMcpDiffBadge({ count: 0, error: true }, target);
    }
    finally { previewInFlight.current = false; }
  };
  /// 重新读列表 + 查差异，顺带决定要不要重连 MCP。
  /// 规则只有一条：**只有配置真的被改过的那几台才值得重连**——重连意味着把本机
  /// stdio 服务真的拉起来再发网络请求，不能因为"数据变了"就无脑全量重探。
  /// probe 不传 = 全连（挂载、整段重建这类配置整体变了的场景）；
  /// `[]` = 一台都不连；`[name]` = 只连这几台。
  /// 调用方若还要单独处理某一台（比如刚保存的要验一次连通），传 `[]`
  /// 再自己调 probeServer——不要用"跳过它"来绕，那会把其余几台也全探一遍。
  const refresh = async (force = false, only?: string[]) => {
    let next: McpServerSpec[] | null = null;
    try {
      next = await (target === "codex" ? loadMcpServers(force) : loadClaudeMcpServers(force));
      setServers(next);
      applyCache(next);
      setLoadError("");
    } catch (error) { setLoadError(String(error)); }
    finally { setLoaded(true); }
    if (next) {
      const targets = only ? next.filter((server) => only.includes(server.name)) : next;
      const enabledTargets = targets.filter((server) => server.enabled !== false);
      if (enabledTargets.length) void Promise.all(enabledTargets.map((server) => probe(server, { manual: false })));
    }
    await loadPreview();
    return next;
  };
  const probedOnceRef = useRef(false);
  useEffect(() => {
    // StrictMode 下 effect 双跑共用同一实例，必须用 ref 防重入，
    // 否则每次进页全量探测两遍（stdio 服务器会被拉起两次）
    if (probedOnceRef.current) return;
    probedOnceRef.current = true;
    void refresh(true);
  }, []);

  // 窗口激活时刷新列表和差异，并复查 Codex 远程服务的外部授权变化。
  const previousActivation = useRef(activationEpoch);
  useEffect(() => {
    if (previousActivation.current === activationEpoch) return;
    previousActivation.current = activationEpoch;
    // 浏览器授权后回到窗口，重新经 Codex 验证远程 MCP 的最新授权与连接。
    void refresh(true, target === "codex" ? servers.filter((server) => server.url).map((server) => server.name) : []);
  }, [activationEpoch]);

  const removeServer = async (server: McpServerSpec) => {
    const confirmed = await feedback.confirm({ title: t("confirm.deleteTitle"), description: <Trans ns="mcp" i18nKey="confirm.deleteDescription" values={{ name: server.name }} components={{ strong: <strong /> }} />, confirmText: t("confirm.delete"), destructive: true });
    if (!confirmed) return;
    try {
      await (target === "codex" ? api.codexDeleteMcpServer(server.name) : api.claudeDeleteMcpServer(server.name));
      deleteCachedMcpProbe(server.name, target);
      setEditingServer(null);
      feedback.success(t("feedback.deleted"));
      // 删掉的那台已经不存在了，其余几台的配置一个字没动 → 一台都不用重连
      await refresh(true, []);
    }
    catch (error) { feedback.error(String(error)); }
  };

  const applyDiffActions = (actions: McpDiffEntryAction[], verb: McpDiffVerb) =>
    target === "claude" ? api.claudeResolveMcpEntries(actions, verb === "adopt")
      : verb === "adopt" ? api.setMcpMirrorEntries(actions) : api.revertMcpLiveEntries(actions);

  const resolveEntry = async (entry: McpSyncDiffEntry, verb: McpDiffVerb) => {
    if (resolving) return;
    const action = mcpEntryAction(entry, verb);
    if (!action) { feedback.error(t("diff.resolveFailed", { name: entry.name })); return; }
    setResolving(true);
    try {
      await applyDiffActions([{ name: action.name, fragment: action.fragment }], verb);
      feedback.success(t(verb === "adopt" ? "diff.adoptedToast" : "diff.revertedToast", { name: entry.name }));
      // 同步只写数据库镜像，配置文件没被碰过 → 一台都不用重连；
      // 撤回写回了 live，只有这一台的内容变了 → 只重连它
      await refresh(true, verb === "revert" ? [entry.name] : []);
    } catch (error) { feedback.error(String(error)); }
    finally { setResolving(false); }
  };

  const resolveAll = async (verb: McpDiffVerb) => {
    if (resolving || !syncPreview?.entries.length) return;
    const entries = syncPreview.entries;
    // 整批一次提交：后端在一个文档里逐条原地改写，只备份并写盘一次；
    // 逐条调用会各备份一次，把备份保留池里操作前的那份挤掉，且中途失败会留下半完成状态
    const actions = entries
      .map((entry) => mcpEntryAction(entry, verb))
      .filter((action): action is McpDiffAction => action !== null)
      .map(({ name, fragment }) => ({ name, fragment }));
    if (!actions.length) return;
    const confirmed = await feedback.confirm({
      title: t(verb === "adopt" ? "diff.adoptAll" : "diff.revertAll"),
      description: t(verb === "adopt" ? "diff.confirmAdoptAll" : "diff.confirmRevertAll", { count: actions.length }),
      confirmText: verb === "adopt" ? t("diff.adoptAll") : t("diff.revertAll"),
      destructive: verb === "revert",
    });
    if (!confirmed) return;
    setResolving(true);
    try {
      const count = await applyDiffActions(actions, verb);
      feedback.success(t("diff.resolvedAllToast", { count }));
      // 同 resolveEntry：同步不碰配置文件，撤回只动被处理的那几台
      await refresh(true, verb === "revert" ? actions.map((action) => action.name) : []);
    } catch (error) { feedback.error(String(error)); }
    finally { setResolving(false); }
  };

  const rebuildFromDatabase = async () => {
    if (resolving) return;
    setResolving(true);
    try {
      const count = await api.restoreMcpFromDatabase();
      feedback.success(t("feedback.restoredToLive", { count }));
      setDiffOpen(false);
      await refresh(true);
    } catch (error) { feedback.error(String(error)); }
    finally { setResolving(false); }
  };

  const openEdit = async (server: McpServerSpec) => {
    const request = Symbol();
    editRequest.current = request;
    setEditingServer({ server });
    try {
      const source = target === "claude" ? await api.claudeGetMcpServerJson(server.name)
        : (await api.codexGetMcpServerToml(server.name)) ?? await api.patchMcpFragment(`[mcp_servers.${server.name}]\n`, server);
      if (editRequest.current === request) setEditingServer({ server, source });
    } catch (error) {
      if (editRequest.current !== request) return;
      setEditingServer(null);
      feedback.error(String(error));
    }
  };

  const orderedServers = [...servers].sort(compareMcpServers);
  const editing = diffOpen || Boolean(editingServer) || creatingServer;
  useLayoutEffect(() => {
    onHeaderChange({
      count: loaded ? servers.length : undefined, editing,
      onCreate: () => setCreatingServer(true), onDiff: () => setDiffOpen(true),
    });
  }, [onHeaderChange, loaded, servers.length, editing]);

  if (diffOpen) {
    return (
      <McpDiffPage
        target={target}
        preview={syncPreview}
        previewError={previewError}
        configInvalid={previewConfigInvalid}
        resolving={resolving}
        onBack={() => setDiffOpen(false)}
        onResolve={(entry, verb) => void resolveEntry(entry, verb)}
        onResolveAll={(verb) => void resolveAll(verb)}
        onRebuild={target === "codex" ? () => void rebuildFromDatabase() : undefined}
      />
    );
  }
  if (editingServer || creatingServer) {
    if (target === "claude") return (
      <ClaudeMcpEdit
        server={editingServer?.server ?? null}
        initialSource={editingServer ? editingServer.source : null}
        create={creatingServer}
        onBack={closeEdit}
        onSaved={(name) => { closeEdit(); void refresh(true, [name]); }}
      />
    );
    return (
      <McpEdit
        server={editingServer?.server ?? null}
        initialSource={editingServer ? editingServer.source ?? undefined : ""}
        create={creatingServer}
        onBack={(savedServer) => {
          closeEdit();
          void (async () => {
            // 保存后必须单独验一次这台的连通性——保存的最终结论就是"它还能不能用"。
            // 只探这一台：其余几台的配置一个字没动，没有理由重连。
            // 顺序不能反：refresh 结尾会拿缓存整体重铺一遍探测结果，而刚改过的这台
            // 指纹已变、缓存里没有它，先探会被刷掉，灯反而灭。所以先等列表对齐再探，
            // 且用表单保存下来的 spec 直接探，不依赖 refresh 的返回值（它可能为 null）。
            try { await refresh(true, []); } catch { /* 列表刷新失败不拖累连通性验证 */ }
            if (savedServer) await probe(savedServer, { manual: false });
          })();
        }}
      />
    );
  }
  return (
    <div className="apple-edit-content">
      {loadError ? (
        <p className="muted mt-4 text-sm">
          {loadError}
          {loaded && target === "codex" ? t("list.loadErrorHint") : ""}
        </p>
      ) : null}
      {!servers.length ? (
        <EmptyStateCard loading={!loaded} icon={<McpIcon className="h-5 w-5" />}>
          <p className="muted">{t("empty.description")}</p>
        </EmptyStateCard>
      ) : (
        <ul className="apple-list-card mcp-server-list list-none" role="list" aria-label={t("list.title")}>
          {orderedServers.map((server) => (
            <McpServerRow
              key={server.name}
              server={server}
              result={probeEntries[server.name]?.result}
              probing={Boolean(probingNames[server.name])}
              detailsVisible={Boolean(toolsOpen[server.name])}
              toolsBusy={Boolean(toolsLoading[server.name])}
              toolsLoaded={Boolean(probeEntries[server.name]?.toolsLoaded)}
              onEdit={(server) => void openEdit(server)}
              onDelete={(target) => void removeServer(target)}
              onProbe={(target) => void probe(target)}
              onToggleTools={(target) => void toggleTools(target)}
              onToggleEnabled={(target, enabled) => void toggleEnabled(target, enabled, () => refresh(true, enabled ? [target.name] : []), optimisticToggle)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

export default function McpView({ activationEpoch, popEpoch }: { activationEpoch: number; popEpoch: number }) {
  const { t } = useTranslation("mcp");
  const [target, setTarget] = useState<McpTarget>("codex");
  const [header, setHeader] = useState<McpHeaderState | null>(null);
  const targetBadge = useSyncExternalStore(subscribeMcpDiffBadge, () => getMcpDiffBadge(target), () => getMcpDiffBadge(target));

  // 客户端仅上报页头数据；切换器在父层保持同一实例，CSS 才能从旧位置过渡到新位置。
  return (
    <section className={header?.editing ? "contents" : "apple-scroll-page mx-auto w-full max-w-none"}>
      {!header?.editing ? (
        <header className="apple-page-bar flex-wrap justify-between gap-4">
          <ManagementPageTitle
            icon={<span className="settings-icon-tile grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-accent"><McpIcon className="h-[22px] w-[22px]" /></span>}
            title={t("list.title")}
            count={header?.count}
            countLabel={header?.count !== undefined ? t("list.serverCount", { count: header.count }) : undefined}
          />
          <div className="flex w-full max-w-2xl flex-wrap items-center justify-end gap-2">
            <McpTargetSwitch key="target-switch" value={target} onChange={setTarget} />
            <button type="button" className="apple-action-button apple-action-button--plain" disabled={!header} onClick={header?.onCreate}>
              <Plus className="h-4 w-4" strokeWidth={2} />
              {t("list.addServer")}
            </button>
          </div>
        </header>
      ) : null}
      {!header?.editing && mcpDiffBadgeText(targetBadge) ? (
        <div className="flex items-center gap-3 rounded-[var(--radius-control)] px-3 py-2">
          <GitCompare className="h-4 w-4 shrink-0 text-accent" strokeWidth={2} />
          <span className="setting-description min-w-0 flex-1">
            {targetBadge?.error ? t("list.diffUnavailable") : t("list.diffNotice", { count: targetBadge?.count ?? 0 })}
          </span>
          <button type="button" className="apple-inline-btn shrink-0" disabled={!header} onClick={header?.onDiff}>{t("list.viewDiff")}</button>
        </div>
      ) : null}
      <McpClientView key={target} target={target} activationEpoch={activationEpoch} popEpoch={popEpoch} onHeaderChange={setHeader} />
    </section>
  );
}
