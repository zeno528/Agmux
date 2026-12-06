import { afterEach, expect, it, vi } from "vitest";
import { syncDialogInert } from "./DialogSurface";

afterEach(() => vi.unstubAllGlobals());

it("嵌套弹窗只允许最上层交互，逐层退出后恢复背景", () => {
  const workspace = { inert: false };
  const parent = { inert: false, dataset: { state: "open" } };
  const child = { inert: false, dataset: { state: "open" } };
  const panels = [parent, child];
  vi.stubGlobal("document", {
    querySelectorAll: () => panels,
    querySelector: () => workspace,
  });
  syncDialogInert();
  expect([workspace.inert, parent.inert, child.inert]).toEqual([true, true, false]);
  child.dataset.state = "closed";
  syncDialogInert();
  expect([workspace.inert, parent.inert, child.inert]).toEqual([true, false, true]);
  syncDialogInert(child as unknown as Element);
  expect([workspace.inert, parent.inert]).toEqual([true, false]);
  panels.pop();
  syncDialogInert(parent as unknown as Element);
  expect(workspace.inert).toBe(false);
});
