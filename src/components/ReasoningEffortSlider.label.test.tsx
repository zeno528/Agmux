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
function render(value: string, levels = ["low", "high", "max"], onChange: (value: string) => void = () => {}) {
  let tree: ReactNode;
  do {
    cleanups.splice(0).forEach((cleanup) => cleanup());
    hooks.index = 0; hooks.effects = []; hooks.changed = false;
    tree = ReasoningEffortSlider({ value, levels, onChange });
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

it("持续档长按满一秒后才吸合，松手提交，额度提醒两秒后消失", () => {
  const change = vi.fn();
  const draw = (value = "ultra") => elements(render(value, ["low", "ultra", "persistent"], change));
  const button = (tree: Element[]) => tree.find((node) => node.type === "button" && node.props.onKeyDown)!;
  const status = (tree: Element[]) => tree.find((node) => node.props.role === "status")!.props.children;
  const key = (name: string) => (button(draw()).props[name] as (event: unknown) => void)({ key: " ", preventDefault: vi.fn() });

  key("onKeyDown");
  expect(status(draw())).toBe("modelSelection.holdPersistent");
  vi.advanceTimersByTime(999);
  key("onKeyUp");
  expect(change).not.toHaveBeenCalled();
  expect(status(draw())).toBe("");

  key("onKeyDown");
  draw();
  vi.advanceTimersByTime(1000);
  expect(button(draw()).props["aria-pressed"]).toBe(true);
  expect(change).not.toHaveBeenCalled();
  key("onKeyUp");
  expect(change).toHaveBeenCalledExactlyOnceWith("persistent");
  expect(status(draw("persistent"))).toBe("modelSelection.persistentQuota");
  vi.advanceTimersByTime(2000);
  expect(status(draw("persistent"))).toBe("");
});

it("越过 Ultra 后可以回拉取消，吸合前后丢失指针捕获都不提交预览", () => {
  const change = vi.fn();
  const draw = () => elements(render("low", ["low", "ultra", "persistent"], change));
  const thumb = { parentElement: { getBoundingClientRect: () => ({ width: 20 }) } };
  const input = { focus: vi.fn(), getBoundingClientRect: () => ({ left: 0, width: 100 }) };
  const track = {
    querySelector: (selector: string) => selector === "input" ? input : selector.endsWith("__thumb") ? thumb : null,
    setPointerCapture: vi.fn(), setAttribute: vi.fn(), removeAttribute: vi.fn(), toggleAttribute: vi.fn(),
    dataset: {}, style: { setProperty: vi.fn(), removeProperty: vi.fn() },
  };
  const pointer = (name: string, clientX = 10) => {
    const handlers = draw().find((node) => node.props.onPointerMove)!.props;
    (handlers[name] as (event: unknown) => void)({ button: 0, pointerId: 1, currentTarget: track, target: thumb, clientX, preventDefault: vi.fn() });
  };
  const hint = () => draw().find((node) => node.props.role === "status")!.props.children;
  pointer("onPointerDown");
  pointer("onPointerMove", 140);
  expect(hint()).toBe("modelSelection.holdPersistent");
  vi.advanceTimersByTime(500);
  pointer("onPointerMove", 50);
  expect(hint()).toBe("");
  vi.advanceTimersByTime(1000);
  pointer("onLostPointerCapture");
  expect(change).not.toHaveBeenCalled();

  pointer("onPointerDown");
  pointer("onPointerMove", 140);
  draw();
  vi.advanceTimersByTime(1000);
  expect(draw().find((node) => node.type === "input")!.props["aria-valuetext"]).toBe("modelSelection.levels.persistent");
  pointer("onLostPointerCapture");
  expect(draw().find((node) => node.type === "input")!.props["aria-valuetext"]).toBe("modelSelection.levels.low");
  expect(change).not.toHaveBeenCalled();
});
