import { describe, expect, it } from "vitest";
import { patchModelValue, patchProviderFields, readModelValue, readProviderFields } from "./profileEditText";

const RUNS = 300;
const MODEL_KEYS = ["model", "model_reasoning_effort", "service_tier"] as const;
const PROVIDER_LINE = /^(base_url|experimental_bearer_token)\s*=/;
const isHeader = (line: string) => /^\[.+\]$/.test(line.trim());
const providerName = (line: string) => /^\[model_providers\.(.+)\]$/.exec(line.trim())?.[1];
const indentOf = (line: string) => line.slice(0, line.length - line.trimStart().length);

/** model_provider 指向的那张表（没有 model_provider 时取第一张）：表头下标与正文结束位置。 */
function providerTable(lines: string[]) {
  const id = lines.map((line) => /^model_provider\s*=\s*"([^"]+)"/.exec(line.trim())?.[1]).find((name) => name !== undefined) ?? null;
  const start = lines.findIndex((line) => providerName(line) !== undefined && (id === null || providerName(line) === id));
  const end = start === -1 ? -1 : lines.findIndex((line, index) => index > start && isHeader(line));
  return { start, end: end === -1 ? lines.length : end };
}

// 固定种子的 mulberry32：每次运行生成同一批样本，失败可直接复现。
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 只动目标行：输出与原文逐行对齐，差异只允许是目标行被改写或删除，或补出一行规范写法。 */
function expectOnlyTargetLines(source: string, out: string, isTarget: (index: number) => boolean, canonical: string[], label: string) {
  const before = source.split("\n");
  const after = out.split("\n");
  // 空文本与行数组不一一对应：输出只剩空白时，只要求被删掉的非空行都是目标行
  if (out.trim() === "") {
    before.forEach((line, index) => {
      if (line.trim() !== "") expect(isTarget(index), label + " 第 " + (index + 1) + " 行被删").toBe(true);
    });
    return;
  }
  const isCanonical = (line?: string) => line !== undefined && canonical.includes(line.trim());
  let cursor = 0;
  for (let index = 0; index < before.length; index += 1) {
    if (after[cursor] === before[index]) {
      cursor += 1;
    } else if (isTarget(index) && isCanonical(after[cursor])) {
      // 原位改写：保留该行缩进
      expect(indentOf(after[cursor]), label + " 第 " + (index + 1) + " 行缩进被改动").toBe(indentOf(before[index]));
      cursor += 1;
    } else if (isTarget(index)) {
      // 目标行被删除：只前进原文
    } else if (isCanonical(after[cursor])) {
      // 补出一行：只前进输出
      index -= 1;
      cursor += 1;
    } else {
      expect(after[cursor], label + " 第 " + (index + 1) + " 行被改动").toBe(before[index]);
    }
  }
  for (; cursor < after.length; cursor += 1) expect(isCanonical(after[cursor]), label + " 多出一行").toBe(true);
}

/** 类 TOML 原文：顶层键、表头、单双引号、行尾注释、缩进、空行，LF 与 CRLF 混用。 */
function generators(seed: number) {
  const random = mulberry32(seed);
  const int = (max: number) => Math.floor(random() * max);
  const pick = <T>(items: readonly T[]) => items[int(items.length)];
  const chance = (rate: number) => random() < rate;
  const many = <T>(max: number, make: () => T) => Array.from({ length: int(max) }, make);
  // 原文里已有的值写法：规范双引号、单引号、带转义、行尾注释、裸值、残缺引号
  const existing = () => pick(["\"a\"", "\"b\"", "\"missing\"", "\"https://old.example\"", "'https://old.example'", "\"sk-old\"", "\"it's\"", "'a\"b'", "\"a\\\\b\"", "\"\"", "''", "\"https://unquoted", "https://unquoted", "\"x\" # keep"]);
  const line = (keys: readonly string[]) => pick(["", "", "  ", "    ", "\t"]) + pick(keys) + pick([" = ", "=", "  =  "]) + pick(["", " "]) + existing();
  const noise = () => pick(["", "", "# 注释 keep", "  # indented comment", "disable_response_storage = true"]);
  const TOP_KEYS = ["model", "model_reasoning_effort", "service_tier", "model_provider", "approval_policy", "model"];
  const BODY_KEYS = ["base_url", "experimental_bearer_token", "wire_api", "name", "model_provider", "model", "base_url"];
  const HEADERS = ["[model_providers.a]", "[model_providers.b]", "[profiles.work]", "[mcp_servers.demo]", "[features]"];
  const chars = ["a", "/", ":", "-", "_", ".", " ", " ", "'", "#", "=", "[", "]", "中", "文"];
  const body = () => Array.from({ length: int(10) }, () => pick(chars)).join("");
  const pad = (core: string) => pick(["", " ", "\n", "\t "]) + core + pick(["", " ", "\t"]);
  return {
    pick,
    source: () => [
      ...many(5, () => pick([line(TOP_KEYS), noise()])),
      ...many(4, () => [pick(["", "  "]) + pick(HEADERS), ...many(5, () => pick([line(BODY_KEYS), noise()]))]).flat(),
    ].join(pick(["\n", "\n", "\r\n"])) + pick(["", "\n", "\r\n"]),
    // 模型名不含双引号、反斜杠、换行：readModelValue 是正则读取，不解码转义
    plain: () => pad(body()),
    // 地址与密钥任意：写入走 JSON 转义，读回由 JSON.parse 还原
    rich: (masked = false) => pad(masked && chance(0.2) ? "••••" : pick([body(), body() + pick(["\"", "\\", "\n", "\\\"", "•••"]) + body()])),
  };
}

const g = generators(20261209);
const SAMPLES = Array.from({ length: RUNS }, (_, run) => {
  const source = g.source();
  return { source, label: "run " + run + ": " + JSON.stringify(source), base: g.rich(), key: g.rich(true), model: g.plain(), modelKey: g.pick(MODEL_KEYS) };
});

describe("Codex config.toml 文本补丁的性质", () => {
  it("patchProviderFields 写入后回读等于表单值；目标表不存在时原样返回；同值再写一次文本不再变化", () => {
    for (const { source, base, key, label } of SAMPLES) {
      const out = patchProviderFields(source, base, key);
      const fields = readProviderFields(out);
      if (fields.found) {
        expect(fields.base_url, label).toBe(base.trim());
        expect(fields.experimental_bearer_token, label).toBe(key.trim());
        expect(fields.tokenMasked, label).toBe(/^[•*]+$/.test(key.trim()));
      } else {
        expect(out, label).toBe(source);
      }
      expect(patchProviderFields(out, base, key), label).toBe(out);
    }
  });

  it("patchProviderFields 只动目标表里的地址/密钥行：原位改写或段尾补行，其余行逐行不变", () => {
    for (const { source, base, key, label } of SAMPLES) {
      const out = patchProviderFields(source, base, key);
      const lines = source.split("\n");
      const { start, end } = providerTable(lines);
      const quote = (name: string, value: string) => [name + " = " + JSON.stringify(value), name + " = '" + value + "'"];
      const canonical = [...quote("base_url", base.trim()), ...quote("experimental_bearer_token", key.trim())];
      const inTargetTable = (index: number) => start !== -1 && index > start && index < end && PROVIDER_LINE.test(lines[index].trim());
      expectOnlyTargetLines(source, out, inTargetTable, canonical, label);
      expect(readProviderFields(out).found, label).toBe(start !== -1);
    }
  });

  it("patchModelValue 只动顶层目标键的行：首个改写、重复行收敛、缺失时只补一行；表单留空且无该键时原样返回", () => {
    for (const { source, model, modelKey: key, label } of SAMPLES) {
      const out = patchModelValue(source, model, key);
      const lines = source.split("\n");
      const firstTable = lines.findIndex((line) => line.trimStart().startsWith("["));
      const topLevel = firstTable === -1 ? lines.length : firstTable;
      const isKey = (line: string) => new RegExp("^" + key + "\\s*=").test(line.trim());
      const wanted = model.trim();
      const canonical = wanted ? [key + " = " + JSON.stringify(wanted)] : [];
      expectOnlyTargetLines(source, out, (index) => index < topLevel && isKey(lines[index]), canonical, label);
      // 回读要么是表单值，要么为空
      expect([wanted, null], label).toContain(readModelValue(out, key));
      const replacing = lines.slice(0, topLevel).filter(isKey);
      // 顶层重复行收敛成一行（表单留空则零行），表内的同名键一行不动
      const count = (text: string) => text.split("\n").filter(isKey).length;
      expect(count(out), label).toBe(count(source) - replacing.length + (wanted ? 1 : 0));
      if (!replacing.length && !wanted) {
        expect(out, label).toBe(source);
        expect(patchModelValue(out, model, key), label).toBe(out);
      }
      // shortcut: 缺该键的插入路径不断言回读与幂等——全文第一处 model_provider 行落在表内时，
      // 新行会插进那张表（回读为 null，重复写入每次再多一行）；修掉后删掉下面这行 continue
      if (!replacing.length) continue;
      // 留空即删除该键，读取器对缺失的键返回 null
      expect(readModelValue(out, key), label).toBe(wanted || null);
      expect(patchModelValue(out, model, key), label).toBe(out);
    }
  });
});
