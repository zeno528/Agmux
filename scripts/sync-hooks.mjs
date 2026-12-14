#!/usr/bin/env node
// postinstall / pnpm hooks:sync。移除旧的逐次编辑扫描，保留其他工具的设置和命令。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => existsSync(path) ? readFileSync(path, "utf8") : "";
const legacy = 'cd "$(git rev-parse --show-toplevel)" && node scripts/hook-checks.mjs';

for (const file of [".codex/hooks.json", ".claude/settings.json"]) {
  const path = join(root, file);
  const config = JSON.parse(read(path) || "{}");
  const original = JSON.stringify(config);
  const groups = config.hooks?.PostToolUse;
  if (groups?.some((group) => group.hooks?.some((hook) => hook.command === legacy))) {
    config.hooks.PostToolUse = groups.flatMap((group) => {
      if (!group.hooks) return [group];
      const hooks = group.hooks.filter((handler) => handler.command !== legacy);
      if (hooks.length === group.hooks.length) return [group];
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (!config.hooks.PostToolUse.length) delete config.hooks.PostToolUse;
    if (!Object.keys(config.hooks).length) delete config.hooks;
  }
  if (file === ".claude/settings.json") {
    const { permissions } = JSON.parse(read(join(root, ".codex/claude-settings.json")));
    config.permissions ??= {};
    config.permissions.deny = [...new Set([...(config.permissions.deny ?? []), ...permissions.deny])];
  }
  if (original === JSON.stringify(config)) continue;
  if (!Object.keys(config).length) {
    unlinkSync(path);
    continue;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
}

function installGitHook() {
  if (!existsSync(join(root, ".git"))) return;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const target = normalize(git("rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit"));
  const local = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "hooks", "pre-commit");
  // 自定义路径可能由其他仓库共用。只接管本项目生成的文件，旧版按完整内容识别。
  const custom = () => console.warn(`保留自定义 Git 钩子，请在 ${target} 中调用 bash scripts/git-hooks/pre-commit`);
  if (target !== local || lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return custom();
  const current = read(target);
  const wanted = readFileSync(join(root, "scripts/git-hooks/pre-commit"), "utf8").replaceAll("\r\n", "\n");
  if (current && !current.startsWith("#!/usr/bin/env bash\n# Agmux pre-commit")) {
    const hash = createHash("sha256").update(current.replaceAll("\r\n", "\n")).digest("hex");
    if (hash !== "25a61b3411421879705f809b1895edd8f79c24e3643e02a675b328e18fe4ba65") return custom();
  }
  mkdirSync(dirname(target), { recursive: true });
  if (current !== wanted) writeFileSync(target, wanted);
  chmodSync(target, 0o755);
  console.log("Agmux pre-commit 已就绪");
}

installGitHook();
