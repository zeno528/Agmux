import cases from "./config-patch-cases.json";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { webInvoke } from "./web-mock";

const commands: Record<string, string> = {
  contextOverride: "codex_patch_chatgpt_context_config",
  systemProxy: "codex_patch_system_proxy_config",
  contextManagement: "codex_patch_context_management_config",
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function patch(entry: { patch: string; text: string; args: object }) {
  const pending = webInvoke<string>(commands[entry.patch], { configText: entry.text, ...entry.args });
  vi.runAllTimers();
  return pending;
}

// 与 Rust（src-tauri/src/codex/config.rs）读同一份用例：这里断言的事实必须在两种实现里都成立。
it.each(cases.cases)("$name", async (entry) => {
  const patched = await patch(entry);
  const lines = patched.split(/\r?\n/).map((line) => line.trim());
  for (const line of entry.present) expect(lines).toContain(line);
  for (const line of entry.absent) expect(lines).not.toContain(line);
});

it.each(cases.knownDivergences)("已知差异 $note", async ({ examples }) => {
  for (const entry of examples) {
    const lines = (await patch(entry)).split(/\r?\n/).filter((line) => line.trim());
    expect(lines, entry.text).toEqual(entry.web);
    expect(lines, "两端已一致，请移入共用用例").not.toEqual(entry.rust);
  }
});
