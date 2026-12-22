import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18next from "i18next";
import { Save } from "lucide-react";
import { setupI18n } from "../i18n";
import { claudePresets, codexPresets, presetConnections, presetConnectionName, presetEntries, type ClientPreset, type PresetConnection } from "../presets";
import { AppSegmentedControl } from "./AppSegmentedControl";
import PresetGrid from "./PresetGrid";
import { AppTabBar } from "./AppTabBar";
import { AppSearchInput } from "./AppSearchInput";
import { PageBackHeader } from "./PageBackHeader";
import { ProviderCreate, ProviderEditorViewSwitch, ProviderPresetControls } from "./ProviderSetup";
import { api } from "../api";
import { webInvoke } from "../api/web-mock";
import type { AppState, CodexProfileDetail, ClaudeDesktopProfileDetail, ClaudeProfileDetail, ClaudeProfileSummary } from "../types";
import ClaudeProfileEdit from "../features/claude/ClaudeProfileEdit";
import ClaudeDesktopProfileEdit from "../features/claudeDesktop/ClaudeDesktopProfileEdit";
import ClaudeCommonTemplateEdit from "../features/claude/ClaudeCommonTemplateEdit";
import CodexProfileEdit from "../features/codex/CodexProfileEdit";
import ConfigTextEditor from "./ConfigTextEditor";
import { ProviderIdentityFields, ProviderModelFields, ProviderSecretField } from "./ProviderFields";
import EndpointField from "./EndpointField";

// 不启动浏览器：只替换 React 状态存储，调用真实的选择回调并检查两步流程的元素树。
const hooks = vi.hoisted(() => ({
  values: [] as unknown[], cursor: 0, effects: [] as Array<() => void | (() => void)>,
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useState = (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = typeof initial === "function" ? initial() : initial;
    return [hooks.values[index], (next: unknown) => {
      hooks.values[index] = typeof next === "function" ? next(hooks.values[index]) : next;
    }];
  };
  return { ...actual, useState, useRef: (initial: unknown) => useState({ current: initial })[0],
    useMemo: (factory: () => unknown) => factory(),
    useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
    useLayoutEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); } };
});
vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: (namespace: "profiles" | "claude") => ({ t: i18next.getFixedT(null, namespace) }),
}));
vi.mock("../app/Feedback", () => ({ useFeedback: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("./ConfigTextEditor", () => ({ default: () => null }));

type Props = { children?: ReactNode; [key: string]: unknown };
function elements(node: ReactNode): ReactElement<Props>[] {
  return Children.toArray(node).flatMap((child) => isValidElement<Props>(child) ? [child, ...elements(child.props.children)] : []);
}
function click(node: ReactElement<Props>) { (node.props.onClick as () => void)(); }
function clickBack(tree: ReactNode) {
  const header = elements(tree).find((node) => node.type === PageBackHeader)!;
  const back = elements(PageBackHeader(header.props as Parameters<typeof PageBackHeader>[0])).find((node) => node.type === "button")!;
  expect(back.props["aria-label"]).toBe("返回");
  click(back);
}


beforeEach(() => {
  setupI18n("zh-CN");
  hooks.values = [];
  hooks.cursor = 0;
  hooks.effects = [];
});

describe("供应商创建的两步流程", () => {
  it("Claude Desktop 编辑已有供应商时切换预设端点只更新草稿", () => {
    const preset = claudePresets.find(({ kind }) => kind === "minimax")!;
    const [domestic, global] = preset.endpoints!;
    const detail: ClaudeDesktopProfileDetail = {
      id: "desktop-minimax", name: "MiniMax", kind: preset.kind, base_url: domestic.base_url,
      admin_url: domestic.admin_url ?? null, api_key: "fixture-key", auth_scheme: "bearer", models: [], icon: null,
      show_balance: false, description: null, fetched_models: [], updated_at: "",
    };
    const save = vi.spyOn(api, "claudeDesktopSaveProfile").mockResolvedValue(detail);
    try {
      const profile = { ...detail, has_key: true, model: null, requires_routing: false, has_unapplied_changes: false };
      const editor = ClaudeDesktopProfileEdit({ profile, initialDetail: detail, onBack: vi.fn() });
      const render = () => {
        hooks.cursor = 0;
        return (editor.type as (props: Props) => ReactNode)(editor.props);
      };
      const tree = render();
      const field = elements(tree).find((node) => node.type === EndpointField)!;
      (field.props.onChange as (value: string) => void)(global.base_url);
      (field.props.onPick as (endpoint: typeof global) => void)(global);
      const updated = elements(render());
      expect(updated.find((node) => node.type === EndpointField)?.props.value).toBe(global.base_url);
      expect(save).not.toHaveBeenCalled();
      click(updated.find((node) => node.type === "button" && elements(node.props.children).some((child) => child.type === Save))!);
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: detail.id, baseUrl: global.base_url, adminUrl: global.admin_url }));
    } finally {
      save.mockRestore();
    }
  });

  it("Claude Desktop 自定义供应商在名称为空时就显示模板图标", () => {
    const preset = claudePresets.find(({ kind }) => kind === "custom")!;
    const flow = ClaudeDesktopProfileEdit({ profile: null, create: true, onBack: vi.fn() });
    const editor = (flow.props.children as (preset: ClientPreset, onChange: () => void) => ReactElement<Props>)(preset, vi.fn());
    const tree = (editor.type as (props: Props) => ReactNode)(editor.props);
    expect(elements(tree).find((node) => node.type === ProviderIdentityFields)?.props).toMatchObject({
      name: "",
      icon: "custom",
    });
  });

  it("返回按钮包含标题，并保留禁用和无障碍标签", () => {
    const onBack = vi.fn();
    const props = { label: "返回", onBack, children: <span>编辑供应商</span> };
    const button = PageBackHeader({ ...props, disabled: true });
    expect(button.type).toBe("button");
    expect(button.props).toMatchObject({ type: "button", "aria-label": "返回", disabled: true, onClick: onBack });
    expect(elements(button.props.children).some((node) => node.type === "button")).toBe(false);
    expect(elements(button).some((node) => node.props.children === "编辑供应商")).toBe(true);
    click(PageBackHeader(props));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("编辑视图沿用一级导航，并保留选中与禁用状态", () => {
    const onChange = vi.fn();
    const switchProps = { config: false, disabled: false, onChange };
    const control = ProviderEditorViewSwitch(switchProps);
    expect(control.type).toBe(AppTabBar);
    const renderTabs = (config: boolean, disabled: boolean) => {
      hooks.cursor = 0;
      const view = ProviderEditorViewSwitch({ ...switchProps, config, disabled });
      return elements(AppTabBar(view.props)).filter((node) => node.type === "button");
    };
    const buttons = renderTabs(false, false);
    expect(buttons.map((button) => button.props["aria-current"])).toEqual(["page", undefined]);
    expect(buttons.map((button) => elements(button).find((item) => item.type === "span" && typeof item.props.children === "string")?.props.children)).toEqual(["常规设置", "配置文件"]);
    click(buttons[1]);
    expect(onChange).toHaveBeenCalledWith(true);
    const configButtons = renderTabs(true, true);
    expect(configButtons.map((button) => button.props["aria-current"])).toEqual([undefined, "page"]);
    expect(configButtons.every((button) => button.props.disabled)).toBe(true);
  });

  it.each([true, false])("Claude 供应商 create=%s：七个映射始终同行显示，批量设置只更新前五个角色", async (create) => {
    const profile = (await webInvoke<ClaudeProfileSummary[]>("claude_list_profiles")).find((item) => item.kind === "deepseek")!;
    const detail = await webInvoke<ClaudeProfileDetail>("claude_get_profile", { id: profile.id });
    const flow = ClaudeProfileEdit({ profile: create ? null : profile, initialDetail: create ? null : detail, create, onBack: vi.fn(), onChanged: vi.fn() });
    const editor = create ? flow.props.children(claudePresets.find((preset) => preset.kind === "deepseek")!, vi.fn()) : flow;
    const render = () => {
      hooks.cursor = 0;
      return (editor.type as (props: Props) => ReactNode)(editor.props);
    };
    const mappings = (tree: ReactNode) => elements(tree).find((node) => node.type === ProviderModelFields)!.props as Parameters<typeof ProviderModelFields>[0];
    const source = elements(render()).find((node) => node.type === ConfigTextEditor)!;
    (source.props.onChange as (value: string) => void)(JSON.stringify({ env: {
      ANTHROPIC_DEFAULT_FABLE_MODEL: "fable-model",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "opus-model[1M]",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "sonnet-model",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "haiku-model",
      CLAUDE_CODE_SUBAGENT_MODEL: "agent-model[1M]",
      ANTHROPIC_MODEL: "main-model[1M]",
      ANTHROPIC_CUSTOM_MODEL_OPTION: "custom-model",
      ANTHROPIC_CUSTOM_MODEL_OPTION_NAME: "Custom label",
    } }));
    const before = mappings(render());
    const [header, table] = Children.toArray(ProviderModelFields(before).props.children) as ReactElement<Props>[];
    const rows = Children.toArray(table.props.children).slice(1);
    expect(rows.map((row) => elements(row).find((node) => node.type === "input" && String(node.props["aria-label"]).endsWith(" 请求模型"))?.props["aria-label"])).toEqual([
      "Fable 请求模型", "Opus 请求模型", "Sonnet 请求模型", "Haiku 请求模型", "子代理 请求模型", "主会话 请求模型", "自定义模型 请求模型",
    ]);
    expect(elements(header).some((node) => node.props.title === before.labels.quickSetHint)).toBe(true);
    before.onApplyModel!("selected-model");
    const after = mappings(render()).mappingFields;
    expect(after.map((row) => row.value)).toEqual([
      "selected-model", "selected-model[1M]", "selected-model", "selected-model", "selected-model[1M]", "main-model[1M]", "custom-model",
    ]);
    expect(after[6].displayValue).toBe("Custom label");
  });

  it.each([
    { client: "codex", create: true }, { client: "codex", create: false },
    { client: "claude", create: true }, { client: "claude", create: false },
  ])("$client 供应商 create=$create：切换视图保留表单和源码草稿", async ({ client, create }) => {
    const builtin = vi.spyOn(api, "codexGetBuiltinConfig").mockResolvedValue('model = "fixture-model"\nmodel_provider = "fixture"\n[model_providers.fixture]\nname = "Fixture"\nbase_url = "https://example.test/v1"\n');
    const mcp = vi.spyOn(api, "codexGetMcpSectionToml").mockResolvedValue("");
    try {
      let editor: ReactElement<Props>;
      if (client === "codex") {
        const profile = (await webInvoke<AppState>("get_state")).codex_profiles.find((item) => item.provider === "deepseek")!;
        const detail = await webInvoke<CodexProfileDetail>("codex_get_profile", { id: profile.id });
        const flow = CodexProfileEdit({ profile: create ? null : profile, initialDetail: create ? null : detail, create,
          authStatus: { authenticated: false, default_account_id: null, accounts: [], external: [] }, authStatusReady: true,
          onBack: vi.fn(), onChanged: vi.fn(), onManageChatgptAccounts: vi.fn() });
        editor = create ? flow.props.children(codexPresets.find((preset) => preset.kind === "deepseek")!, vi.fn()) : flow;
      } else {
        const profile = (await webInvoke<ClaudeProfileSummary[]>("claude_list_profiles")).find((item) => item.kind === "deepseek")!;
        const detail = await webInvoke<ClaudeProfileDetail>("claude_get_profile", { id: profile.id });
        const flow = ClaudeProfileEdit({ profile: create ? null : profile, initialDetail: create ? null : detail, create, onBack: vi.fn(), onChanged: vi.fn() });
        editor = create ? flow.props.children(claudePresets.find((preset) => preset.kind === "deepseek")!, vi.fn()) : flow;
      }
      const render = () => { hooks.cursor = 0; return (editor.type as (props: Props) => ReactNode)(editor.props); };
      const field = (tree: ReactNode, type: unknown) => elements(tree).find((node) => node.type === type)!.props;
      const configPanel = (tree: ReactNode) => elements(tree).find((node) => String(node.props.className).includes("provider-config-view"))!;
      let tree = render();
      if (client === "codex" && create) {
        for (const effect of hooks.effects.splice(0)) effect();
        await vi.waitFor(() => { tree = render(); expect(elements(tree).some((node) => node.type === ConfigTextEditor)).toBe(true); });
      }
      expect(configPanel(tree).props.inert).toBe(true);
      expect(field(tree, ProviderEditorViewSwitch).config).toBe(false);
      (field(tree, ProviderIdentityFields).onName as (name: string) => void)("Keep my draft");
      (field(tree, ProviderSecretField).onChange as (key: string) => void)("draft-key-fixture");
      (field(tree, ProviderEditorViewSwitch).onChange as (config: boolean) => void)(true);
      tree = render();
      expect(configPanel(tree).props.inert).toBe(false);
      const source = client === "codex" ? 'model = "edited-model"\n' : '{"env":{"EXTRA":"edited","ANTHROPIC_AUTH_TOKEN":"draft-key-fixture"}}';
      (field(tree, ConfigTextEditor).onChange as (value: string) => void)(source);
      (field(tree, ProviderEditorViewSwitch).onChange as (config: boolean) => void)(false);
      tree = render();
      expect(field(tree, ProviderIdentityFields).name).toBe("Keep my draft");
      expect(field(tree, ProviderSecretField).value).toBe("draft-key-fixture");
      expect(field(tree, ConfigTextEditor).value).toBe(source);
      expect(configPanel(tree).props.inert).toBe(true);
      (field(tree, ProviderEditorViewSwitch).onChange as (config: boolean) => void)(true);
      tree = render();
      expect(field(tree, ConfigTextEditor).value).toBe(source);
      expect(elements(configPanel(tree)).some((node) => String(node.props.className).includes("apple-editor-toolbar"))).toBe(true);
      expect(elements(configPanel(tree)).some((node) => node.type === ProviderIdentityFields)).toBe(false);
      if (client === "claude") {
        click(elements(configPanel(tree)).find((node) => node.type === "button" && node.props.children === "编辑")!);
        tree = render();
        expect(elements(tree).find((node) => node.type === "section")?.props.inert).toBe(true);
        const template = field(tree, ClaudeCommonTemplateEdit);
        expect(template.sourceText).toBe(source);
        (template.onBack as () => void)();
        tree = render();
        expect(configPanel(tree).props.inert).toBe(false);
        expect(field(tree, ConfigTextEditor).value).toBe(source);
      }
    } finally {
      builtin.mockRestore();
      mcp.mockRestore();
    }
  });

  it("顶部导航保留图标、标签、计数与选中状态", () => {
    const props = { items: [{ id: "general", icon: <svg />, label: "常规", count: "（20）" }, { id: "advanced", label: "高级" }], selected: "general", onSelect: vi.fn(), label: "设置分区" };
    const page = AppTabBar(props);
    const buttons = elements(page).filter((node) => node.type === "button");
    expect(buttons.map((button) => button.props["aria-current"])).toEqual(["page", undefined]);
    expect(elements(buttons[0]!).some((node) => node.type === "svg")).toBe(true);
    expect(elements(buttons[0]!).find((node) => node.type === "span" && typeof node.props.children === "string")!.props.children).toBe("常规");
    expect(elements(buttons[0]!).some((node) => node.props.children === "（20）")).toBe(true);
    click(buttons[1]!);
    expect(props.onSelect).toHaveBeenCalledWith("advanced");
  });

  it.each([{ presets: codexPresets }, { presets: claudePresets }])("页头搜索按名称、套餐与官网筛选，叠加分类且支持清空", ({ presets }) => {
    const render = () => {
      hooks.cursor = 0;
      return ProviderCreate({ presets, onBack: vi.fn(), children: () => null });
    };
    let page = render();
    const search = (value: string) => {
      const input = elements(page).find((node) => node.type === AppSearchInput)!;
      (input.props.onChange as (value: string) => void)(value);
      page = render();
    };
    const grid = () => {
      const node = elements(page).find((item) => item.type === PresetGrid)!;
      return PresetGrid({ presets, selectedKind: "", onSelect: vi.fn(),
        category: node.props.category as "all" | "api" | "plans" | "accounts", query: node.props.query as string });
    };
    const names = () => elements(grid()).filter((node) => node.type === "button").map((node) =>
      elements(node).find((child) => child.props.className === "setting-title block truncate font-medium!")!.props.children);
    const header = elements(page).find((node) => node.type === "header")!;
    expect(elements(header).some((node) => node.type === AppSearchInput && node.props.placeholder === "搜索供应商、套餐或官网地址")).toBe(true);
    search("  mINimAx  ");
    expect(names()).toEqual(["MiniMax · M Plan"]);
    search("platform.minimax.cn");
    expect(names()).toEqual(["MiniMax · M Plan"]);
    search("Token Plan");
    expect(names().length).toBeGreaterThan(0);
    expect(names()).toContain("小米 MiMo");
    expect(names().every((name) => String(name).includes("Token Plan") || name === "小米 MiMo")).toBe(true);
    const bar = elements(page).find((node) => node.type === AppTabBar)!;
    (bar.props.onSelect as (id: string) => void)("api");
    page = render();
    expect(names()).toEqual([]);
    search("不存在的供应商");
    expect(names()).toEqual([]);
    expect(elements(grid()).find((node) => node.props.role === "status")!.props.children).toBe("没有匹配项");
    search("");
    expect(elements(page).find((node) => node.type === AppSearchInput)!.props.value).toBe("");
    expect(names()).toContain("DeepSeek");
    expect(names().some((name) => String(name).includes("Token Plan"))).toBe(false);
  }, 15_000); // Windows CI 首次渲染与中文排序冷启动可能超过默认 5 秒。

  it.each([{ presets: codexPresets }, { presets: claudePresets }])("复用设置页层级：页头、固定分类栏、独立滚动列表", ({ presets }) => {
    const page = ProviderCreate({ presets, onBack: vi.fn(), children: () => null });
    const section = elements(page).find((node) => node.type === "section")!;
    expect(String(section.props.className)).toContain("apple-scroll-page");
    const header = elements(section).find((node) => node.type === "header")!;
    expect(header.props.className).toBe("apple-page-bar apple-page-bar--roomy apple-edit-toolbar apple-edit-toolbar--header");
    const siblings = Children.toArray(section.props.children) as ReactElement<Props>[];
    expect(siblings[1].type).toBe(AppTabBar);
    expect(siblings[2].props.className).toBe("apple-edit-content");
    expect(elements(siblings[2]).some((node) => node.type === AppTabBar)).toBe(false);
    expect(elements(siblings[2]).some((node) => node.type === PresetGrid)).toBe(true);
  });

  it.each([{ presets: codexPresets }, { presets: claudePresets }])("逐层返回主界面，重新选择入口时保留独立草稿", ({ presets }) => {
    const onBack = vi.fn();
    const renderEditor = vi.fn((preset: ClientPreset, onChangeProvider: () => void) => <button type="button" onClick={onChangeProvider}>{preset.kind}</button>);
    const render = () => {
      hooks.cursor = 0;
      return ProviderCreate({ presets, onBack, children: renderEditor });
    };
    let tree = render();
    expect(renderEditor).not.toHaveBeenCalled();
    expect(elements(tree).some((node) => node.type === PresetGrid)).toBe(true);
    expect(elements(tree).some((node) => String(node.props.className).includes("apple-edit-toolbar--footer"))).toBe(false);
    clickBack(tree);
    expect(onBack).toHaveBeenCalledOnce();
    onBack.mockClear();
    const pick = (kind: string) => {
      const grid = elements(tree).find((node) => node.type === PresetGrid)!;
      (grid.props.onSelect as (kind: string) => void)(presetEntries(presets).find((entry) => entry.preset.kind === kind)!.key);
      tree = render();
    };
    pick("kimi");
    expect(elements(tree).some((node) => node.type === PresetGrid)).toBe(false);
    const original = elements(tree).find((node) => node.key?.includes("kimi"))!;
    click(elements(tree).find((node) => node.type === "button" && node.props.children === "kimi")!);
    tree = render();
    expect(elements(tree).find((node) => node.key === original.key)?.props.className).toBe("hidden");
    clickBack(tree);
    expect(onBack).toHaveBeenCalledOnce();
    onBack.mockClear();
    tree = render();
    expect(elements(tree).some((node) => node.type === PresetGrid)).toBe(true);
    expect(elements(tree).some((node) => node.type === PageBackHeader && node.props.label === "返回")).toBe(true);
    pick("kimi");
    click(elements(tree).find((node) => node.type === "button" && node.props.children === "kimi")!);
    tree = render();
    pick("deepseek");
    expect(elements(tree).find((node) => node.key === original.key)?.props.className).toBe("hidden");
    click(elements(tree).find((node) => node.type === "button" && node.props.children === "deepseek")!);
    tree = render();
    pick("kimi");
    expect(elements(tree).find((node) => node.key === original.key)?.props.className).toBe("contents");
    expect(hooks.values[0]).toEqual([presetEntries(presets).find((entry) => entry.preset.kind === "kimi")!.key, "deepseek"]);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("列表拆分同品牌套餐，保留自定义与官方账号入口", () => {
    const markup = renderToStaticMarkup(<PresetGrid presets={claudePresets} category="all" selectedKind="" onSelect={() => {}} />);
    expect(markup).toContain("Kimi");
    expect(markup).toContain("多版本");
    expect(markup).toContain("Kimi · Kimi Code");
    expect(markup).not.toContain("阿里云百炼 Coding Plan");
    expect(markup).not.toContain("百度千帆 Coding Plan");
    expect(markup).toContain("自定义");
    expect(markup).toContain("Claude Account");
    expect(markup).toContain("Anthropic API");
    expect(markup).toContain("通义千问 · Coding Plan");
    expect(markup).toContain("通义千问 · Token Plan");
    const single = claudePresets.find((preset) => preset.kind === "custom")!;
    hooks.values = [];
    hooks.cursor = 0;
    expect(renderToStaticMarkup(<PresetGrid presets={[single]} category="all" selectedKind="" onSelect={() => {}} />))
      .toContain('<span class="invisible shrink-0" aria-hidden="true"><span class="plan-badge font-normal!">多版本</span></span>');
  });

  it("分类数量与筛选结果一致，多个区域只算一个入口", () => {
    const presets = claudePresets.filter(({ kind }) => ["claude-account", "kimi", "kimi-code", "custom"].includes(kind));
    const render = () => {
      hooks.cursor = 0;
      const page = ProviderCreate({ presets, onBack: vi.fn(), children: () => null });
      return {
        tabs: elements(page).find((node) => node.type === AppTabBar)!.props as Parameters<typeof AppTabBar>[0],
        category: elements(page).find((node) => node.type === PresetGrid)!.props.category as Parameters<typeof PresetGrid>[0]["category"],
      };
    };
    const { tabs } = render();
    const allGroups = elements(PresetGrid({ presets, category: "all", selectedKind: "", onSelect: vi.fn() }))
      .filter((node) => node.type === "section");
    expect(elements(allGroups[0]).filter((node) => node.props.className === "setting-title block truncate font-medium!")
      .map((node) => node.props.children)).toEqual(["Claude Account", "自定义"]);
    expect(allGroups).toHaveLength(3);
    expect(tabs.items.map(({ id, count }) => [id, count])).toEqual([
      ["all", "（4）"], ["accounts", "（1）"], ["plans", "（1）"], ["api", "（1）"],
    ]);

    for (const [category, expected] of [
      ["accounts", "Claude Account"], ["plans", "Kimi · Kimi Code"], ["api", "Kimi · 按量付费"],
    ] as const) {
      tabs.onSelect(category);
      const { category: selected } = render();
      const names = elements(PresetGrid({ presets, category: selected, selectedKind: "", onSelect: vi.fn() }))
        .filter((node) => node.props.className === "setting-title block truncate font-medium!")
        .map((node) => node.props.children);
      expect(names).toEqual([expected]);
    }
  });
});

describe("供应商套餐入口与区域", () => {
  it("火山 Coding Plan 与 Agent Plan 的入口、地址和草稿容器相互独立", () => {
    const entries = presetEntries(codexPresets).filter((entry) => entry.preset.kind === "doubao");
    expect(entries.map((entry) => entry.name)).toEqual(["火山方舟豆包 · Coding Plan", "火山方舟豆包 · Agent Plan"]);
    expect(entries.map((entry) => entry.preset.endpoints.map((endpoint) => endpoint.region))).toEqual([["cn", "global"], ["cn"]]);
    expect(entries[1].preset.base_url).toBe("https://ark.cn-beijing.volces.com/api/plan/v3");
    const children = vi.fn((preset: ClientPreset, onChangeProvider: () => void) => <button onClick={onChangeProvider}>{preset.plan}</button>);
    const render = () => { hooks.cursor = 0; return ProviderCreate({ presets: codexPresets, onBack: vi.fn(), children }); };
    let tree = render();
    const pick = (key: string) => {
      const grid = elements(tree).find((node) => node.type === PresetGrid)!;
      (grid.props.onSelect as (key: string) => void)(key);
      tree = render();
    };
    pick(entries[0].key);
    const codingKey = elements(tree).find((node) => node.props.className === "contents")!.key;
    click(elements(tree).find((node) => node.type === "button" && node.props.children === "Coding Plan")!);
    tree = render();
    pick(entries[1].key);
    expect(elements(tree).find((node) => node.key === codingKey)?.props.className).toBe("hidden");
    expect(elements(tree).find((node) => node.props.className === "contents")?.key).not.toBe(codingKey);
    expect(hooks.values[0]).toEqual(entries.map((entry) => entry.key));
  });

  it.each(["Coding Plan", "Agent Plan"])("Codex %s 初始化使用所选入口地址，仍读取原内置模板", async (plan) => {
    const preset = presetEntries(codexPresets).find((entry) => entry.key === `doubao:${plan}`)!.preset;
    const template = 'model_provider = "fixture"\nmodel = "fixture-model"\n[model_providers.fixture]\nname = "Fixture"\nbase_url = "https://template.example.test/v1"\n';
    const mcp = vi.spyOn(api, "codexGetMcpSectionToml").mockResolvedValue("");
    const builtin = vi.spyOn(api, "codexGetBuiltinConfig").mockResolvedValue(template);
    try {
      const onBack = vi.fn();
      const onChangeProvider = vi.fn();
      const flow = CodexProfileEdit({ profile: null, create: true, authStatus: { authenticated: false, default_account_id: null, accounts: [], external: [] }, authStatusReady: true, onBack, onChanged: vi.fn(), onManageChatgptAccounts: vi.fn() });
      const editor = flow.props.children(preset, onChangeProvider);
      const render = () => { hooks.cursor = 0; return editor.type(editor.props) as ReactNode; };
      const initialTree = render();
      const identity = elements(initialTree).find((node) => node.type === ProviderIdentityFields)!.props;
      expect(identity.name).toContain(plan);
      expect(identity.icon).toBe(preset.icon);
      // 首帧就是最终观感：模板取回前不把整块表单和预设控件压成禁用态，否则进页会先闪一帧灰底。
      expect(elements(initialTree).find((node) => node.type === "fieldset")?.props.disabled).toBeFalsy();
      expect(elements(initialTree).find((node) => node.type === ProviderPresetControls)?.props.disabled).toBe(false);
      expect(elements(initialTree).find((node) => node.type === ConfigTextEditor)).toBeUndefined();
      for (const effect of hooks.effects.splice(0)) effect();
      await vi.waitFor(() => {
        const tree = render();
        expect(elements(tree).find((node) => node.type === ConfigTextEditor)?.props.value).toContain(preset.base_url);
      });
      const tree = render();
      expect(elements(tree).find((node) => node.type === ProviderIdentityFields)?.props.icon).toBe(identity.icon);
      expect(elements(tree).find((node) => node.type === "fieldset")?.props.disabled).toBeFalsy();
      expect(builtin).toHaveBeenCalledExactlyOnceWith("doubao");
      expect(elements(tree).find((node) => node.type === ProviderPresetControls)?.props.baseUrl).toBe(preset.base_url);
      expect(elements(tree).find((node) => node.type === ConfigTextEditor)?.props.value).toContain(preset.base_url);
      clickBack(tree);
      expect(onChangeProvider).toHaveBeenCalledOnce();
      expect(onBack).not.toHaveBeenCalled();
    } finally {
      mcp.mockRestore();
      builtin.mockRestore();
    }
  });

  // 三端同一条首帧契约：进编辑页第一帧就是最终观感，控件不得因"数据未就绪"被禁用。
  it.each(["claude", "claude-desktop"])("%s 创建页首帧即最终观感：预设控件与保存不因加载被禁用", (client) => {
    const preset = claudePresets.find(({ kind }) => kind === "deepseek")!;
    const flow = client === "claude"
      ? ClaudeProfileEdit({ profile: null, create: true, onBack: vi.fn(), onChanged: vi.fn() })
      : ClaudeDesktopProfileEdit({ profile: null, create: true, onBack: vi.fn() });
    const editor = flow.props.children(preset, vi.fn());
    const tree = (editor.type as (props: Props) => ReactNode)(editor.props);
    expect(elements(tree).find((node) => node.type === ProviderPresetControls)?.props.disabled).toBe(false);
    expect(elements(tree).find((node) => node.props.className === "apple-action-button app-button--primary")?.props.disabled).toBe(false);
  });

  it.each(["cn", "global"])("Claude Kimi Code %s 版本保存正确端点、kind 和鉴权键，并保留名称、模型与高级设置", async (region) => {
    const preset = presetEntries(claudePresets).find((entry) => entry.preset.kind === "kimi-code")!.preset;
    const onBack = vi.fn();
    const onChangeProvider = vi.fn();
    const flow = ClaudeProfileEdit({ profile: null, create: true, onBack, onChanged: vi.fn() });
    const editor = flow.props.children(preset, onChangeProvider);
    const render = () => {
      hooks.cursor = 0;
      return editor.type(editor.props) as ReactNode;
    };
    const field = (tree: ReactNode, type: unknown) => elements(tree).find((node) => node.type === type)!.props;
    const code = presetConnections(preset, [preset]).find((connection) => connection.region === region)!;
    let tree = render();
    (field(tree, ProviderPresetControls).onSelect as (connection: PresetConnection) => void)(code);
    tree = render();
    expect(field(tree, ProviderIdentityFields).name).toBe("Kimi · Kimi Code");
    // 即使手动名称恰好等于另一档默认名，也不能再被自动命名覆盖。
    const customName = "Kimi · 全球 · API";
    (field(tree, ProviderIdentityFields).onName as (value: string) => void)(customName);
    (field(tree, ProviderIdentityFields).onDescription as (value: string) => void)("保留描述");
    (field(tree, ProviderSecretField).onChange as (value: string) => void)("fixture-key");
    const mappings = field(tree, ProviderModelFields).mappingFields as Array<{ key: string; onChange: (value: string) => void }>;
    mappings.find((item) => item.key === "ANTHROPIC_MODEL")!.onChange("fixture-model");
    (field(tree, ConfigTextEditor).onChange as (value: string) => void)('{"permissions":{"defaultMode":"plan"},"env":{"EXTRA":"keep"}}');
    tree = render();
    (field(tree, ProviderPresetControls).onSelect as (connection: PresetConnection) => void)(code);
    tree = render();
    const env = JSON.parse(field(tree, ConfigTextEditor).value as string).env;
    expect(env).toMatchObject({ ANTHROPIC_API_KEY: "fixture-key", ANTHROPIC_MODEL: "fixture-model", EXTRA: "keep" });
    expect(env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(field(tree, ProviderIdentityFields).name).toBe(customName);
    clickBack(tree);
    expect(onChangeProvider).toHaveBeenCalledOnce();
    expect(onBack).not.toHaveBeenCalled();
    (field(tree, ProviderPresetControls).onSelect as (connection: PresetConnection) => void)(code);
    tree = render();
    const save = vi.spyOn(api, "claudeSaveProfile").mockImplementation((input) => webInvoke<ClaudeProfileDetail>("claude_save_profile", input));
    let saved: ClaudeProfileDetail | undefined;
    try {
      click(elements(tree).find((node) => node.type === "button" && node.props.className === "apple-action-button app-button--primary")!);
      await vi.waitFor(() => expect(onBack).toHaveBeenCalledOnce());
      saved = await save.mock.results[0].value;
      const detail = await webInvoke<ClaudeProfileDetail>("claude_get_profile", { id: saved!.id });
      expect(detail).toMatchObject({ kind: "kimi-code", name: customName, description: "保留描述", model: "fixture-model", base_url: code.base_url });
      const settings = JSON.parse(detail.raw_settings!);
      expect(settings.permissions).toEqual({ defaultMode: "plan" });
      expect(settings.env).toMatchObject({ ANTHROPIC_API_KEY: "fixture-key", ANTHROPIC_MODEL: "fixture-model", EXTRA: "keep" });
      expect(settings.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    } finally {
      save.mockRestore();
      if (saved) await webInvoke("claude_delete_profile", { id: saved.id });
    }
  });

  it("每个套餐只显示自己的区域，切换区域不更换套餐", () => {
    const entries = presetEntries(claudePresets);
    const preset = entries.find((entry) => entry.key === "qwen:Token Plan")!.preset;
    let baseUrl = preset.base_url;
    let selected: PresetConnection | undefined;
    const render = () => ProviderPresetControls({ preset, baseUrl, disabled: false, onChangeProvider: vi.fn(), onSelect: (connection) => {
      selected = connection;
      baseUrl = connection.base_url;
    } });
    const select = (label: string, index: number) => {
      const group = elements(render()).find((node) => node.type === AppSegmentedControl && node.props.label === label)!;
      click(Children.toArray(group.props.children)[index] as ReactElement<Props>);
    };
    expect(elements(render()).filter((node) => node.type === AppSegmentedControl)).toHaveLength(1);
    select("版本", 1);
    expect(selected).toMatchObject({ kind: "qwen", region: "global", label: "Token Plan" });
    expect(elements(render()).filter((node) => node.type === AppSegmentedControl)).toHaveLength(1);
    // 区域由滑块展示，自动名称不随区域变化
    expect(presetConnectionName(preset)).toBe("通义千问 · Token Plan");
    select("版本", 0);
    expect(selected).toMatchObject({ kind: "qwen", region: "cn", label: "Token Plan" });
    const coding = entries.find((entry) => entry.key === "qwen:Coding Plan")!.preset;
    const codingControls = ProviderPresetControls({ preset: coding, baseUrl: coding.base_url, disabled: false, onChangeProvider: vi.fn(), onSelect: vi.fn() });
    expect(elements(codingControls).filter((node) => node.type === AppSegmentedControl)).toHaveLength(1);
    expect(coding.endpoints.map((endpoint) => endpoint.base_url)).toEqual(["https://coding.dashscope.aliyuncs.com/apps/anthropic", "https://coding-intl.dashscope.aliyuncs.com/apps/anthropic"]);
  });

  it.each([{ presets: codexPresets }, { presets: claudePresets }])("小米只切换按量付费和 Token Plan，不展示区域；手动地址不冒充官方档位", ({ presets }) => {
    const entries = presetEntries(presets).filter((entry) => entry.preset.kind === "mimo");
    expect(entries).toHaveLength(1);
    const preset = entries[0].preset;
    expect(entries[0].name).toBe("小米 MiMo");
    expect(preset.endpoints).toHaveLength(2);
    const onSelect = vi.fn();
    const render = (baseUrl: string) => ProviderPresetControls({ preset, baseUrl, disabled: false, onChangeProvider: vi.fn(), onSelect });
    const group = elements(render(preset.base_url)).find((node) => node.type === AppSegmentedControl)!;
    const buttons = Children.toArray(group.props.children) as ReactElement<Props>[];
    expect(buttons.map((button) => button.props.children)).toEqual(["按量付费", "Token Plan"]);
    click(buttons[1]);
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "mimo", base_url: preset.endpoints![1].base_url }));
    expect(elements(render(preset.endpoints![1].base_url)).find((node) => node.type === AppSegmentedControl)?.props.selectedIndex).toBe(1);
    expect(elements(render(preset.endpoints![1].base_url)).filter((node) => node.type === AppSegmentedControl)).toHaveLength(1);
    click(buttons[0]);
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "mimo", base_url: preset.base_url }));
    expect(elements(render(preset.base_url)).filter((node) => node.type === AppSegmentedControl)).toHaveLength(1);
    const custom = renderToStaticMarkup(render("https://custom.example.test"));
    expect(custom).toContain('data-custom="true"');
    expect(custom).not.toContain('aria-pressed="true"');
    expect(custom).toContain("当前使用自定义地址");
  });

  it("单一接入方式不展示切换条，保存期间禁用更换与切换", () => {
    const preset = codexPresets.find((item) => item.kind === "deepseek")!;
    const tree = ProviderPresetControls({ preset, baseUrl: preset.base_url, disabled: true, onChangeProvider: vi.fn(), onSelect: vi.fn() });
    expect(elements(tree).some((node) => node.type === AppSegmentedControl)).toBe(false);
    expect(elements(tree).find((node) => node.type === "button")?.props.disabled).toBe(true);
  });

  it("分组保留原 kind、端点和客户端边界", () => {
    for (const presets of [codexPresets, claudePresets]) {
      for (const preset of presets.filter((item) => item.group)) expect(presets.some((item) => item.kind === preset.group)).toBe(true);
      for (const preset of presets.filter((item) => !item.group)) {
        for (const connection of presetConnections(preset, presets)) {
          const source = presets.find((item) => item.kind === connection.kind)!;
          expect(source.group ?? source.kind).toBe(preset.kind);
          expect((source.endpoints ?? [source]).some((item) => item.base_url === connection.base_url && item.admin_url === connection.admin_url)).toBe(true);
        }
      }
    }
    expect(presetConnections(codexPresets.find((item) => item.kind === "qwen")!, codexPresets).some((item) => item.kind === "qwen-coding-plan")).toBe(false);
    expect(presetConnections(claudePresets.find((item) => item.kind === "kimi")!, claudePresets).some((item) => item.kind === "kimi-code")).toBe(true);
  });
});
