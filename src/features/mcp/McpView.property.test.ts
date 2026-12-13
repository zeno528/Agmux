import { expect, it } from "vitest";
import { mcpEntryAction } from "./McpView";

it.each([
  ["live_only", "adopt", "mirror", "live"],
  ["db_only", "adopt", "mirror", "remove"],
  ["changed", "adopt", "mirror", "live"],
  ["live_only", "revert", "live", "remove"],
  ["db_only", "revert", "live", "db"],
  ["changed", "revert", "live", "db"],
] as const)("%s %s 按方向选择片段，缺少来源时拒绝覆盖", (kind, verb, side, source) => {
  const name = "测试";
  for (const live of [null, "", "live\n"]) {
    for (const db of [null, "", "db\n"]) {
      const fragment = source === "remove" ? null : source === "live" ? live : db;
      const action = mcpEntryAction({ name, kind, live_spec: null, db_spec: null, live_toml: live, db_toml: db }, verb);
      expect(action).toEqual(source === "remove" || fragment ? { side, name, fragment } : null);
    }
  }
});
