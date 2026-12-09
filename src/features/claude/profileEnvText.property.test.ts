import { describe, expect, it } from "vitest";
import {
  CLAUDE_MANAGED_ENV_KEYS, CLAUDE_MODEL_DISPLAY_KEYS, CLAUDE_MODEL_MAPPING_KEYS,
  formatJsonText, patchEnvFields, patchEnvValue, patchModelDisplayNames, patchModelMappings,
  readEnvFields, readEnvValue, readModelDisplayNames, readModelMappings,
  type ClaudeEnvFields, type ClaudeModelDisplayNames, type ClaudeModelMappings,
} from "./profileEnvText";

const RUNS = 200;
/** 账号模式会一并撤下的其余认证覆盖键。 */
const ACCOUNT_KEYS = ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "ANTHROPIC_PROFILE", "ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_ORGANIZATION_ID"];
const ENV_KEYS = [...CLAUDE_MANAGED_ENV_KEYS, ...CLAUDE_MODEL_MAPPING_KEYS, ...CLAUDE_MODEL_DISPLAY_KEYS, ...ACCOUNT_KEYS, "CUSTOM"];
// 键和值的字符池：空串、空白、引号、反斜杠、换行、结构符、中文、组合字符、行分隔符、孤立代理项
const CHARS = ["", " ", "  ", "\"", "'", "\\", "\n", "\r\n", "\t", "{", "}", "[", "]", ":", ",", "a", "0", "键", "值", "🦀", "\u0301", "\u2028", "\ud83d"];
const has = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);
const envOf = (settings: Record<string, unknown>) => (settings.env ?? {}) as Record<string, unknown>;
/** 去掉指定键后的浅拷贝，用来比较「其余键深相等」。 */
const without = (object: Record<string, unknown>, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));

// 固定种子的 mulberry32：每次运行生成同一批样本，失败可直接复现。
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 补丁只允许改 touched 里的 env 键（外加被清除的顶层旧写法），其余键深相等。 */
function expectUntouched(before: Record<string, unknown>, after: Record<string, unknown>, touched: readonly string[], droppedTop: readonly string[], label: string) {
  expect(without(envOf(after), touched), label).toEqual(without(envOf(before), touched));
  expect(without(after, ["env", ...droppedTop]), label).toEqual(without(before, ["env", ...droppedTop]));
}

/** 随机 settings.json：嵌套不超过 3 层；序列化方式随机（紧凑、0–4 空格缩进、首尾空白）。 */
function generators(seed: number) {
  const random = mulberry32(seed);
  const int = (max: number) => Math.floor(random() * max);
  const pick = <T>(items: readonly T[]) => items[int(items.length)];
  const chance = (rate: number) => random() < rate;
  const text = () => Array.from({ length: int(9) }, () => pick(CHARS)).join("");
  const value = (depth: number): unknown => pick([
    () => null, () => chance(0.5), () => int(1000), () => text(),
    () => (depth > 0 ? Array.from({ length: int(4) }, () => value(depth - 1)) : []),
    () => (depth > 0 ? entries(depth) : {}),
  ])();
  const entries = (depth: number) => Object.fromEntries(Array.from({ length: int(6) }, () => [text(), value(depth)] as const));
  const settings = (): Record<string, unknown> => {
    const top = without(entries(2), ["env"]);
    if (!chance(0.85)) return top;
    return { ...top, env: Object.fromEntries(Array.from({ length: int(7) }, () => [
      chance(0.7) ? pick(ENV_KEYS) : text(), chance(0.8) ? text() : value(1),
    ] as const)) };
  };
  const serialize = (data: unknown) => pick(["", " ", "\n"]) + JSON.stringify(data, null, int(5)) + pick(["", " ", "\n"]);
  return {
    chance, pick, text, value, serialize, settings,
    /** 表单值：四成沿用原文同值（两侧加随机空白），保证「无变化」分支被抽到；其余随机。 */
    formValue: (current: unknown) => chance(0.4) && typeof current === "string" ? pick(["", " ", "\n"]) + current + pick(["", "\t"]) : text(),
  };
}

describe("settings.json 补丁与排版的性质", () => {
  it("patchEnvValue 只改目标 env 键并移除顶层旧写法：其余键深相等，无变化返回原文，重复写入幂等，结果可再解析", () => {
    const g = generators(20261209);
    for (let run = 0; run < RUNS; run += 1) {
      const source = g.serialize(g.settings());
      const before: Record<string, unknown> = JSON.parse(source);
      const key = g.chance(0.7) ? g.pick(ENV_KEYS) : g.text();
      const fallback = g.chance(0.3) ? g.pick(Object.keys(before).filter((name) => name !== "env")) : undefined;
      const wanted = g.formValue(envOf(before)[key]).trim();
      const out = patchEnvValue(source, key, wanted, fallback);
      const after: Record<string, unknown> = JSON.parse(out);
      const dropped = fallback === undefined ? [] : [fallback];
      const label = "run " + run + ": " + source;
      expect(envOf(after)[key], label).toBe(wanted || undefined);
      expect(has(envOf(after), key), label).toBe(wanted !== "");
      if (fallback !== undefined) expect(has(after, fallback), label).toBe(false);
      expectUntouched(before, after, [key], dropped, label);
      // 内容没变就必须原文返回，不借机重排格式
      expect(out === source || JSON.stringify(after) !== JSON.stringify(before), label).toBe(true);
      expect(patchEnvValue(out, key, wanted, fallback), label).toBe(out);
      expect(readEnvValue(out, key), label).toBe(wanted);
    }
  });

  it("patchModelMappings / patchModelDisplayNames 只改各自托管的键：回读等于表单值，无变化返回原文，重复写入幂等", () => {
    const g = generators(20261210);
    const managed: Array<[readonly string[], (text: string, values: Record<string, string>) => string, (text: string) => Record<string, string>]> = [
      [CLAUDE_MODEL_MAPPING_KEYS, (text, values) => patchModelMappings(text, values as ClaudeModelMappings), readModelMappings],
      [CLAUDE_MODEL_DISPLAY_KEYS, (text, values) => patchModelDisplayNames(text, values as ClaudeModelDisplayNames), readModelDisplayNames],
    ];
    for (let run = 0; run < RUNS; run += 1) {
      const source = g.serialize(g.settings());
      const before: Record<string, unknown> = JSON.parse(source);
      const envBefore = envOf(before);
      for (const [keys, patch, read] of managed) {
        const values = Object.fromEntries(keys.map((name) => [name, g.formValue(envBefore[name])] as const));
        const out = patch(source, values);
        const after: Record<string, unknown> = JSON.parse(out);
        const label = "run " + run + " " + keys[0] + ": " + source;
        for (const name of keys) {
          expect(envOf(after)[name], label).toBe(values[name].trim() || undefined);
          expect(has(envOf(after), name), label).toBe(values[name].trim() !== "");
        }
        expectUntouched(before, after, keys, [], label);
        expect(out === source || JSON.stringify(after) !== JSON.stringify(before), label).toBe(true);
        expect(patch(out, values), label).toBe(out);
        expect(read(out), label).toEqual(Object.fromEntries(keys.map((name) => [name, values[name].trim()] as const)));
      }
    }
  });

  it("patchEnvFields 只动当前鉴权方式涉及的托管键：回读等于表单值，无变化返回原文，重复写入幂等", () => {
    const g = generators(20261211);
    const KINDS = [undefined, null, "", "zai", "openrouter", "anthropic", "kimi-code", "siliconflow", "claude-account"];
    const usesApiKey = (kind?: string | null) => ["anthropic", "kimi-code", "siliconflow"].includes(kind ?? "");
    for (let run = 0; run < RUNS; run += 1) {
      const data = g.settings();
      if (g.chance(0.3)) data.apiKeyHelper = g.text();
      const source = g.serialize(data);
      const before: Record<string, unknown> = JSON.parse(source);
      const envBefore = envOf(before);
      const kind = g.pick(KINDS);
      const fields: ClaudeEnvFields = {
        baseUrl: g.formValue(envBefore.ANTHROPIC_BASE_URL),
        authToken: g.formValue(envBefore.ANTHROPIC_AUTH_TOKEN),
        model: g.formValue(envBefore.ANTHROPIC_MODEL),
      };
      const form = { baseUrl: fields.baseUrl.trim(), authToken: fields.authToken.trim(), model: fields.model.trim() };
      // 各键写入后的应有值：undefined 表示该键被移除；OpenRouter 固定保留空 ANTHROPIC_API_KEY
      const wanted: Record<string, string | undefined> = {
        ANTHROPIC_BASE_URL: form.baseUrl || undefined,
        ANTHROPIC_MODEL: form.model || undefined,
        ANTHROPIC_AUTH_TOKEN: usesApiKey(kind) ? undefined : form.authToken || undefined,
        ANTHROPIC_API_KEY: kind === "openrouter" ? "" : usesApiKey(kind) ? form.authToken || undefined : undefined,
      };
      // 账号模式撤下全部认证覆盖，主会话模型仍由表单决定
      if (kind === "claude-account") {
        for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", ...ACCOUNT_KEYS]) wanted[name] = undefined;
      }
      const out = patchEnvFields(source, fields, kind);
      const after: Record<string, unknown> = JSON.parse(out);
      const label = "run " + run + " " + kind + ": " + source;
      expect(Object.fromEntries(Object.keys(wanted).map((name) => [name, envOf(after)[name]] as const)), label).toEqual(wanted);
      expectUntouched(before, after, Object.keys(wanted), kind === "claude-account" ? ["apiKeyHelper"] : [], label);
      expect(out === source || JSON.stringify(after) !== JSON.stringify(before), label).toBe(true);
      expect(patchEnvFields(out, fields, kind), label).toBe(out);
      // 账号模式只撤认证覆盖，所以地址与令牌回读为空；模型任何模式下都回读表单值
      const cleared = kind === "claude-account";
      expect(readEnvFields(out, kind), label).toEqual({ baseUrl: cleared ? "" : form.baseUrl, authToken: cleared ? "" : form.authToken, model: form.model });
    }
  });

  it("formatJsonText 不改变解析结果：已排好的原文返回，其余给出可再解析的 2 空格缩进文本，再排版一次不再变化", () => {
    const g = generators(20261212);
    for (let run = 0; run < RUNS; run += 1) {
      const data = g.value(3);
      const source = g.serialize(data);
      const canonical = JSON.stringify(data, null, 2);
      const outcome = formatJsonText(source);
      const label = "run " + run + ": " + source;
      if (source === canonical) {
        expect(outcome, label).toEqual({ status: "unchanged" });
        continue;
      }
      expect(outcome.status, label).toBe("formatted");
      if (outcome.status !== "formatted") continue;
      expect(outcome.text, label).toBe(canonical);
      expect(JSON.parse(outcome.text), label).toEqual(JSON.parse(source));
      expect(formatJsonText(outcome.text), label).toEqual({ status: "unchanged" });
    }
  });

  it("无法解析或 env 不是对象时四个补丁原样返回；排版对前者报失败、对空白全文报空文本", () => {
    const g = generators(20261213);
    const mappings = Object.fromEntries(CLAUDE_MODEL_MAPPING_KEYS.map((name) => [name, g.text()] as const)) as ClaudeModelMappings;
    const names = Object.fromEntries(CLAUDE_MODEL_DISPLAY_KEYS.map((name) => [name, g.text()] as const)) as ClaudeModelDisplayNames;
    const fields = { baseUrl: g.text(), authToken: g.text(), model: g.text() };
    for (let run = 0; run < 30; run += 1) {
      const broken = g.serialize(g.settings()) + g.pick(["x", "{", "}", ","]);
      const badEnv = g.serialize({ ...g.settings(), env: g.pick([[], "text", 7, null, true]) });
      const label = "run " + run + ": " + broken;
      for (const source of [broken, badEnv]) {
        expect(patchEnvValue(source, "ANTHROPIC_MODEL", "x", "model"), label).toBe(source);
        expect(patchModelMappings(source, mappings), label).toBe(source);
        expect(patchModelDisplayNames(source, names), label).toBe(source);
        expect(patchEnvFields(source, fields, "openrouter"), label).toBe(source);
      }
      expect(formatJsonText(broken).status, label).toBe("failed");
      expect(formatJsonText(g.pick(["", " ", "\n", "\r\n"])), label).toEqual({ status: "empty" });
    }
  });
});
