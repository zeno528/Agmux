import { AppWindow, ArrowUp, Blocks, RefreshCw, Store } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api";
import { useFeedback } from "../../app/Feedback";
import {
  getCachedPluginCatalog,
  getCachedPluginMarketplaces,
  getCachedPlugins,
  getCachedCodexApps,
  loadCodexApps,
  loadPluginMarketplaces,
  loadPlugins,
  loadPluginCatalog,
  setCachedPluginCatalog,
  setCachedPlugins,
} from "../../app/managementDataCache";
import { AppDialog } from "../../components/AppDialog";
import { AppSwitch } from "../../components/AppSwitch";
import { EmptyStateCard } from "../../components/EmptyStateCard";
import { LoadingSpinner } from "../../components/LoadingSpinner";
import { ManagementPageTitle } from "../../components/ManagementPageTitle";
import { TrashIcon } from "../../components/TrashIcon";
import PluginDetailView from "./PluginDetailView";
import { PluginCardSkeletons } from "./components/PluginCardSkeletons";
import { PluginCard } from "./components/PluginCard";
import { PluginStatusDot } from "./components/PluginStatusDot";
import PluginMarketplaceSources, { PluginMarketplaceRow } from "./components/PluginMarketplaceSources";
import {
  comparePlugins,
  matchesQuery,
  resolveAppIcon,
} from "./pluginMeta";
import type { PluginHeaderState } from "./PluginsView";
import type { AppState, MarketplacePlugin, PluginMarketplace, PluginSummary, PluginUpdate } from "../../types";

type AvailablePlugin = MarketplacePlugin & { marketplaceName: string };

export default function CodexPluginsView({
  state,
  activationEpoch,
  popEpoch,
  query,
  search,
  onHeaderChange,
}: {
  state: AppState;
  activationEpoch: number;
  popEpoch: number;
  query: string;
  search: ReactNode;
  onHeaderChange: (header: PluginHeaderState) => void;
}) {
  const feedback = useFeedback();
  const { t } = useTranslation("plugins");
  // 缓存命中即首帧直出，不等微任务回填；未命中时保持加载态走正常请求
  const [plugins, setPlugins] = useState<PluginSummary[]>(() => getCachedPlugins() ?? []);
  const [loaded, setLoaded] = useState(() => getCachedPlugins() !== null);
  const [loadError, setLoadError] = useState("");
  const [section, setSection] = useState<"plugins" | "apps">("plugins");
  const [apps, setApps] = useState(() => getCachedCodexApps() ?? []);
  const [appsLoaded, setAppsLoaded] = useState(() => getCachedCodexApps() !== null);
  const [appsError, setAppsError] = useState("");
  const [marketplaces, setMarketplaces] = useState<PluginMarketplace[]>(() => getCachedPluginMarketplaces() ?? []);
  const [marketsLoaded, setMarketsLoaded] = useState(() => getCachedPluginMarketplaces() !== null);
  const [marketsError, setMarketsError] = useState<string | null>(null);
  const thirdPartyMarketplaces = useMemo(() => marketplaces.filter((marketplace) => marketplace.kind === "third-party"), [marketplaces]);
  const marketsByName = useMemo(() => new Map(thirdPartyMarketplaces.map((marketplace) => [marketplace.name, marketplace])), [thirdPartyMarketplaces]);
  const hasThirdPartyMarketplaces = thirdPartyMarketplaces.length > 0;
  const [catalog, setCatalog] = useState(() => getCachedPluginCatalog() ?? []);
  const [catalogError, setCatalogError] = useState("");
  const [catalogRefreshed, setCatalogRefreshed] = useState(false);
  const [updates, setUpdates] = useState<PluginUpdate[]>([]);
  const [checking, setChecking] = useState(false);
  const [selectedPlugin, setSelectedPlugin] = useState<PluginSummary | null>(null);
  const [showSources, setShowSources] = useState(false);
  const [pluginAction, setPluginAction] = useState<{ id: string; kind: "install" | "remove" | "toggle" | "upgrade" } | null>(null);
  const activePluginId = pluginAction?.id;
  const busy = Boolean(activePluginId) || checking;
  const [removingMarket, setRemovingMarket] = useState("");
  const [refreshingMarket, setRefreshingMarket] = useState("");
  const thirdPartyProfile =
    state.codex_profiles.find((profile) => profile.id === state.active_codex_profile_id)?.kind === "third_party";

  const refreshCatalog = async (changed?: { id: string; installed: boolean }) => {
    try {
      const items = await loadPluginCatalog(true);
      const next = changed ? items.map((item) => item.plugin_id === changed.id ? { ...item, installed: changed.installed } : item) : items;
      if (changed) setCachedPluginCatalog(next);
      setCatalog(next);
      setCatalogRefreshed(true);
      setCatalogError("");
    } catch (error) {
      setCatalogError(String(error));
      throw error;
    }
  };

  const refresh = async (force = false) => {
    try {
      const items = await loadPlugins(force);
      setPlugins(items);
      setSelectedPlugin((previous) => previous
        ? items.find((item) => item.desktop_visible && item.name === previous.name && item.marketplace === previous.marketplace) ?? null
        : null);
      setLoadError("");
    } catch (error) {
      setLoadError(String(error));
    } finally {
      setLoaded(true);
    }
  };
  useEffect(() => {
    // 先显缓存（命中即回），后台再强制取一次最新，保证外部变更能浮上来
    setCatalogRefreshed(false);
    void refresh();
    void refresh(true);
    void refreshMarketplaces(true);
  }, [activationEpoch]);
  useEffect(() => {
    if (loaded && hasThirdPartyMarketplaces && !catalogRefreshed) void refreshCatalog().catch(() => undefined);
  }, [loaded, hasThirdPartyMarketplaces, catalogRefreshed]);
  useEffect(() => {
    let cancelled = false;
    void loadCodexApps(true).then((items) => {
      if (!cancelled) { setApps(items); setAppsError(""); }
    }).catch((error: unknown) => {
      if (!cancelled) setAppsError(String(error));
    }).finally(() => {
      if (!cancelled) setAppsLoaded(true);
    });
    return () => { cancelled = true; };
  }, [activationEpoch]);
  // 侧栏重复点击本视图 = 弹回一级；只清子页与弹层状态，不刷新（安装/卸载流程自带刷新）。
  useEffect(() => {
    if (!popEpoch) return;
    setSelectedPlugin(null);
    setShowSources(false);
  }, [popEpoch]);

  const refreshMarketplaces = async (force = false) => {
    try {
      setMarketplaces(await loadPluginMarketplaces(force));
      setMarketsError(null);
    } catch (error) {
      setMarketsError(String(error));
    } finally {
      setMarketsLoaded(true);
    }
  };

  const installedIds = useMemo(() => new Set(plugins.map((plugin) => `${plugin.name}@${plugin.marketplace}`)), [plugins]);
  const orderedPlugins = useMemo(() => plugins.filter((plugin) => plugin.desktop_visible).sort(comparePlugins), [plugins]);
  const visibleInstalled = orderedPlugins.filter((plugin) => matchesQuery(plugin, query));

  const available = useMemo<AvailablePlugin[]>(() => {
    return catalog
      .filter((plugin) => !plugin.installed && !installedIds.has(plugin.plugin_id))
      .map((plugin) => ({ ...plugin, marketplaceName: plugin.plugin_id.slice(plugin.plugin_id.lastIndexOf("@") + 1) }))
      .filter((plugin) => marketsByName.has(plugin.marketplaceName)
        && matchesQuery({ name: `${plugin.name} ${plugin.display_name ?? ""} ${plugin.description ?? ""}` }, query))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [catalog, installedIds, query, marketsByName]);

  const loading = !loaded || !marketsLoaded || (hasThirdPartyMarketplaces && !catalogRefreshed && !catalogError);
  const visibleCount = loaded ? visibleInstalled.length + available.length : null;
  const availableError = marketsError || (hasThirdPartyMarketplaces ? catalogError : "");
  const updatesById = new Map(updates.map((update) => [`${update.name}@${update.marketplace}`, update]));

  const install = async (plugin: AvailablePlugin) => {
    if (busy) return;
    setPluginAction({ id: plugin.plugin_id, kind: "install" });
    try {
      const items = await api.installMarketplacePlugin(plugin.marketplaceName, plugin.name);
      setCachedPlugins(items);
      setPlugins(items);
      void refreshCatalog({ id: plugin.plugin_id, installed: true }).catch(() => undefined);
      // ON_INSTALL 插件的 OAuth 弹窗是桌面端 app-server 私有能力，CLI 无法触发；
      // 安装成功后明确引导用户去桌面端完成授权，避免「装了但不可用」的静默缺失。
      if (plugin.auth_policy === "ON_INSTALL") {
        feedback.warning(t("toast.installedNeedsAuth", { name: plugin.name }));
      } else {
        feedback.success(t("toast.installed", { name: plugin.name }));
      }
    } catch (reason) {
      feedback.error(String(reason));
    } finally {
      setPluginAction(null);
    }
  };

  const remove = async (plugin: PluginSummary) => {
    if (busy || !plugin.can_uninstall || !plugin.marketplace) return;
    const confirmed = await feedback.confirm({
      title: t("confirm.uninstallPluginTitle"),
      description: t("list.removeConfirm", {
        name: plugin.display_name ?? plugin.name,
        source: plugin.marketplace ? t("list.sourceKeptMarket", { marketplace: plugin.marketplace }) : t("list.sourceKept"),
      }),
      confirmText: t("action.uninstall"),
      destructive: true,
    });
    if (!confirmed) return;
    setPluginAction({ id: `${plugin.name}@${plugin.marketplace}`, kind: "remove" });
    try {
      const items = await api.uninstallPlugin(plugin.name, plugin.marketplace);
      setCachedPlugins(items);
      setPlugins(items);
      setUpdates((current) => current.filter((update) => update.name !== plugin.name || update.marketplace !== plugin.marketplace));
      if (marketsByName.has(plugin.marketplace)) {
        void refreshCatalog({ id: `${plugin.name}@${plugin.marketplace}`, installed: false }).catch(() => undefined);
      }
      feedback.success(t("toast.uninstalled", { name: plugin.display_name ?? plugin.name }));
    } catch (error) {
      feedback.error(String(error));
      await refresh(true);
    } finally {
      setPluginAction(null);
    }
  };

  const checkUpdates = async () => {
    if (busy) return;
    setChecking(true);
    try {
      const items = await api.checkPluginUpdates();
      setUpdates(items);
      feedback.success(items.length ? t("market.foundUpdates", { client: "Codex", count: items.length }) : t("market.upToDateToast", { client: "Codex" }));
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setChecking(false);
    }
  };

  const upgrade = async (update: PluginUpdate) => {
    if (busy) return;
    setPluginAction({ id: `${update.name}@${update.marketplace}`, kind: "upgrade" });
    try {
      await api.upgradeMarketplacePlugin(update.marketplace, update.name);
      setUpdates((items) => items.filter((item) => item.name !== update.name || item.marketplace !== update.marketplace));
      await refresh(true);
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setPluginAction(null);
    }
  };

  const removeMarketplace = async (marketplace: PluginMarketplace) => {
    if (removingMarket || refreshingMarket) return;
    const confirmed = await feedback.confirm({
      title: t("market.removeConfirmTitle"),
      description: t("market.removeConfirm", { name: marketplace.name }),
      confirmText: t("action.removeMarket"),
      destructive: true,
    });
    if (!confirmed) return;
    setRemovingMarket(marketplace.name);
    try {
      await api.removePluginMarketplace(marketplace.name);
      feedback.success(t("market.removedToast", { name: marketplace.name }));
      await refreshMarketplaces(true);
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setRemovingMarket("");
    }
  };

  const addMarketplace = async (source: string) => {
    const marketplace = await api.addPluginMarketplace(source);
    setMarketplaces(await loadPluginMarketplaces(true));
    setMarketsLoaded(true);
    setMarketsError(null);
    void refreshCatalog().catch(() => undefined);
    return marketplace;
  };

  const toggleEnabled = async (plugin: PluginSummary, enabled: boolean) => {
    if (busy || !plugin.can_toggle || !plugin.marketplace) return;
    const pluginId = `${plugin.name}@${plugin.marketplace}`;
    setPluginAction({ id: pluginId, kind: "toggle" });
    try {
      const items = await api.setPluginEnabled(pluginId, enabled);
      setCachedPlugins(items);
      setPlugins(items);
    } catch (error) {
      feedback.error(String(error));
      await refresh(true);
    } finally {
      setPluginAction(null);
    }
  };

  const updateMarketplace = async (marketplace: PluginMarketplace) => {
    if (refreshingMarket || removingMarket || activePluginId) return;
    setRefreshingMarket(marketplace.name);
    try {
      await api.refreshPluginMarketplace(marketplace.name);
      await refreshCatalog();
      await refresh(true);
      feedback.success(t("claudePlugin.toast.marketsRefreshed", { count: 1 }));
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setRefreshingMarket("");
    }
  };

  useLayoutEffect(() => {
    onHeaderChange({
      editing: Boolean(selectedPlugin),
      title: <ManagementPageTitle
        icon={<span className="settings-icon-tile grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-accent"><Blocks className="h-[18px] w-[18px]" strokeWidth={2} /></span>}
        title={t("title")}
        count={visibleCount}
        countLabel={visibleCount !== null ? t("list.count", { count: visibleCount }) : undefined}
        loading={loading}
        loadingLabel={t("board.loadingPlugins")}
      />,
    });
  }, [onHeaderChange, selectedPlugin, t, visibleCount, loading]);

  if (selectedPlugin) {
    return <PluginDetailView plugin={selectedPlugin} onBack={() => setSelectedPlugin(null)} />;
  }

  const hasResults = Boolean(visibleCount);

  const renderSourceRow = (marketplace: PluginMarketplace) => (
    <PluginMarketplaceRow
      key={marketplace.name}
      name={marketplace.display_name ?? marketplace.name}
      source={marketplace.source_url ?? marketplace.root}
    >
      <button type="button" className="apple-icon-button" title={t("claudePlugin.action.refreshMarkets")} aria-label={t("claudePlugin.refreshMarketAria", { name: marketplace.name })} onClick={() => void updateMarketplace(marketplace)}>
        {refreshingMarket === marketplace.name ? <LoadingSpinner /> : <RefreshCw size={16} strokeWidth={2} />}
      </button>
      <button
        type="button"
        className="apple-icon-button text-[var(--danger)]/70 hover:bg-(--danger)/10 hover:text-[var(--danger)]"
        title={t("action.removeMarket")}
        aria-label={t("market.removeAria", { name: marketplace.display_name ?? marketplace.name })}
        disabled={Boolean(removingMarket)}
        onClick={() => void removeMarketplace(marketplace)}
      >
        {removingMarket === marketplace.name ? <LoadingSpinner /> : <TrashIcon />}
      </button>
    </PluginMarketplaceRow>
  );

  const appsCount = !appsLoaded ? <LoadingSpinner /> : appsError ? "—" : apps.length;

  if (section === "apps") {
    const needle = query.trim().toLowerCase();
    const visible = apps.filter((app) => `${app.name} ${app.description ?? ""}`.toLowerCase().includes(needle));
    return <div className="space-y-4">
      <div className="plugin-toolbar flex flex-wrap items-center justify-between gap-3">
        <h2 className="field-label flex items-center gap-2">{t("inventory.apps")} <span className="apple-chip">{appsCount}</span></h2>
        {search}
        <button type="button" className="apple-action-button apple-action-button--small" onClick={() => setSection("plugins")}>
          {t("nav.backToPlugins")}
        </button>
      </div>
      {appsError ? <p className="muted text-sm">{appsError}</p> : null}
      {!appsLoaded ? (
        <div className="plugin-board" aria-busy="true">
          <span className="sr-only" role="status">{t("inventory.loadingApps")}</span>
          <PluginCardSkeletons />
        </div>
      ) : (
        <div className="plugin-board">
          {visible.map((app) => <PluginCard key={app.id} name={app.name} description={app.description}
            iconPath={resolveAppIcon(app, plugins)}
            action={<div className="flex shrink-0 items-center gap-2">
              <PluginStatusDot enabled={app.enabled} />
              <span className="muted meta-xs">{t("action.managed")}</span>
            </div>}
          />)}
        </div>
      )}
      {appsLoaded && !appsError && !visible.length ? <p className="muted text-sm">{t("inventory.noApps")}</p> : null}
    </div>;
  }

  return (
    <div className="space-y-4">
      <div className="plugin-toolbar flex flex-wrap items-center justify-end gap-2">
        {search}
        <button type="button" className="apple-action-button apple-action-button--small" onClick={() => setSection("apps")}>
          <AppWindow className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          {t("inventory.apps")} <span className="muted meta-xs">{appsCount}</span>
        </button>
        <button type="button" className="apple-action-button apple-action-button--small" onClick={() => setShowSources(true)}>
          <Store className="h-4 w-4" strokeWidth={2} />
          {t("sources.title")}
        </button>
        <button type="button" className="apple-action-button apple-action-button--small" disabled={busy} onClick={() => void checkUpdates()}>
          <RefreshCw className={`h-4 w-4 ${checking ? "animate-spin" : ""}`} strokeWidth={2} />
          {t("action.checkUpdates")}
        </button>
      </div>
      {loadError ? <p className="muted text-sm">{loadError}</p> : null}
      {availableError && availableError !== loadError ? <p className="muted text-sm">{availableError}</p> : null}
      {thirdPartyProfile ? (
        <div className="apple-edit-surface">
          <div className="apple-panel-section">
            <p className="muted text-sm">{t("marketDetail.thirdPartyNotice")}</p>
          </div>
        </div>
      ) : null}
      <div className="plugin-board" aria-busy={loading}>
        {loading && !hasResults ? <PluginCardSkeletons /> : null}
        {visibleInstalled.map((plugin) => {
          const id = `${plugin.name}@${plugin.marketplace}`;
          const marketplace = plugin.marketplace ? marketsByName.get(plugin.marketplace) : undefined;
          const update = updatesById.get(id);
          const action = pluginAction?.id === id ? pluginAction.kind : null;
          return (
            <PluginCard
              key={id}
              name={plugin.display_name ?? plugin.name}
              source={plugin.marketplace ? `@${plugin.marketplace}` : undefined}
              sourceUrl={marketplace ? marketplace.source_url : plugin.source_url}
              description={plugin.description}
              iconPath={plugin.icon_path}
              thirdParty={plugin.origin === "codex"}
              onOpen={() => setSelectedPlugin(plugin)}
              action={plugin.can_toggle ? <AppSwitch
                size="sm"
                checked={plugin.enabled}
                disabled={busy}
                label={t("action.toggleLabel", { name: plugin.display_name ?? plugin.name })}
                title={t("board.codexInstalledHelp")}
                onCheckedChange={(next) => void toggleEnabled(plugin, next)}
              /> : <div className="flex shrink-0 items-center gap-2">
                <PluginStatusDot enabled={plugin.enabled} />
                <span className="muted meta-xs" title={t("action.managedHelp")}>{t("action.managed")}</span>
              </div>}
              meta={plugin.version ? <span className="plan-badge max-w-24 truncate" title={plugin.version}>v{plugin.version}</span> : null}
              foot={update || plugin.can_uninstall ? <>
                {update ? <button
                  type="button"
                  className="apple-icon-button chip-success"
                  disabled={busy}
                  title={t("board.upgradeTo", { version: update.version })}
                  aria-label={t("board.upgradeTo", { version: update.version })}
                  onClick={() => void upgrade(update)}
                >
                  {action === "upgrade" ? <LoadingSpinner /> : <ArrowUp className="h-4 w-4" strokeWidth={2} />}
                </button> : null}
                {plugin.can_uninstall ? <button
                  type="button"
                  className="apple-icon-button text-[var(--danger)]/70 hover:bg-(--danger)/10 hover:text-[var(--danger)]"
                  title={t("action.uninstall")}
                  disabled={busy}
                  aria-label={t("list.uninstallAria", { name: plugin.name })}
                  onClick={() => void remove(plugin)}
                >
                  {action === "remove" ? <LoadingSpinner /> : <TrashIcon />}
                </button> : null}
              </> : null}
            />
          );
        })}
        {loaded && available.map((plugin) => (
          <PluginCard
            key={plugin.plugin_id}
            name={plugin.display_name ?? plugin.name}
            source={`@${plugin.marketplaceName}`}
            sourceUrl={marketsByName.get(plugin.marketplaceName)?.source_url}
            description={plugin.description}
            iconPath={plugin.icon_path}
            thirdParty
            action={<button type="button" className="apple-action-button apple-action-button--small shrink-0" disabled={busy} onClick={() => void install(plugin)}>
              {pluginAction?.kind === "install" && activePluginId === plugin.plugin_id ? <LoadingSpinner /> : null}
              {t("action.install")}
            </button>}
          />
        ))}
      </div>
      {!loading && !hasResults && !loadError && !availableError ? (
        query.trim()
          ? <p className="muted text-sm">{t("list.noMatch")}</p>
          : <EmptyStateCard icon={<Blocks className="h-5 w-5" strokeWidth={1.8} />}>
              <p className="muted">{t("list.empty")}</p>
            </EmptyStateCard>
      ) : null}

      <AppDialog
        open={showSources}
        onOpenChange={setShowSources}
        title={t("sources.title")}
        description={t("sources.description")}
      >
        <PluginMarketplaceSources marketplaces={thirdPartyMarketplaces} loaded={marketsLoaded} busy={Boolean(removingMarket || refreshingMarket || activePluginId)} onAdd={addMarketplace}>
          {thirdPartyMarketplaces.map(renderSourceRow)}
        </PluginMarketplaceSources>
      </AppDialog>
    </div>
  );
}
