import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppUpdateProvider } from "./AppUpdateProvider";
import type { AppUpdate } from "./appUpdate";
import type { Settings } from "../../types";

const hooks = vi.hoisted(() => ({ cells: [] as unknown[], index: 0, effects: [] as (() => void | (() => void))[], check: vi.fn() }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useCallback: <T,>(callback: T) => callback,
  useMemo: <T,>(compute: () => T) => compute(),
  useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    hooks.cells[index] ??= { current: initial };
    return hooks.cells[index];
  },
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.cells)) hooks.cells[index] = initial;
    return [hooks.cells[index], (value: unknown) => { hooks.cells[index] = value; }];
  },
}));
vi.mock("./appUpdate", () => ({ checkForAppUpdate: hooks.check }));
vi.mock("../../app/Feedback", () => ({ useFeedback: () => ({ error: vi.fn(), success: vi.fn() }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function render(proxyMode: Settings["proxy_mode"], proxyUrl = "", enabled = false, ready = true) {
  hooks.index = 0;
  hooks.effects.length = 0;
  const { value, children } = AppUpdateProvider({ enabled, ready, children: null, proxyMode, proxyUrl }).props;
  return { ...value, install: children[1]?.props.install };
}
beforeEach(() => { hooks.cells.length = 0; hooks.index = 0; hooks.check.mockReset(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("自动检查等首屏就绪和设置允许，随后在 250 毫秒触发一次", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  hooks.check.mockResolvedValue(null);
  render("auto", "", true, false);
  hooks.effects[1]();
  render("auto");
  hooks.effects[1]();
  expect(vi.getTimerCount()).toBe(0);

  render("auto", "", true);
  const effect = hooks.effects[1];
  const cleanup = effect();
  cleanup?.();
  expect(vi.getTimerCount()).toBe(0);
  effect();
  await vi.advanceTimersByTimeAsync(249);
  expect(hooks.check).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(hooks.check).toHaveBeenCalledOnce();
});

it("同时检查共享实际结果，手动检查完成后省去计划中的自动检查", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  const update: AppUpdate = { version: "1.2.3", notes: null, install: vi.fn(async () => undefined) };
  let finish!: (value: AppUpdate) => void;
  hooks.check.mockReturnValue(new Promise<AppUpdate>((resolve) => { finish = resolve; }));
  const { check } = render("auto", "", true);
  hooks.effects[1]();
  const manual = check();
  const concurrent = check();
  expect(manual).toBe(concurrent);
  finish(update);
  expect(await concurrent).toBe(update);
  await vi.advanceTimersByTimeAsync(250);
  expect(hooks.check).toHaveBeenCalledOnce();
});

it("代理模式或地址改变后，旧检查结果不得下载；新检查才能升级", async () => {
  const update: AppUpdate = { version: "1.2.3", notes: null, install: vi.fn(async () => undefined) };
  hooks.check.mockResolvedValue(update);
  await render("auto").check();
  const stale = render("auto");
  render("off");
  await stale.install();
  expect(update.install).not.toHaveBeenCalled();
  await render("off").check();
  await render("off").install();
  expect(update.install).toHaveBeenCalledOnce();

  await render("custom", "http://proxy.invalid:8080").check();
  const firstProxy = render("custom", "http://proxy.invalid:8080");
  render("custom", "http://proxy.invalid:9090");
  await firstProxy.install();
  expect(update.install).toHaveBeenCalledOnce();
});

it("检查尚未返回时改变模式，迟到的结果不能重新覆盖新网络状态", async () => {
  let finish: (update: AppUpdate) => void = () => undefined;
  hooks.check.mockReturnValue(new Promise<AppUpdate>((resolve) => { finish = resolve; }));
  const pending = render("auto").check();
  render("off");
  const update: AppUpdate = { version: "1.2.3", notes: null, install: vi.fn(async () => undefined) };
  finish(update);
  expect(await pending).toBeUndefined();
  expect(render("off").update).toBeNull();
  expect(update.install).not.toHaveBeenCalled();
});
