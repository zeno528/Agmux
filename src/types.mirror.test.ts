// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const rust = readFileSync(new URL("../src-tauri/src/models.rs", import.meta.url), "utf8");
const types = readFileSync(new URL("./types.ts", import.meta.url), "utf8");

// 两端都只读顶层声明。保留字段名、缺省和 null 三种契约，不比较具体值类型。
type Field = "required" | "nullable" | "optional";
function declarations(source: string, header: RegExp) {
  const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
  return new Map(Array.from(clean.matchAll(header), ([, name, body]) => [name, body] as const));
}

function rustFields(body: string) {
  const fields = new Map<string, Field>();
  let skip = false;
  for (const line of body.split("\n").map((line) => line.trim()).filter(Boolean)) {
    if (line.startsWith("#[")) {
      skip ||= line.includes("skip_serializing");
      continue;
    }
    const field = /^pub (\w+): (.+),$/.exec(line);
    if (field) fields.set(field[1], !field[2].startsWith("Option<") ? "required" : skip ? "optional" : "nullable");
    skip = false;
  }
  return fields;
}

function tsFields(body: string) {
  // 去掉内联对象和元组的内容，避免把内部的分号和 null 当作外层声明。
  const fields = new Map<string, Field>();
  let flat = body;
  while (/[{[]/.test(flat)) {
    const next = flat.replace(/\{[^{}]*\}|\[[^\[\]]*\]/g, "");
    if (next === flat) throw new Error(`无法配平字段：${flat}`);
    flat = next;
  }
  for (const member of flat.split(";").map((line) => line.trim()).filter(Boolean)) {
    const field = /^(\w+)(\?)?:([\s\S]*)$/.exec(member);
    if (!field) throw new Error(`无法解析字段：${member}`);
    fields.set(field[1], field[2] ? "optional" : /\bnull\b/.test(field[3]) ? "nullable" : "required");
  }
  return fields;
}

// 已知差异，不放行新问题，修复后必须移除。以下都是同一类：Rust 没有 skip、序列化时恒带该键，TS 却声明成可选
// ——TS 比线上的实际形状宽松（消费方本来就要判 null），收紧哪一侧待定。
const KNOWN_DIVERGENCES = new Set([
  "McpProbeResult.connection_state",
  "McpProbeResult.auth_status",
  "CodexProfileSummary.auth_source",
  "CodexProfileSummary.auth_account_id",
  "CodexProfileDetail.auth_source",
  "CodexProfileDetail.fetched_model_efforts",
  "CodexProfileDetail.fetched_model_defaults",
]);

it("models.rs 与 types.ts 的同名结构体字段名与可选性互为镜像", () => {
  const structs = declarations(rust, /^pub struct (\w+) \{([\s\S]*?)^\}/gm);
  const interfaces = declarations(types, /^export interface (\w+) \{([\s\S]*?)^\}/gm);
  const compared = [...structs.keys()].filter((name) => interfaces.has(name));
  expect(compared).toEqual(expect.arrayContaining(["ProfileBalanceInfo", "ClaudeProfileDetail", "CodexProfileSummary"]));
  const differences = new Set<string>();
  for (const name of compared) {
    const fields = rustFields(structs.get(name)!);
    const mirror = tsFields(interfaces.get(name)!);
    expect(fields.size, name).toBeGreaterThan(0);
    expect(new Set(mirror.keys()), name).toEqual(new Set(fields.keys()));
    for (const [key, expected] of fields) {
      const path = name + "." + key;
      if (expected !== mirror.get(key) && mirror.get(key) === "optional") differences.add(path);
      else expect(mirror.get(key), path).toBe(expected);
    }
  }
  expect(differences).toEqual(KNOWN_DIVERGENCES);
});
