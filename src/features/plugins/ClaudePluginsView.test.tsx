import { beforeEach, expect, it, vi } from "vitest";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import ClaudePluginsView from "./ClaudePluginsView";
import { PluginCard } from "./components/PluginCard";
import type { ClaudePluginInventory } from "../../types";

const hooks = vi.hoisted(() => ({
  cells: [] as unknown[], index: 0, inventory: { installed: [], available: [] } as ClaudePluginInventory,
  effects: [] as (() => void)[], cold: false,
  check: vi.fn(), update: vi.fn(), toggle: vi.fn(), load: vi.fn(), error: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: () => void) => { hooks.effects.push(effect); },
  useLayoutEffect: () => undefined,
  useMemo: (compute: () => unknown) => compute(),
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.cells)) hooks.cells[index] = typeof initial === "function" ? initial() : initial;
    return [hooks.cells[index], (value: unknown) => {
      hooks.cells[index] = typeof value === "function" ? value(hooks.cells[index]) : value;
    }];
  },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../app/Feedback", () => ({ useFeedback: () => ({ success: vi.fn(), info: vi.fn(), error: hooks.error }) }));
vi.mock("../../api", () => ({ api: { claudeCheckPluginUpdates: hooks.check, claudeUpdatePlugin: hooks.update, claudeSetPluginEnabled: hooks.toggle } }));
vi.mock("../../app/managementDataCache", () => ({
  getCachedClaudePlugins: () => hooks.cold ? null : hooks.inventory, loadClaudePlugins: hooks.load, setClaudePluginsCache: vi.fn(),
  getCachedClaudePluginMarketplaces: () => [{ name: "fixture", repo: "example/market" }],
}));

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  return Children.toArray(node).flatMap((child) => isValidElement<{ children?: ReactNode }>(child)
    ? [child as ReactElement<Record<string, unknown>>, ...elements(child.props.children)] : []);
}
function render() {
  hooks.index = 0;
  hooks.effects.length = 0;
  const tree = ClaudePluginsView({ activationEpoch: 0, popEpoch: 0, query: "", search: null, onHeaderChange: () => undefined });
  const all = elements(tree);
  const cards = all.filter((element) => element.type === PluginCard);
  return {
    cards,
    check: all.find((element) => element.type === "button" && element.props.children
      && Children.toArray(element.props.children as ReactNode).includes("action.checkUpdates"))!,
    upgrades: cards.flatMap((card) => elements(card.props.foot as ReactNode))
      .filter((element) => element.props["aria-label"] === "claudePlugin.action.upgradeTo"),
  };
}
function click(button: ReactElement<Record<string, unknown>>) {
  (button.props.onClick as () => void)();
}
beforeEach(() => {
  vi.clearAllMocks();
  hooks.cells.length = 0;
  hooks.cold = false;
  hooks.inventory = { installed: [{
    id: "sample@fixture", scope: "user", projectPath: null, enabled: true, version: "1.0.0",
    installPath: null, installedAt: null, lastUpdated: null,
  }], available: [] };
  hooks.check.mockResolvedValue([{ id: "sample@fixture", version: "stale-catalog-version" }]);
  hooks.load.mockImplementation(async () => hooks.inventory);
});

it("首次进入先显示已安装插件，再读取第三方目录", async () => {
  hooks.cold = true;
  let finish!: (value: ClaudePluginInventory) => void;
  const installed = new Promise<ClaudePluginInventory>((resolve) => { finish = resolve; });
  hooks.load.mockReturnValueOnce(installed).mockReturnValueOnce(installed);

  expect(render().cards).toHaveLength(0);
  hooks.effects.slice(0, 2).forEach((effect) => effect());
  expect(hooks.load.mock.calls).toEqual([[false, false], [true, false]]);

  finish(hooks.inventory);
  await installed;
  expect(render().cards.map((card) => card.props.name)).toEqual(["sample"]);
  hooks.effects[1]();
  expect(hooks.load).toHaveBeenLastCalledWith(true, true);
});

it("开关写入期间保留检查更新和卸载按钮，更新检查等待写入完成", async () => {
  let finish!: () => void;
  hooks.toggle.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  const action = render().cards[0].props.action as ReactElement<{ onCheckedChange: (next: boolean) => Promise<void> }>;
  const pending = action.props.onCheckedChange(false);
  const { check, cards } = render();
  expect(check.props.disabled).toBe(true);
  expect(elements(cards[0].props.foot as ReactNode).some((node) => node.props["aria-label"] === "claudePlugin.action.uninstallAria")).toBe(true);
  click(check);
  expect(hooks.check).not.toHaveBeenCalled();
  finish();
  await pending;
  expect(render().check.props.disabled).toBe(false);
});

it.each(["updated", "up_to_date"])("CLI 返回 %s 后清除该行升级图标，其他 scope 仍可升级", async (updateOutcome) => {
  hooks.inventory.installed.push({ ...hooks.inventory.installed[0], scope: "project", projectPath: "/fixture" });
  hooks.update.mockImplementation(async () => {
    hooks.inventory = { ...hooks.inventory, installed: hooks.inventory.installed.map((entry) => entry.scope === "user" ? { ...entry, version: "2.0.0" } : entry) };
    return { updateOutcome, oldVersion: "1.0.0", newVersion: "2.0.0" };
  });
  click(render().check);
  await vi.waitFor(() => expect(render().upgrades).toHaveLength(2));
  click(render().upgrades[0]);
  expect(render().check.props.disabled).toBe(true);
  await vi.waitFor(() => expect(render().check.props.disabled).toBe(false));
  expect(hooks.update).toHaveBeenCalledExactlyOnceWith("sample@fixture", "user", null);
  expect(hooks.load).toHaveBeenCalled();
  expect(render().upgrades).toHaveLength(1);
  expect(hooks.error).not.toHaveBeenCalled();
});

it("升级失败保留更新入口供重试", async () => {
  hooks.update.mockRejectedValue(new Error("fixture failure"));
  click(render().check);
  await vi.waitFor(() => expect(render().upgrades).toHaveLength(1));
  click(render().upgrades[0]);
  await vi.waitFor(() => expect(hooks.error).toHaveBeenCalledWith("Error: fixture failure"));
  expect(render().upgrades).toHaveLength(1);
  expect(hooks.load).not.toHaveBeenCalled();
});

it("同页显示已安装插件和待安装的第三方插件，隐藏 CLI 内置项", () => {
  hooks.inventory.installed.push({
    ...hooks.inventory.installed[0], id: "cc-plugin-agents-md@builtin", enabled: false, version: "unknown",
  });
  const plugin = (name: string, marketplaceName: string) => ({
    name, marketplaceName, pluginId: `${name}@${marketplaceName}`, description: null,
  });
  const official = [plugin("official", "claude-plugins-official"), plugin("directory", "anthropic-plugin-directory")];
  hooks.inventory.available = [...official, plugin("ponytail", "ponytail"), plugin("custom", "another-market")];
  const { cards } = render();
  expect(cards.map((card) => card.props.name)).toEqual(["sample", "ponytail", "custom"]);
  expect(cards[0].props.sourceUrl).toBe("example/market");
  expect(hooks.inventory.available.slice(0, official.length)).toEqual(official);
});
