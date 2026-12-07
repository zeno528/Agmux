// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupI18n } from "../../i18n";
import { FeedbackProvider } from "../../app/Feedback";
import { setClaudeDesktopProfilesCache } from "../../app/managementDataCache";
import ClaudeDesktopProfilesView, { selectedAggregateMembers } from "./ClaudeDesktopProfilesView";
import type { ClaudeDesktopAppStatus, ClaudeDesktopProfileSummary } from "../../types";

// 列表视图的拖拽预览与 Toast 都走 createPortal(document.body)；静态渲染不支持
// portal，本用例只断言页面文字与按钮门槛，portal 内容与测试无关。
vi.mock("react-dom", async (original) => {
  const actual = await original<typeof import("react-dom")>();
  return { ...actual, createPortal: () => null };
});

describe("remembered aggregate selection", () => {
  it("preserves an explicitly empty list instead of turning the active provider back on", () => {
    expect(selectedAggregateMembers({ members: ["a", "b"], selected_members: [] }, "a")).toEqual([]);
    expect(selectedAggregateMembers({ members: ["a"], selected_members: ["b"] }, "a")).toEqual(["b"]);
  });

  it("uses the previously applied selection when upgrading older saved state", () => {
    expect(selectedAggregateMembers({ members: ["a", "b", "b"], selected_members: null }, "a")).toEqual(["a", "b"]);
    expect(selectedAggregateMembers({ members: [], selected_members: null }, null)).toEqual([]);
  });
});

describe("aggregate banner", () => {
  // mock 掉 createPortal 后 document.body 仍会作为参数求值，给个桩
  (globalThis as { document?: unknown }).document = { body: { nodeType: 1 } };
  const summary = (id: string, name: string): ClaudeDesktopProfileSummary => ({
    id, name, base_url: "https://fixture.example", has_key: true, model: null, requires_routing: false, has_unapplied_changes: false,
    kind: null, admin_url: null, icon: null, show_balance: false, updated_at: "0",
  });
  const status = (overrides: Partial<ClaudeDesktopAppStatus>): ClaudeDesktopAppStatus => ({
    installed: true, version: null, running: false, display_path: "", source: "auto", deployment_mode: "3p",
    mode: "aggregate", members: [], selected_members: null, gateway_running: true, ...overrides,
  });
  const render = (activeId: string | null, state: ClaudeDesktopAppStatus) => renderToStaticMarkup(createElement(FeedbackProvider, null,
    createElement(ClaudeDesktopProfilesView, {
      activeId, status: state, onChanged: async () => undefined, activationEpoch: 0, coldStart: true,
      balanceCache: {}, popEpoch: 0, syncFailure: undefined,
    }),
  ));
  const applyButton = (html: string) => html.match(/<button[^>]*aria-pressed="(?:true|false)"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";

  it("已应用时按钮禁用只显示计数，待应用或缺默认时给出对应提示", () => {
    setupI18n("zh-CN");
    setClaudeDesktopProfilesCache([summary("p1", "First"), summary("p2", "Second")]);

    // 已应用的干净态：默认徽章在激活卡上，应用按钮禁用，无待应用提示
    const applied = render("p1", status({ members: ["p1", "p2"], selected_members: ["p1", "p2"] }));
    expect(applied).toContain("默认供应商");
    expect(applied).toContain("已选 2 家");
    expect(applied).not.toContain("有更改未应用");
    expect(applyButton(applied)).toContain('disabled=""');
    expect(applied.indexOf("apple-group flex items-center justify-between gap-4 px-5 py-3.5")).toBeLessThan(applied.indexOf('data-profile-id="p1"'));
    expect(applied).toContain("brand-gradient-surface");
    // 聚合下卡片照常提供「使用」（点它 = 设为默认并应用）：横幅 1 个 + 卡片 2 个
    expect(applied.match(/aria-pressed="/g)?.length).toBe(3);
    // 生效的聚合里：横幅 + 默认那张卡高亮，成员卡不高亮
    expect(applied.match(/is-active brand-gradient-surface/g)?.length).toBe(2);
    expect(applied).toContain('role="img" aria-label="当前生效模式"');
    expect(applyButton(applied)).toContain('aria-pressed="true"');

    // 成员选择比已应用的多一家：提示待应用，按钮可点
    const pending = render("p1", status({ members: ["p1"], selected_members: ["p1", "p2"] }));
    expect(pending).toContain("有更改未应用");
    expect(applyButton(pending)).not.toContain('disabled=""');

    setClaudeDesktopProfilesCache([{ ...summary("p1", "First"), has_unapplied_changes: true }, summary("p2", "Second")]);
    const saved = render("p1", status({ members: ["p1", "p2"], selected_members: ["p1", "p2"] }));
    expect(saved).toContain("有更改未应用");
    expect(applyButton(saved)).not.toContain('disabled=""');

    // 没有生效项：按钮禁用，并提示去卡片上点「使用」
    const empty = render(null, status({ members: [], selected_members: [], gateway_running: false }));
    expect(empty).toContain("在任意供应商上点「使用」，即设为默认并应用");
    expect(applyButton(empty)).toContain('disabled=""');
  });
});

describe("页头状态胶囊与运行状态入口", () => {
  (globalThis as { document?: unknown }).document = { body: { nodeType: 1 } };
  const source = readFileSync(new URL("./ClaudeDesktopProfilesView.tsx", import.meta.url), "utf8");
  const diagnosticsSource = readFileSync(new URL("./ClaudeDesktopDiagnostics.tsx", import.meta.url), "utf8");
  const base: ClaudeDesktopAppStatus = {
    installed: true, version: null, running: false, display_path: "", source: "auto", deployment_mode: "3p",
    mode: "aggregate", members: [], selected_members: null, gateway_running: true,
  };
  const render = (overrides: Partial<ClaudeDesktopAppStatus>) => renderToStaticMarkup(createElement(FeedbackProvider, null,
    createElement(ClaudeDesktopProfilesView, {
      activeId: null, status: { ...base, ...overrides }, onChanged: async () => undefined, activationEpoch: 0, coldStart: true,
      balanceCache: {}, popEpoch: 0, syncFailure: undefined,
    }),
  ));

  it("状态与启停合并进 Codex 同款胶囊，下拉移除，运行状态入口靠行尾、排在「?」后", () => {
    setupI18n("zh-CN");
    setClaudeDesktopProfilesCache([]);
    const stopped = render({});
    expect(stopped).toContain('codex-status__name">Claude<');
    expect(stopped).toContain("未运行");
    expect(stopped).not.toContain("更多操作");
    expect(stopped).not.toContain("接入概览");
    // 标签栏容器与「?」触发按钮共用 aria-label="接入模式"：「?」回位到聚合之后，运行状态靠到行尾（最后出现）
    expect(stopped.indexOf("运行状态")).toBeGreaterThan(stopped.lastIndexOf('aria-label="接入模式"'));
    expect(render({ running: true })).toContain("运行中");
    expect(render({ installed: false })).toContain("未安装");
    // 动作语义与 Codex 一致：启动中用旋转指示器，重启全程 RefreshCw 自旋
    expect(source).toContain('className="codex-status__action"');
    expect(source).toContain('{desktopAction === "start" ? <LoadingSpinner size="md" />');
    expect(source).not.toContain('aria-haspopup="menu"');
    // 运行状态入口沿用标签项外观，不套页头的药丸按钮
    expect(source).toContain('className="settings-tab ml-auto flex h-10 items-center gap-1.5 rounded-md px-3 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"');
    expect(source).not.toContain("apple-action-button--small");
    // 聚合流程统一主操作：没有"待定默认"状态和「设为默认」菜单项；生效标识复用 ✓，不再是绿点
    expect(source).not.toContain("defaultId");
    expect(source).not.toContain("modes.setDefault");
    expect(source).toContain('onApply={() => void applyDesktopProfile(profile)}');
    expect(source).toContain("applied: live");
    // 卡片高亮 = 当前标签模式已生效 且 这张卡就是生效项；"是否在用"（active）与高亮分离
    expect(source).toContain("active={profile.id === activeId} live={mode === status.mode && profile.id === activeId}");
    expect(source).toContain("<SortableCard id={profile.id} active={live}");
    // 切回官方推理始终可见，仅 Claude Desktop 正在使用第三方推理时可点
    expect(diagnosticsSource).toContain("disabled={!restoreAvailable}");
    // 切回官方推理在子页页头、网关设置左侧；页底那行说明与按钮已撤
    expect(diagnosticsSource.indexOf('t("status.restoreOfficial")')).toBeLessThan(diagnosticsSource.indexOf("<GatewaySettings"));
    expect(diagnosticsSource).not.toContain('t("status.restoreDescription")');
  });
});
