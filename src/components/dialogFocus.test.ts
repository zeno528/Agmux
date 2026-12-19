import { afterEach, expect, it, vi } from "vitest";
import { restoreDialogFocus } from "./dialogFocus";

afterEach(() => vi.unstubAllGlobals());

it("退场时立即归还焦点，不抢走其他弹窗或用户已经移动的焦点", () => {
  const focus = vi.fn();
  const opener = { focus } as unknown as HTMLElement;
  const input = {}, body = {};
  const panel = { contains: (node: unknown) => node === input } as HTMLElement;
  for (const activeElement of [input, body, {}]) {
    vi.stubGlobal("document", { activeElement, body });
    restoreDialogFocus(panel, opener);
    expect(focus).toHaveBeenCalledTimes(activeElement === input ? 1 : 2);
  }
});
