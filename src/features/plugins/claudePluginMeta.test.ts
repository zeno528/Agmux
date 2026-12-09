import { describe, expect, it } from "vitest";
import { claudePluginParts } from "./claudePluginMeta";

describe("claudePluginParts", () => {
  it("按第一个 @ 拆出插件名与市场名", () => {
    expect(claudePluginParts("ponytail@ponytail")).toEqual({ name: "ponytail", marketplace: "ponytail" });
    expect(claudePluginParts("code-review@claude-plugins-official")).toEqual({
      name: "code-review",
      marketplace: "claude-plugins-official",
    });
  });

  it("无市场后缀与空后缀都能安全兜底", () => {
    expect(claudePluginParts("bare")).toEqual({ name: "bare", marketplace: null });
    expect(claudePluginParts("x@")).toEqual({ name: "x", marketplace: null });
  });
});
