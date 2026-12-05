import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api";
import { webInvoke } from "../../api/web-mock";
import { getCachedPluginCatalog, getCachedPlugins, loadPluginCatalog, loadPlugins, setCachedPluginCatalog, setCachedPlugins } from "../../app/managementDataCache";
import { setupI18n } from "../../i18n";
import { AppSwitch } from "../../components/AppSwitch";
import { PluginCard } from "./components/PluginCard";
import type { AppState, MarketplacePlugin, PluginSummary, PluginUpdate } from "../../types";
import CodexPluginsView from "./CodexPluginsView";

const ui = vi.hoisted(() => ({ errors: [] as string[], updates: [] as PluginUpdate[] }));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return { ...actual, useState: (initial: unknown) => actual.useState(
    Array.isArray(initial) ? ui.updates : initial === "" && ui.errors.length ? ui.errors.shift() : initial,
  ) };
});
beforeEach(() => { ui.errors = []; ui.updates = []; });

const feedback = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), confirm: vi.fn() }));
vi.mock("../../app/Feedback", () => ({ useFeedback: () => feedback }));

vi.mock("../../app/managementDataCache", async (original) => ({
  ...await original<typeof import("../../app/managementDataCache")>(),
  getCachedPluginMarketplaces: () => [
    { name: "fixture", root: "/fixture", kind: "third-party", source_url: "https://github.com/example/market.git" },
    { name: "openai-curated-remote", root: "/official", kind: "official" },
  ],
  getCachedPluginCatalog: vi.fn().mockReturnValue([]),
  loadPluginCatalog: vi.fn().mockResolvedValue([]),
  setCachedPluginCatalog: vi.fn(),
  getCachedCodexApps: () => [{ id: "app-one", name: "App one", enabled: false, description: null, icon_path: null }],
  loadPlugins: vi.fn().mockResolvedValue([]),
}));

it("插件清单和目录的相同错误只显示一次，不同错误仍保留", async () => {
  setupI18n("zh-CN");
  const state = await webInvoke<AppState>("get_state");
  for (const catalogError of ["runtime missing", "catalog unavailable"]) {
    ui.errors = ["runtime missing", "", catalogError];
    const html = renderToStaticMarkup(<CodexPluginsView state={state} activationEpoch={0} popEpoch={0} query="" search={null} onHeaderChange={() => undefined} />);
    expect(html.match(/runtime missing/g)).toHaveLength(1);
    if (catalogError !== "runtime missing") expect(html).toContain(catalogError);
  }
});

it("Codex 首次读取插件时显示加载反馈", async () => {
  setupI18n("zh-CN");
  const state = await webInvoke<AppState>("get_state");
  setCachedPlugins(await webInvoke<PluginSummary[]>("list_plugins"));
  vi.mocked(getCachedPluginCatalog).mockReturnValue(null);
  try {
    const html = renderToStaticMarkup(<CodexPluginsView state={state} activationEpoch={0} popEpoch={0} query="" search={null} onHeaderChange={() => undefined} />);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("没有匹配的插件");
  } finally { vi.mocked(getCachedPluginCatalog).mockReturnValue([]); }
});

it("已安装的禁用插件仍显示，运行时条目隐藏，应用入口保留", async () => {
  setupI18n("zh-CN");
  const state = await webInvoke<AppState>("get_state");
  const installed = await webInvoke<PluginSummary[]>("list_plugins");
  const plugin = { ...installed[0], name: "sample", display_name: "Sample", version: "1.2.3", enabled: false };
  const runtime = { ...installed[0], name: "runtime", display_name: "Runtime", desktop_visible: false };
  setCachedPlugins([plugin, runtime]);
  vi.mocked(getCachedPluginCatalog).mockReturnValueOnce([{
    plugin_id: `${runtime.name}@${runtime.marketplace}`, name: runtime.name, installed: true,
    version: null, auth_policy: "ON_USE", source: null, display_name: null, description: null,
  }]);
  function Capture() {
    const tree = CodexPluginsView({ state, activationEpoch: 0, popEpoch: 0, query: "", search: null, onHeaderChange: () => undefined });
    expect(pluginCards(tree).map((card) => card.props.name)).toEqual(["Sample"]);
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('aria-checked="false"');
    const text = html.replace(/<[^>]*>/g, "");
    expect(text).toMatch(/应用\s*1/);
    expect(text).toContain("v1.2.3");
    expect(html).not.toContain("Runtime");
    return null;
  }
  try { renderToStaticMarkup(<Capture />); }
  finally { setCachedPlugins(installed); }
});

it("刷新市场成功后重新读取已安装插件，失败时不报告成功", async () => {
  setupI18n("zh-CN");
  const state = await webInvoke<AppState>("get_state");
  const refresh = vi.spyOn(api, "refreshPluginMarketplace").mockResolvedValue(undefined);
  let click!: () => void;
  function Capture() {
    const tree = CodexPluginsView({ state, activationEpoch: 0, popEpoch: 0, query: "", search: null, onHeaderChange: () => undefined });
    function visit(node: ReactNode) {
      Children.forEach(node, (child) => {
        if (!isValidElement(child)) return;
        const element = child as ReactElement<{ children?: ReactNode; "aria-label"?: string; onClick?: () => void }>;
        if (element.props["aria-label"] === "刷新插件市场 fixture") click = element.props.onClick!;
        visit(element.props.children);
      });
    }
    visit(tree);
    return null;
  }
  try {
    renderToStaticMarkup(<Capture />);
    click();
    await vi.waitFor(() => expect(loadPlugins).toHaveBeenCalledExactlyOnceWith(true));
    expect(feedback.success).toHaveBeenCalledOnce();
    feedback.success.mockClear();
    vi.mocked(loadPlugins).mockClear();
    refresh.mockRejectedValueOnce(new Error("refresh failed"));
    click();
    await vi.waitFor(() => expect(feedback.error).toHaveBeenCalledWith("Error: refresh failed"));
    expect(loadPlugins).not.toHaveBeenCalled();
    expect(feedback.success).not.toHaveBeenCalled();
  } finally {
    refresh.mockRestore();
  }
});

function pluginCards(node: ReactNode): ReactElement<Parameters<typeof PluginCard>[0]>[] {
  const cards: ReactElement<Parameters<typeof PluginCard>[0]>[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === PluginCard) cards.push(child as ReactElement<Parameters<typeof PluginCard>[0]>);
    else cards.push(...pluginCards((child.props as { children?: ReactNode }).children));
  });
  return cards;
}

it("插件同页展示，搜索和安装使用第三方市场身份", async () => {
  setupI18n("zh-CN");
  const state = await webInvoke<AppState>("get_state");
  const installed = await webInvoke<PluginSummary[]>("list_plugins");
  const installedFixture = { ...installed[0], marketplace: "fixture" };
  const catalog: MarketplacePlugin[] = Array.from({ length: 3 }, (_, index) => ({
    plugin_id: `sample-${index}@fixture`, name: `sample-${index}`,
    display_name: `Library ${index}`, description: "Fixture", version: null,
    installed: false, auth_policy: "ON_USE", source: null,
  }));
  catalog.push({ ...catalog[0], plugin_id: `${installedFixture.name}@fixture`, name: installedFixture.name, display_name: "Already installed" });
  catalog.push({ ...catalog[0], plugin_id: "installed@fixture", name: "installed", installed: true });
  catalog.push({ ...catalog[0], plugin_id: "official@openai-curated-remote", name: "official", display_name: "Library 2" });
  vi.mocked(getCachedPluginCatalog).mockReturnValue(catalog);
  setCachedPlugins([installedFixture]);
  const install = vi.spyOn(api, "installMarketplacePlugin").mockResolvedValue(installed);
  vi.mocked(loadPluginCatalog).mockResolvedValueOnce(catalog);
  let query = "";
  let cards: ReturnType<typeof pluginCards> = [];
  function Capture() {
    cards = pluginCards(CodexPluginsView({ state, activationEpoch: 0, popEpoch: 0, query, search: null, onHeaderChange: () => undefined }));
    return null;
  }
  try {
    renderToStaticMarkup(<Capture />);
    expect(cards.map((card) => card.props.name)).toEqual([installedFixture.display_name, "Library 0", "Library 1", "Library 2"]);
    expect(cards[3].props.thirdParty).toBe(true);
    for (const card of [cards[0], cards[3]]) {
      const html = renderToStaticMarkup(card);
      expect(html).toContain('href="https://github.com/example/market"');
      expect(html).toContain(">@fixture</span>");
    }
    expect(cards.some((card) => card.props.name === "Already installed")).toBe(false);
    query = "Library 2";
    renderToStaticMarkup(<Capture />);
    expect(cards.map((card) => card.props.name)).toEqual(["Library 2"]);
    const action = cards[0].props.action as ReactElement<{ onClick: () => void }>;
    action.props.onClick();
    await vi.waitFor(() => expect(install).toHaveBeenCalledExactlyOnceWith("fixture", "sample-2"));
    await vi.waitFor(() => expect(setCachedPluginCatalog).toHaveBeenLastCalledWith(expect.arrayContaining([
      expect.objectContaining({ plugin_id: "sample-2@fixture", installed: true }),
    ])));
  } finally {
    vi.mocked(getCachedPluginCatalog).mockReturnValue([]);
    setCachedPlugins(installed);
    install.mockRestore();
  }
});

it("Codex 开关等待真实结果后更新卡片和缓存，失败时保留原状态", async () => {
  setupI18n("zh-CN");
  const state = await webInvoke<AppState>("get_state");
  const installed = await webInvoke<PluginSummary[]>("list_plugins");
  const plugin = installed.find((item) => item.name === "memory-bank")!;
  const disabled = { ...plugin, enabled: false };
  setCachedPlugins([plugin]);
  let complete!: (items: PluginSummary[]) => void;
  const toggle = vi.spyOn(api, "setPluginEnabled").mockImplementationOnce(() =>
    new Promise((resolve) => { complete = resolve; }));
  let control!: ReactElement<Parameters<typeof AppSwitch>[0]>;
  function Capture() {
    const tree = CodexPluginsView({ state, activationEpoch: 0, popEpoch: 0, query: "", search: null, onHeaderChange: () => undefined });
    control = pluginCards(tree).find((card) => card.props.name === "Memory Bank")!.props.action as typeof control;
    expect(control.type).toBe(AppSwitch);
    return null;
  }
  try {
    renderToStaticMarkup(<Capture />);
    expect(control.props.checked).toBe(true);
    control.props.onCheckedChange(false);
    expect(toggle).toHaveBeenCalledExactlyOnceWith("memory-bank@example-plugins", false);
    expect(getCachedPlugins()![0].enabled).toBe(true);
    complete([disabled]);
    await vi.waitFor(() => expect(getCachedPlugins()![0].enabled).toBe(false));
    renderToStaticMarkup(<Capture />);
    expect(control.props.checked).toBe(false);
    toggle.mockRejectedValueOnce(new Error("write failed"));
    vi.mocked(loadPlugins).mockResolvedValueOnce([disabled]);
    control.props.onCheckedChange(true);
    await vi.waitFor(() => expect(feedback.error).toHaveBeenCalledWith("Error: write failed"));
    expect(getCachedPlugins()![0].enabled).toBe(false);
  } finally {
    toggle.mockRestore();
    setCachedPlugins(installed);
  }
});

it("同名插件的更新按钮只出现在有更新的市场卡片上", async () => {
  setupI18n("zh-CN");
  const state = await webInvoke<AppState>("get_state");
  const installed = await webInvoke<PluginSummary[]>("list_plugins");
  const plugin = installed[0];
  setCachedPlugins([plugin, { ...plugin, marketplace: "fixture" }]);
  ui.updates = [{ name: plugin.name, marketplace: "fixture", version: "2.0.0" }];
  const upgrade = vi.spyOn(api, "upgradeMarketplacePlugin").mockResolvedValue(undefined);
  let click!: () => void;
  function Capture() {
    const cards = pluginCards(CodexPluginsView({ state, activationEpoch: 0, popEpoch: 0, query: "", search: null, onHeaderChange: () => undefined }));
    const updated = cards.find((card) => card.props.source === "@fixture")!;
    expect(renderToStaticMarkup(cards.find((card) => card !== updated)!.props.foot)).not.toContain("升级到 v2.0.0");
    const foot = updated.props.foot as ReactElement<{ children: ReactNode }>;
    const button = Children.toArray(foot.props.children).find((child) => isValidElement<{ "aria-label": string }>(child)
      && child.props["aria-label"] === "升级到 v2.0.0") as ReactElement<{ onClick: () => void }>;
    click = button.props.onClick;
    return null;
  }
  try {
    renderToStaticMarkup(<Capture />);
    click();
    await vi.waitFor(() => expect(upgrade).toHaveBeenCalledExactlyOnceWith("fixture", plugin.name));
  } finally {
    upgrade.mockRestore();
    setCachedPlugins(installed);
  }
});

it("远程插件只显示真实启停状态，可卸载性由能力决定", async () => {
  setupI18n("zh-CN");
  const state = await webInvoke<AppState>("get_state");
  const installed = await webInvoke<PluginSummary[]>("list_plugins");
  const remote: PluginSummary = { ...installed[0], name: "remote", display_name: "Remote", origin: "official",
    marketplace: "openai-curated-remote", can_toggle: false, can_uninstall: true, enabled: false };
  const managed = { ...remote, name: "managed", display_name: "Managed", can_uninstall: false };
  setCachedPlugins([remote, managed]);
  const uninstall = vi.spyOn(api, "uninstallPlugin").mockResolvedValue([managed]);
  feedback.confirm.mockResolvedValue(true);
  let remove!: () => void;
  function Capture() {
    const tree = CodexPluginsView({ state, activationEpoch: 0, popEpoch: 0, query: "", search: null, onHeaderChange: () => undefined });
    const cards = pluginCards(tree);
    const card = cards.find((item) => item.props.name === "Remote")!;
    expect((card.props.action as ReactElement).type).not.toBe(AppSwitch);
    expect(renderToStaticMarkup(card)).toContain("已禁用");
    expect(renderToStaticMarkup(card)).not.toContain(">已禁用<");
    const actionHtml = renderToStaticMarkup(card.props.action);
    expect(actionHtml.indexOf('role="img"')).toBeLessThan(actionHtml.indexOf("由 Codex 管理"));
    expect(renderToStaticMarkup(card)).toContain("由 Codex 管理");
    const foot = card.props.foot as ReactElement<{ children: ReactNode }>;
    const button = Children.toArray(foot.props.children).find((child) => isValidElement(child) && child.type === "button") as ReactElement<{ onClick: () => void }>;
    remove = button.props.onClick;
    expect(card.props.thirdParty).toBe(false);
    expect(cards.find((item) => item.props.name === "Managed")!.props.foot).toBeNull();
    return null;
  }
  try {
    renderToStaticMarkup(<Capture />);
    remove();
    await vi.waitFor(() => expect(uninstall).toHaveBeenCalledExactlyOnceWith("remote", "openai-curated-remote"));
    await vi.waitFor(() => expect(getCachedPlugins()).toEqual([managed]));
  } finally {
    uninstall.mockRestore();
    setCachedPlugins(installed);
  }
});
