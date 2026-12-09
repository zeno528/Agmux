import cases from "./config-patch-cases.json";
import { expect, it } from "vitest";
import { webInvoke } from "./web-mock";

const commands: Record<string, string> = {
  contextOverride: "codex_patch_chatgpt_context_config",
  systemProxy: "codex_patch_system_proxy_config",
  contextManagement: "codex_patch_context_management_config",
};

// 与 Rust（src-tauri/src/codex/config.rs）读同一份用例：这里断言的事实必须在两种实现里都成立。
it.each(cases.cases)("$name", async (entry) => {
  const patched = await webInvoke<string>(commands[entry.patch], { configText: entry.text, ...entry.args });
  const lines = patched.split(/\r?\n/).map((line) => line.trim());
  for (const line of entry.present) expect(lines).toContain(line);
  for (const line of entry.absent) expect(lines).not.toContain(line);
});
