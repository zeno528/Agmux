import type { CodexAppSummary, PluginSummary } from "../../types";

/** 同一服务优先复用官方插件图标，避免应用目录的图片地址失效或缺省。 */
export function resolveAppIcon(
  app: Pick<CodexAppSummary, "name" | "icon_path">,
  plugins: readonly Pick<PluginSummary, "name" | "display_name" | "origin" | "icon_path">[],
): string | null {
  const name = app.name.trim().toLowerCase();
  return plugins.find((plugin) => plugin.origin === "official" && plugin.icon_path
    && [plugin.name, plugin.display_name].some((label) => label?.trim().toLowerCase() === name))?.icon_path
    ?? app.icon_path;
}

/// 插件排序分层：第三方市场（用户添加）→ 内置 runtime 市场 → 官方 curated 市场。组内按名称。
function pluginTier(plugin: PluginSummary): number {
  if (plugin.origin !== "official") return 0;
  return plugin.marketplace?.includes("curated") ? 2 : 1;
}

export function comparePlugins(left: PluginSummary, right: PluginSummary): number {
  return pluginTier(left) - pluginTier(right) || left.name.localeCompare(right.name);
}

/// 插件搜索：仅匹配插件名（忽略大小写子串），不搜显示名与描述。
export function matchesQuery(plugin: { name: string }, query: string): boolean {
  return plugin.name.toLowerCase().includes(query.trim().toLowerCase());
}
