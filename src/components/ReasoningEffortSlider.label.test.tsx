import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReasoningEffortSlider } from "./ReasoningEffortSlider";

// 沿用仓库的 Node hook 调度方式：直接执行组件函数与 effect，用假定时器验证换档时序，不模拟浏览器排版。
const hooks = vi.hoisted(() => ({ cells: [] as unknown[], index: 0, effects: [] as (() => void | (() => void))[], changed: false }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useId: () => "label-id",
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    hooks.cells[index] ??= { current: initial };
    return hooks.cells[index];
  },
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.cells)) hooks.cells[index] = initial;
    return [hooks.cells[index], (value: unknown) => {
      const next = typeof value === "function" ? value(hooks.cells[index]) : value;
      hooks.changed ||= !Object.is(next, hooks.cells[index]);
      hooks.cells[index] = next;
    }];
  },
  useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

type Element = ReactElement<Record<string, unknown>>;
const elements = (node: ReactNode): Element[] => Array.isArray(node) ? node.flatMap(elements)
  : isValidElement<Record<string, unknown>>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
const labelStep = (tree: ReactNode) => elements(tree).find((node) => node.props.className === "reasoning-effort-slider__label-step")!;

let cleanups: (() => void)[] = [];
function render(value: string) {
  let tree: ReactNode;
  do {
    cleanups.splice(0).forEach((cleanup) => cleanup());
    hooks.index = 0; hooks.effects = []; hooks.changed = false;
    tree = ReasoningEffortSlider({ value, levels: ["low", "high", "max"], onChange: () => {} });
    hooks.effects.forEach((effect) => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); });
  } while (hooks.changed);
  return tree;
}

beforeEach(() => {
  hooks.cells = []; hooks.index = 0; hooks.effects = []; hooks.changed = false; cleanups = [];
  vi.useFakeTimers();
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("换档先模糊旧词，峰值处换成新词再恢复清晰；连滑只落到最新档位", () => {
  expect(labelStep(render("low")).props.children).toBe("Low");

  const blurring = render("high");
  expect(labelStep(blurring).props.children).toBe("Low");
  expect(labelStep(blurring).props["data-blurring"]).toBe(true);

  vi.advanceTimersByTime(40);
  const swapped = render("high");
  expect(labelStep(swapped).props.children).toBe("High");
  expect(labelStep(swapped).props["data-blurring"]).toBeUndefined();

  render("max");
  vi.advanceTimersByTime(20);
  expect(labelStep(render("low")).props.children).toBe("High"); // 模糊未到峰值，换字被推迟
  vi.advanceTimersByTime(40);
  expect(labelStep(render("low")).props.children).toBe("Low");
});

it("减少动态效果时直接换字，不加模糊", () => {
  render("low");
  vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
  const tree = render("high");
  expect(labelStep(tree).props.children).toBe("High");
  expect(labelStep(tree).props["data-blurring"]).toBeUndefined();
});
