// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeedbackProvider } from "../../app/Feedback";
import { setSkillsCache } from "../../app/managementDataCache";
import { setupI18n } from "../../i18n";
import { AppTabBar } from "../../components/AppTabBar";
import type { SkillTool, SkillSummary } from "../../types";
import SkillsView, { selectableSkillPaths, SkillRow } from "./SkillsView";

const viewSource = readFileSync(new URL("./SkillsView.tsx", import.meta.url), "utf8");
const skill = { description: "fixture", source_url: null, store_path: "/fixture", source_path: null, update_available: false };

type SkillListElement = ReactElement<{ children?: ReactNode; "aria-pressed"?: boolean; onClick?: () => void; skill?: SkillSummary }>;
function elements(nodes: ReactNode): SkillListElement[] {
  return Children.toArray(nodes).flatMap((node) => isValidElement<SkillListElement["props"]>(node) ? [node, ...elements(node.props.children)] : []);
}

describe("Skill 导入入口", () => {
  it("进入导入页复用已扫描的候选列表，不重复展示扫描加载态", () => {
    expect(viewSource).toContain("const availableCount = candidates.length;");
    expect(viewSource).toContain("if (candidates.length) return;");
    expect(viewSource).toContain("try { setCandidates(await api.scanUnmanagedSkills()); }");
  });
});

describe("Skill 批量导入", () => {
  it("只批量导入无内容冲突项，冲突项留给单项操作", () => {
    expect(selectableSkillPaths([
      { name: "new-skill", description: null, store_path: "/tmp/new", source: "Agent", has_content_conflict: false, is_update: false, modified_at: 0 },
      { name: "conflict-skill", description: null, store_path: "/tmp/conflict", source: "Agent", has_content_conflict: true, is_update: false, modified_at: 0 },
    ])).toEqual(["/tmp/new"]);
    expect(viewSource).toContain("const importablePaths = selectableSkillPaths(visibleCandidates);");
    expect(viewSource).not.toContain("selectedPaths");
  });
});

describe("Skill 标题栏", () => {
  it("复用 MCP 和插件页的可换行标题栏结构，避免跨页垂直偏移", () => {
    expect(viewSource).toContain('className="apple-page-bar flex-wrap justify-between gap-4"');
    expect(viewSource).toContain("<ManagementPageTitle");
    expect(viewSource).toContain('title={t("importPageTitle")} count={visibleCandidates.length}');
  });
});

describe("Skill 双端开关", () => {
  it("计数按钮切换客户端，已启用项优先，取消选择恢复双端和原顺序", () => {
    setupI18n("zh-CN");
    setSkillsCache([
      { ...skill, name: "alpha", enabled: false, claude_enabled: false },
      { ...skill, name: "beta", enabled: false, claude_enabled: true },
      { ...skill, name: "gamma", enabled: true, claude_enabled: true },
      { ...skill, name: "omega", enabled: true, claude_enabled: false },
    ]);
    const frames: unknown[] = [];
    const clicks = [1, 0, 0];
    function Capture() {
      const tree = SkillsView({ activationEpoch: 0, popEpoch: 0 });
      const nodes = elements(tree);
      const navigation = nodes.find((node) => node.type === AppTabBar) as ReactElement<Parameters<typeof AppTabBar<SkillTool>>[0]>;
      const buttons = elements(AppTabBar(navigation.props)).filter((node) => node.type === "button");
      const headers = nodes.filter((node) => node.type === "th").slice(1, -1);
      const rows = nodes.filter((node) => node.type === SkillRow);
      frames.push({ pressed: buttons.map((node) => node.props["aria-pressed"]), columns: headers.map((node) => node.props.children), names: rows.map((row) => row.props.skill?.name) });
      const next = clicks[frames.length - 1];
      if (next !== undefined) buttons[next]!.props.onClick!();
      return tree;
    }
    const html = renderToStaticMarkup(createElement(FeedbackProvider, null, createElement(Capture)));
    setSkillsCache([]);
    expect(frames).toEqual([
      { pressed: [false, false], columns: ["Claude", "Codex"], names: ["alpha", "beta", "gamma", "omega"] },
      { pressed: [false, true], columns: ["Claude"], names: ["beta", "gamma", "alpha", "omega"] },
      { pressed: [true, false], columns: ["Codex"], names: ["gamma", "omega", "alpha", "beta"] },
      { pressed: [false, false], columns: ["Claude", "Codex"], names: ["alpha", "beta", "gamma", "omega"] },
    ]);
    expect(html).toContain('<div class="apple-edit-content"><table');
    expect(html).toContain('<thead class="sr-only">');
    for (const client of ["Claude", "Codex"]) expect(html).toContain(`aria-label="按 ${client} 查看 Skill（已启用 2）"`);
    const switches = [...html.matchAll(/role="switch"[^>]*aria-checked="(true|false)"/g)].map((match) => match[1]);
    expect(switches).toEqual(["false", "false", "true", "false", "true", "true", "false", "true"]);
  });

  it("每行提供 Codex 与 Claude Code 两个独立开关，各自走同一套启停逻辑", () => {
    expect(viewSource).toContain("SkillTargetLogo");
    expect(viewSource).toContain('onRun(skill.name, enabled ? "disable" : "enable", tool)');
    expect(viewSource).toContain("api.enableSkill(name, tool)");
    expect(viewSource).toContain("api.disableSkill(name, tool)");
  });

  it("点击行内空白打开预览，行内按钮的点击由各自处理", () => {
    setupI18n("zh-CN");
    const onPreview = vi.fn();
    const rowTarget = { closest: () => null };
    const buttonChild = { closest: vi.fn((selector: string) => selector === "button" ? {} : null) };
    function Capture() {
      const row = SkillRow({
        skill: { name: "sample", description: null, source_url: null, store_path: "/fixture", source_path: null, update_available: false, enabled: true, claude_enabled: false },
        clients: [],
        busy: false,
        onRun: async () => undefined,
        onPreview,
      });
      row.props.onClick({ target: rowTarget });
      row.props.onClick({ target: buttonChild });
      return row;
    }
    renderToStaticMarkup(createElement(Capture));
    expect(onPreview.mock.calls).toEqual([["sample"]]);
    expect(buttonChild.closest).toHaveBeenCalledWith("button");
  });
});

describe("availableCount 刷新时机", () => {
  it("导入、删除与文件夹导入成功后立即重扫候选，角标不等窗口重新聚焦", () => {
    // 批量导入、删除、文件夹导入都会改变候选集；三处 refresh(true) 后必须跟 scanForUpdates()（同行或换行注释均可）
    const callSites = viewSource.match(/await refresh\(true\);\s*(?:\/\/[^\n]*\n\s*)?void scanForUpdates\(\);/g) ?? [];
    expect(callSites).toHaveLength(3);
  });
});
