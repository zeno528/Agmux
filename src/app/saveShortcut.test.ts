import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it.each(["Macintosh", "Windows"])("%s 只响应本平台的保存快捷键，普通回车不提交", async (userAgent) => {
  vi.stubGlobal("navigator", { userAgent });
  vi.resetModules();
  const { handleSaveShortcut, saveShortcut } = await import("./saveShortcut");
  const mac = userAgent === "Macintosh";
  expect(saveShortcut).toBe(mac ? "Meta+Enter" : "Control+Enter");
  function press(keys: Partial<KeyboardEvent>, submits = false) {
    const click = vi.fn(), preventDefault = vi.fn(), stopPropagation = vi.fn();
    const target = { matches: () => submits, closest: () => ({ querySelector: () => ({ click }) }) };
    handleSaveShortcut({ key: "Enter", ctrlKey: !mac, metaKey: mac, ...keys, target, preventDefault, stopPropagation } as unknown as KeyboardEvent);
    expect(stopPropagation).toHaveBeenCalledTimes(preventDefault.mock.calls.length);
    return { saved: click.mock.calls.length, blocked: preventDefault.mock.calls.length };
  }
  expect(press({})).toEqual({ saved: 1, blocked: 1 });
  expect(press({ ctrlKey: false, metaKey: false }, true)).toEqual({ saved: 0, blocked: 1 });
  expect(press({ repeat: true })).toEqual({ saved: 0, blocked: 1 });
  for (const keys of [{ ctrlKey: false, metaKey: false }, { key: "s" }, { shiftKey: true }, { altKey: true }, { ctrlKey: true, metaKey: true },
    { ctrlKey: mac, metaKey: !mac }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    expect(press(keys)).toEqual({ saved: 0, blocked: 0 });
  }
});
