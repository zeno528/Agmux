// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const rust = readFileSync(new URL("../src-tauri/src/models.rs", import.meta.url), "utf8");
const types = readFileSync(new URL("./types.ts", import.meta.url), "utf8");

type RustField = { option: boolean; skipped: boolean };

/** 逐行读 models.rs 的 pub struct：字段 → 是否 Option、是否 skip 序列化（依赖 rustfmt 的单字段单行排版）。 */
function rustStructs(source: string): Map<string, Map<string, RustField>> {
  const structs = new Map<string, Map<string, RustField>>();
  let fields: Map<string, RustField> | null = null;
  let serde = "";
  for (const raw of source.split("\n")) {
    const line = raw.replace(/\/\/.*/, "").trim();
    const header = /^pub struct (\w+) \{$/.exec(line);
    if (header) {
      fields = new Map();
      structs.set(header[1], fields);
    } else if (fields && line === "}") {
      fields = null;
    } else if (fields && line.startsWith("#[")) {
      serde += line;
    } else if (fields) {
      const field = /^pub (\w+): (.+),$/.exec(line);
      if (field) fields.set(field[1], { option: field[2].startsWith("Option<"), skipped: /skip_serializing/.test(serde) });
      serde = "";
    }
  }
  return structs;
}

type TsField = { optional: boolean; nullable: boolean };

/** 只看顶层联合：去掉配平的 {} / [] 片段后再判断是否含 null（行内对象内部的 null 不算）。 */
const topLevelNull = (type: string) => /\bnull\b/.test(type.replace(/\{[^{}]*\}|\[[^\[\]]*\]/g, ""));

/** 逐行读 types.ts 的 export interface：字段 → 是否可选、类型是否含 null（行内对象类型跨行，拼到分号为止）。 */
function tsInterfaces(source: string): Map<string, Map<string, TsField>> {
  const interfaces = new Map<string, Map<string, TsField>>();
  let fields: Map<string, TsField> | null = null;
  let depth = 0;
  let member = "";
  for (const raw of source.split("\n")) {
    const line = raw.replace(/\/\*.*?\*\/|\/\/.*/g, "").trim();
    const header = /^export interface (\w+) \{$/.exec(line);
    if (header) {
      fields = new Map();
      interfaces.set(header[1], fields);
      depth = 1;
      member = "";
    } else if (fields) {
      member += ` ${line}`;
      depth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
      if (depth === 0) fields = null;
      else if (depth === 1 && member.trim().endsWith(";")) {
        const parsed = /^(\w+)(\?)?:\s*(.+);$/.exec(member.trim());
        if (parsed) fields.set(parsed[1], { optional: Boolean(parsed[2]), nullable: topLevelNull(parsed[3]) });
        member = "";
      }
    }
  }
  return interfaces;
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

/** Rust 字段的序列化形状对 TS 声明的要求：非 Option 必填且非空；Option 恒序列化为必填可为 null；Option 加 skip 为可选。 */
const mirrored = (field: RustField, declared: TsField) =>
  !field.option ? !declared.optional && !declared.nullable
  : field.skipped ? declared.optional
  : !declared.optional && declared.nullable;

it("models.rs 与 types.ts 的同名结构体字段名与可选性互为镜像", () => {
  const ts = tsInterfaces(types);
  const compared: string[] = [];
  const mismatches: string[] = [];
  for (const [name, fields] of rustStructs(rust)) {
    const mirror = ts.get(name);
    if (!mirror) continue; // 只约束同名类型，单侧独有的不在此范围
    compared.push(name);
    if (!fields.size || !mirror.size) mismatches.push(`${name}: 两侧没解析出字段，检查上面的逐行解析`);
    for (const key of new Set([...fields.keys(), ...mirror.keys()])) {
      const field = fields.get(key);
      const declared = mirror.get(key);
      if (!field) mismatches.push(`${name}.${key}: TS 多出字段`);
      else if (!declared) mismatches.push(`${name}.${key}: TS 缺少字段`);
      else if (!mirrored(field, declared)) {
        mismatches.push(`${name}.${key}: Rust ${field.option ? (field.skipped ? "Option+skip" : "Option") : "非 Option"}，TS ${declared.optional ? "可选" : "必填"}${declared.nullable ? "可为 null" : ""}`);
      }
    }
  }
  expect(compared).toEqual(expect.arrayContaining(["ProfileBalanceInfo", "ClaudeProfileDetail", "CodexProfileSummary"]));
  expect(mismatches.filter((item) => !KNOWN_DIVERGENCES.has(item.split(":")[0]))).toEqual([]);
  // 已修复的差异要从清单移除，避免豁免腐烂。
  expect([...KNOWN_DIVERGENCES].filter((key) => !mismatches.some((item) => item.startsWith(`${key}:`)))).toEqual([]);
});
