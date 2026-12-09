import { describe, expect, it } from "vitest";
import { mcpDiffLines } from "./McpDiffPage";

// 固定种子的 mulberry32：每次运行生成同一批样本，失败可直接复现。
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 去掉首尾空行（与 mcpDiffLines 的约定一致）。 */
function core(lines: string[]) {
  let start = 0;
  let end = lines.length;
  while (end > start && lines[end - 1] === "") end -= 1;
  while (start < end && lines[start] === "") start += 1;
  return lines.slice(start, end);
}

/** 独立求最长公共子序列长度，用来确认差异是最小的。 */
function lcsLength(a: readonly string[], b: readonly string[]) {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const item of a) {
    const next = [0];
    for (let column = 0; column < b.length; column += 1) {
      next.push(item === b[column] ? row[column] + 1 : Math.max(row[column + 1], next[column]));
    }
    row = next;
  }
  return row[b.length];
}

describe("mcpDiffLines 性质", () => {
  it("随机片段：same + del 按原顺序还原库内行，same + add 还原 live 行，same 行数等于最长公共子序列，CRLF 与首尾空行不改变结果", () => {
    const random = mulberry32(20261209);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    const fragment = () => Array.from({ length: Math.floor(random() * 10) }, () => pick([
      "", " ", "  ", "[mcp_servers.a]", "command = \"npx\"", "command = \"npx\"", "url = \"https://x/#y\"",
      "# 注释", "\t", "args = [\"a\", \"b\"]", "]",
    ]));
    for (let run = 0; run < 400; run += 1) {
      const db = fragment();
      const live = fragment();
      const diff = mcpDiffLines(db.join("\n"), live.join("\n"));
      const label = "run " + run + ": " + JSON.stringify([db, live]);
      const text = (...types: string[]) => diff.filter((item) => types.includes(item.type)).map((item) => item.text);
      expect(text("same", "del"), label).toEqual(core(db));
      expect(text("same", "add"), label).toEqual(core(live));
      expect(diff.filter((item) => item.type === "same"), label).toHaveLength(lcsLength(core(db), core(live)));
      expect(mcpDiffLines(["", ...db, ""].join("\r\n"), ["", ...live].join("\r\n")), label).toEqual(diff);
    }
  });
});
