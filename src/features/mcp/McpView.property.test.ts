import { describe, expect, it } from "vitest";
import type { McpSyncDiffEntry } from "../../types";
import { mcpEntryAction } from "./McpView";

// 固定种子的 mulberry32：每次运行生成同一批样本，失败可直接复现。
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("mcpEntryAction 性质", () => {
  it("kind × 动词 × 两侧片段有无 全组合：adopt 永远指向 mirror，revert 永远指向 live，缺片段返回 null", () => {
    const random = mulberry32(20261209);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    const text = () => Array.from({ length: Math.floor(random() * 8) }, () => pick(["", "[mcp_servers.a]", " ", "=", "\"", "中文", "\n"])).join("");
    const fragment = () => pick([null, "", text()]);
    let checked = 0;
    for (const kind of ["live_only", "db_only", "changed"] as const) {
      for (const verb of ["adopt", "revert"] as const) {
        // 同步 = 采纳外部修改（动 mirror），撤销 = 回退外部修改（动 live）
        const side = verb === "adopt" ? "mirror" : "live";
        // 这一类差异在该动词下是删除本侧条目，不需要片段；其余取对应一侧的片段
        const removal = kind === (verb === "adopt" ? "db_only" : "live_only");
        const source = verb === "adopt" ? "live_toml" : "db_toml";
        for (const live of [fragment(), fragment(), fragment()]) {
          for (const db of [fragment(), fragment(), fragment()]) {
            const name = text();
            const entry: McpSyncDiffEntry = { name, kind, live_spec: null, db_spec: null, live_toml: live, db_toml: db };
            const action = mcpEntryAction(entry, verb);
            const label = kind + " " + verb + " live=" + JSON.stringify(live) + " db=" + JSON.stringify(db);
            checked += 1;
            if (action) expect(action.side, label).toBe(side);
            if (removal) expect(action, label).toEqual({ side, name, fragment: null });
            else if (entry[source]) expect(action, label).toEqual({ side, name, fragment: entry[source] });
            else expect(action, label).toBeNull();
          }
        }
      }
    }
    expect(checked).toBe(3 * 2 * 3 * 3);
  });
});
