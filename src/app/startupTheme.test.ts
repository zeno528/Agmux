import { afterEach, expect, it, vi } from "vitest";
import { useThemeMode } from "./appShellHooks";

const setWindowTheme = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../api", () => ({ isTauri: true, api: { getState: async () => ({}), setWindowTheme } }));
vi.mock("react", () => ({
  useState: (initial: () => boolean) => [initial(), vi.fn()],
  useEffect: (effect: () => void) => effect(),
  useLayoutEffect: (effect: () => void) => effect(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  setWindowTheme.mockClear();
});

it.each([
  ["dark", false, true],
  ["light", true, false],
  ["system", true, true],
  ["system", false, false],
] as const)("主题 %s、系统深色 %s，首次只应用一次最终主题", (theme, systemDark, dark) => {
  const classList = { add: vi.fn(), toggle: vi.fn() };
  vi.stubGlobal("window", { matchMedia: () => ({ matches: systemDark, addEventListener: vi.fn() }) });
  vi.stubGlobal("document", { documentElement: { classList } });
  vi.stubGlobal("requestAnimationFrame", vi.fn());

  useThemeMode(undefined);
  expect(classList.toggle).not.toHaveBeenCalled();
  expect(setWindowTheme).not.toHaveBeenCalled();

  useThemeMode(theme);
  expect(classList.toggle).toHaveBeenCalledExactlyOnceWith("dark", dark);
  expect(setWindowTheme).toHaveBeenCalledExactlyOnceWith(dark);
});
