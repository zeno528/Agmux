// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import AppShell from "./AppShell";

vi.mock("../api", () => ({ isTauri: true, isMacWindow: false, api: { getState: () => new Promise(() => {}) } }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));

const source = readFileSync(new URL("./AppShell.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("AppShell 页面加载策略", () => {
  it("桌面端首屏设置未返回时，连空侧栏和占位内容都不提交", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("document", { hidden: true });
    vi.stubGlobal("localStorage", { getItem: () => null });
    try {
      expect(renderToStaticMarkup(createElement(AppShell))).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // 页面级懒加载试过并回退：idle 预热最坏推迟 2s，启动后立刻切页仍会撞骨架闪现。
  // 取舍已定——切页零延迟优先于包体，六个页面与编辑器全部静态进主包。
  // 不要断言 import 语句的字面量：调引号或顺序就误报，而且拦不住真正的回退。
  it("禁止懒加载切页：lazy/Suspense 会造成首次切页骨架闪现", () => {
    expect(source).not.toContain("lazy(");
    expect(source).not.toContain("Suspense");
  });
});
