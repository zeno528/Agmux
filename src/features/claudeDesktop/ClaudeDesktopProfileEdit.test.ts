import { describe, expect, it } from "vitest";
import { slotsFromModels, updateModelSlot } from "./ClaudeDesktopProfileEdit";
import type { ClaudeDesktopModelSlot } from "../../types";

const slot = (partial: Partial<ClaudeDesktopModelSlot>): ClaudeDesktopModelSlot => ({
  slot: "sonnet",
  name: "claude-sonnet-5-5",
  label_override: null,
  supports_1m: false,
  ...partial,
});

describe("slotsFromModels", () => {
  it("按槽位名落位，未知槽位忽略，缺槽留空", () => {
    const slots = slotsFromModels([
      slot({ slot: "opus", name: "claude-opus-5-5", label_override: "DeepSeek V4 Pro", supports_1m: true }),
      slot({ slot: "unknown", name: "claude-x" }),
    ]);
    expect(slots.opus).toEqual({ name: "claude-opus-5-5", label: "DeepSeek V4 Pro", supports1m: true });
    expect(slots.sonnet).toEqual({ name: "", label: "", supports1m: false });
    expect(slots.haiku).toEqual({ name: "", label: "", supports1m: false });
    expect(slots.fable).toEqual({ name: "", label: "", supports1m: false });
  });

  it("请求模型本身作为默认显示名时，编辑框留空", () => {
    for (const label_override of [null, "claude-sonnet-5-5"]) {
      expect(slotsFromModels([slot({ label_override })]).sonnet.label).toBe("");
    }
  });
});

it("可直接填写显示名，更换请求模型时恢复默认", () => {
  const initial = slotsFromModels([]).sonnet;
  const mapped = updateModelSlot(initial, { name: "model-a" });
  expect(mapped).toEqual({ name: "model-a", label: "", supports1m: false });
  const customized = updateModelSlot(mapped, { label: "模型 A" });
  expect(customized).toEqual({ name: "model-a", label: "模型 A", supports1m: false });
  expect(updateModelSlot(customized, { name: "model-a" })).toEqual(customized);
  expect(updateModelSlot(customized, { name: "model-b" })).toEqual({ name: "model-b", label: "", supports1m: false });
});
