import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliStatus } from "../types";

const { codexListMcpServers, claudeListMcpServers, claudeDesktopListProfiles, claudeListPlugins, listPluginCatalog, listPlugins, getProxyStatus, codexGetCliStatus, claudeGetCliStatus, codexCheckCliUpdate, claudeCheckCliUpdate } = vi.hoisted(() => ({
  codexListMcpServers: vi.fn(),
  claudeListMcpServers: vi.fn(),
  claudeDesktopListProfiles: vi.fn(),
  claudeListPlugins: vi.fn(),
  listPluginCatalog: vi.fn(),
  listPlugins: vi.fn(),
  getProxyStatus: vi.fn(),
  codexGetCliStatus: vi.fn(),
  claudeGetCliStatus: vi.fn(),
  codexCheckCliUpdate: vi.fn(),
  claudeCheckCliUpdate: vi.fn(),
}));
const persistedStorage = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => persistedStorage.get(key) ?? null,
  setItem: (key: string, value: string) => persistedStorage.set(key, value),
};

vi.mock("../api", () => ({ api: { codexListMcpServers, claudeListMcpServers, claudeDesktopListProfiles, claudeListPlugins, listPluginCatalog, listPlugins, getProxyStatus, codexGetCliStatus, claudeGetCliStatus, codexCheckCliUpdate, claudeCheckCliUpdate } }));

describe("managementDataCache", () => {
  beforeEach(() => {
    vi.resetModules();
    codexListMcpServers.mockReset();
    claudeListMcpServers.mockReset();
    claudeDesktopListProfiles.mockReset();
    claudeListPlugins.mockReset();
    getProxyStatus.mockReset();
    codexGetCliStatus.mockReset();
    claudeGetCliStatus.mockReset();
    codexCheckCliUpdate.mockReset();
    claudeCheckCliUpdate.mockReset();
    persistedStorage.clear();
    vi.stubGlobal("localStorage", localStorageMock);
  });

  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("Claude 插件页共用已安装与可安装目录缓存", async () => {
    const catalog = { installed: [], available: [{ pluginId: "demo@market", name: "demo", marketplaceName: "market", description: null }] };
    claudeListPlugins.mockResolvedValueOnce(catalog);
    const cache = await import("./managementDataCache");
    expect(await cache.loadClaudePlugins()).toEqual(catalog);
    expect(claudeListPlugins).toHaveBeenCalledWith(true);
    expect(await cache.loadClaudePlugins()).toEqual(catalog);
    expect(cache.getCachedClaudePlugins()).toEqual(catalog);
    expect(claudeListPlugins).toHaveBeenCalledTimes(1);
  });

  it("用户更新开关后，旧请求返回最新缓存，后续刷新仍可取新值", async () => {
    const cache = await import("./managementDataCache");
    const before = { installed: [{ id: "fixture@market", scope: "user", enabled: true, version: null, installPath: null, installedAt: null, lastUpdated: null, projectPath: null }], available: [] };
    const after = { ...before, installed: [{ ...before.installed[0], enabled: false }] };
    let finish!: (items: typeof before) => void;
    claudeListPlugins.mockReturnValueOnce(new Promise<typeof before>((resolve) => { finish = resolve; }));
    cache.setClaudePluginsCache(before);
    const pending = cache.loadClaudePlugins(true);
    cache.setClaudePluginsCache(after);
    finish(before);
    expect(await pending).toEqual(after);
    expect(cache.getCachedClaudePlugins()).toEqual(after);
    expect(JSON.parse(persistedStorage.get("agmux.claude-plugin-catalog-cache-v1")!)).toEqual(after.installed);
    claudeListPlugins.mockResolvedValueOnce(before);
    expect(await cache.loadClaudePlugins(true)).toEqual(before);
  });

  it("两端 MCP 差异角标独立更新和恢复，不互相覆盖", async () => {
    const cache = await import("./managementDataCache");
    cache.setMcpDiffBadge({ count: 7, error: false });
    cache.setMcpDiffBadge({ count: 8, error: false }, "claude");
    expect(cache.getMcpDiffBadge()).toEqual({ count: 7, error: false });
    expect(cache.getMcpDiffBadge("claude")).toEqual({ count: 8, error: false });
    cache.setMcpDiffBadge({ count: 0, error: false });
    vi.resetModules();
    const restored = await import("./managementDataCache");
    expect(restored.getMcpDiffBadge()).toEqual({ count: 0, error: false });
    expect(restored.getMcpDiffBadge("claude")).toEqual({ count: 8, error: false });
  });

  it("代理状态刷新时保留缓存并合并请求，失败缓存能在下一次刷新自愈", async () => {
    const cache = await import("./managementDataCache");
    getProxyStatus.mockResolvedValueOnce({ proxy: "http://proxy.invalid:8080/", tunnels: [] });
    await cache.loadProxyStatus();
    expect(cache.getCachedProxyStatus()).toEqual({ proxy: "http://proxy.invalid:8080/", tunnels: [], error: false });
    let fail: (error: Error) => void = () => undefined;
    getProxyStatus.mockReturnValueOnce(new Promise<never>((_, reject) => { fail = reject; }));
    const refresh = cache.loadProxyStatus(true);
    expect(cache.loadProxyStatus(true)).toBe(refresh);
    expect(cache.getCachedProxyStatus()).toEqual({ proxy: "http://proxy.invalid:8080/", tunnels: [], error: false });
    fail(new Error("fixture failure"));
    expect(await refresh).toEqual({ proxy: null, tunnels: [], error: true });
    expect(cache.getCachedProxyStatus()).toEqual({ proxy: null, tunnels: [], error: true });
    expect(getProxyStatus).toHaveBeenCalledTimes(2);
    getProxyStatus.mockResolvedValueOnce({ proxy: null, tunnels: ["Clash"] });
    await cache.loadProxyStatus(true);
    expect(cache.getCachedProxyStatus()).toEqual({ proxy: null, tunnels: ["Clash"], error: false });
  });

  it("CLI 状态缓存跨重启持久化，恢复时 busy 归零，形状损坏视为不存在", async () => {
    const status: CliStatus = { installation: "native", source: null, version: "1.2.3", path: "/fixture/bin/cli", other_paths: [], platform: "windows-x86_64", network: "direct", proxy: null, busy: true };
    const cache = await import("./managementDataCache");
    expect(cache.getCachedCliStatus("codex")).toBeNull();
    cache.setCliStatusCache("codex", status);
    expect(persistedStorage.get("agmux.codex-cli-status-v1")).toContain("native");

    // 模拟重启：新模块实例从 localStorage 恢复，进行中任务不跨会话，busy 归零
    vi.resetModules();
    const restored = await import("./managementDataCache");
    expect(restored.getCachedCliStatus("codex")).toEqual({ ...status, busy: false });

    // 损坏 JSON / 缺字段：只影响首开直出，进页静默刷新会纠正
    persistedStorage.set("agmux.claude-cli-status-v1", "{broken");
    vi.resetModules();
    const broken = await import("./managementDataCache");
    expect(broken.getCachedCliStatus("claude")).toBeNull();
    persistedStorage.set("agmux.claude-cli-status-v1", JSON.stringify({ installation: 5 }));
    vi.resetModules();
    const invalid = await import("./managementDataCache");
    expect(invalid.getCachedCliStatus("claude")).toBeNull();
  });

  it("代理状态跨页面刷新持久化，形状损坏视为不存在", async () => {
    getProxyStatus.mockResolvedValueOnce({ proxy: null, tunnels: ["Clash"] });
    const cache = await import("./managementDataCache");
    await cache.loadProxyStatus();
    expect(cache.getCachedProxyStatus()).toEqual({ proxy: null, tunnels: ["Clash"], error: false });

    // 模拟 F5：新模块实例从 localStorage 恢复，首帧直出上次检测结果不闪兜底文案
    vi.resetModules();
    const restored = await import("./managementDataCache");
    expect(restored.getCachedProxyStatus()).toEqual({ proxy: null, tunnels: ["Clash"], error: false });

    // 缺 error 字段：整份弃用，进页静默刷新会纠正
    persistedStorage.set("agmux.proxy-status-v1", JSON.stringify({ proxy: "http://x.invalid" }));
    vi.resetModules();
    const invalid = await import("./managementDataCache");
    expect(invalid.getCachedProxyStatus()).toBeNull();
  });

  it.each([
    { proxy: null, error: false },
    { proxy: null, tunnels: [123], error: false },
  ])("旧代理状态或损坏的隧道缓存不冒充最新检测结果：%j", async (stored) => {
    persistedStorage.set("agmux.proxy-status-v1", JSON.stringify(stored));
    const cache = await import("./managementDataCache");
    expect(cache.getCachedProxyStatus()).toBeNull();
    getProxyStatus.mockResolvedValueOnce({ proxy: null, tunnels: ["Clash"] });
    await cache.loadProxyStatus(true);
    expect(cache.getCachedProxyStatus()).toEqual({ proxy: null, tunnels: ["Clash"], error: false });
  });

  it("CLI 首轮在 1 秒后检查两端，取消调度会清理定时器", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const status = { installation: "native", version: "1.0.0" };
    const update = { status, latest_version: "2.0.0", channel: "latest", available: true };
    codexGetCliStatus.mockResolvedValue(status);
    claudeGetCliStatus.mockResolvedValue(status);
    codexCheckCliUpdate.mockResolvedValue(update);
    claudeCheckCliUpdate.mockResolvedValue(update);
    const cache = await import("./managementDataCache");

    const cancelFirstSchedule = cache.armCliUpdateTicker();
    cancelFirstSchedule();
    const stop = cache.armCliUpdateTicker();
    await vi.advanceTimersByTimeAsync(999);
    expect(codexGetCliStatus).not.toHaveBeenCalled();
    expect(claudeGetCliStatus).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(codexGetCliStatus).toHaveBeenCalledOnce();
    expect(claudeGetCliStatus).toHaveBeenCalledOnce();
    expect(codexCheckCliUpdate).toHaveBeenCalledOnce();
    expect(claudeCheckCliUpdate).toHaveBeenCalledOnce();
    expect(cache.getCachedCliUpdate("codex")?.latest_version).toBe("2.0.0");
    expect(cache.getCachedCliUpdate("claude")?.latest_version).toBe("2.0.0");

    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("CLI 更新提示跨重启保留，冷却只在本次运行生效，静默失败保留旧结果", async () => {
    claudeCheckCliUpdate.mockResolvedValueOnce({ status: {}, latest_version: "2.0.0", channel: "latest", available: true });
    const cache = await import("./managementDataCache");
    await cache.runCliUpdateCheckQuietly("claude");
    expect(cache.getCachedCliUpdate("claude")).toEqual({ available: true, latest_version: "2.0.0", channel: "latest" });
    expect(cache.cliUpdateCheckStale("claude")).toBe(false);

    // 模拟重启：新模块实例从 localStorage 恢复，胶囊不用等新一轮检查
    vi.resetModules();
    const restored = await import("./managementDataCache");
    expect(restored.getCachedCliUpdate("claude")).toEqual({ available: true, latest_version: "2.0.0", channel: "latest" });
    expect(restored.cliUpdateCheckStale("claude")).toBe(true);

    // 静默失败：冷却推进、旧结果保留、不抛错
    claudeCheckCliUpdate.mockRejectedValueOnce(new Error("fixture"));
    await restored.runCliUpdateCheckQuietly("claude");
    expect(restored.getCachedCliUpdate("claude")).toEqual({ available: true, latest_version: "2.0.0", channel: "latest" });
    expect(restored.cliUpdateCheckStale("claude")).toBe(false);

    // 冷却过期后才再次放行
    vi.useFakeTimers();
    vi.advanceTimersByTime(6 * 60 * 60 * 1000 + 1);
    expect(restored.cliUpdateCheckStale("claude")).toBe(true);
  });

  it("无更新结果只在当前会话确认对应版本", async () => {
    claudeCheckCliUpdate.mockResolvedValueOnce({ status: { version: "2.0.0" }, latest_version: "2.0.0", channel: "latest", available: false });
    const cache = await import("./managementDataCache");
    await cache.runCliUpdateCheckQuietly("claude");
    expect(cache.getCachedCliUpdate("claude")).toBeNull();
    expect(cache.getConfirmedCliVersion("claude")).toBe("2.0.0");
    expect(cache.cliUpdateCheckStale("claude")).toBe(false);

    vi.resetModules();
    const restored = await import("./managementDataCache");
    expect(restored.getCachedCliUpdate("claude")).toBeNull();
    expect(restored.getConfirmedCliVersion("claude")).toBeNull();
    expect(restored.cliUpdateCheckStale("claude")).toBe(true);
  });

  it("恢复前发生的静默失败也保留持久化的旧升级结果", async () => {
    // 重启后未读过缓存就遇静默失败（离线）：冷却推进，旧结果不能被清成 null
    persistedStorage.set("agmux.codex-cli-update-v1", JSON.stringify({
      checked_at: Date.now() - 7 * 60 * 60 * 1000,
      update: { available: true, latest_version: "2.0.0", channel: "latest" },
    }));
    codexCheckCliUpdate.mockRejectedValueOnce(new Error("fixture"));
    const cache = await import("./managementDataCache");
    await cache.runCliUpdateCheckQuietly("codex");
    expect(cache.getCachedCliUpdate("codex")).toEqual({ available: true, latest_version: "2.0.0", channel: "latest" });
    expect(cache.cliUpdateCheckStale("codex")).toBe(false);
  });

  it("reuses the cached MCP list and keeps client lists separate", async () => {
    const servers = [{ name: "github", command: "github-mcp-server", args: [], env: {}, enabled: null }];
    codexListMcpServers.mockResolvedValue(servers);
    const claudeServers = [{ ...servers[0], command: "claude-github-mcp-server" }];
    claudeListMcpServers.mockResolvedValue(claudeServers);
    const cache = await import("./managementDataCache");

    expect(cache.getCachedMcpServers()).toBeNull();
    await cache.loadMcpServers();
    await cache.loadMcpServers();
    await cache.loadClaudeMcpServers();

    expect(cache.getCachedMcpServers()).toEqual(servers);
    expect(cache.getCachedClaudeMcpServers()).toEqual(claudeServers);
    expect(codexListMcpServers).toHaveBeenCalledTimes(1);
  });

  it("桌面端列表复用管理缓存，进页刷新单飞且不在模块初始化时请求", async () => {
    const cache = await import("./managementDataCache");
    expect(claudeDesktopListProfiles).not.toHaveBeenCalled();
    expect(cache.getCachedClaudeDesktopProfiles()).toBeNull();
    const profiles = [{ id: "desktop-fixture", name: "Fixture", has_key: true }];
    claudeDesktopListProfiles.mockResolvedValueOnce(profiles);
    const pending = cache.loadClaudeDesktopProfiles(true);
    expect(cache.loadClaudeDesktopProfiles(true)).toBe(pending);
    await pending;
    expect(cache.getCachedClaudeDesktopProfiles()).toEqual(profiles);
    expect(claudeDesktopListProfiles).toHaveBeenCalledTimes(1);
    expect(JSON.parse(persistedStorage.get("agmux.claude-desktop-profiles-cache-v2")!)).toEqual(profiles);
  });

  it("shares MCP probe and tool results only for the same configuration", async () => {
    const cache = await import("./managementDataCache");
    const result = {
      ok: true,
      latency_ms: 1,
      status: 200,
      protocol_version: "2025-03-26",
      server_info: { name: "github", version: "1.0.0" },
      tools: [{ name: "search", title: null, description: null, input_schema: {} }],
      tools_truncated: false,
      error: null,
      tools_error: null,
    };

    cache.setCachedMcpProbe("github", { fingerprint: "v1", result, toolsLoaded: true });

    expect(cache.getCachedMcpProbe("github", "v1")?.toolsLoaded).toBe(true);
    expect(cache.getCachedMcpProbe("github", "v2")).toBeNull();
  });

  it("keeps Codex and Claude probe results separate for same-named servers", async () => {
    const cache = await import("./managementDataCache");
    const result = {
      ok: true,
      latency_ms: 1,
      status: 200,
      protocol_version: "2025-03-26",
      server_info: { name: "github", version: "1.0.0" },
      tools: [],
      tools_truncated: false,
      error: null,
      tools_error: null,
    };

    cache.setCachedMcpProbe("github", { fingerprint: "codex", result, toolsLoaded: false });
    cache.setCachedMcpProbe("github", { fingerprint: "claude", result, toolsLoaded: false }, "claude");

    expect(cache.getCachedMcpProbe("github", "codex")?.fingerprint).toBe("codex");
    expect(cache.getCachedMcpProbe("github", "claude", "claude")?.fingerprint).toBe("claude");
  });

  it("persists only MCP tool names and restores them after a reload", async () => {
    const cache = await import("./managementDataCache");
    const result = {
      ok: true,
      latency_ms: 1,
      status: 200,
      protocol_version: "2025-03-26",
      server_info: { name: "github", version: "1.0.0" },
      tools: [{ name: "search", title: "Search", description: "large detail", input_schema: { query: "string" } }],
      tools_truncated: false,
      error: null,
      tools_error: null,
    };

    cache.setCachedMcpProbe("github", { fingerprint: "v1", result, toolsLoaded: true });
    expect(JSON.parse(persistedStorage.get("agmux.mcp-probe-cache") ?? "{}").github.result.tools).toEqual(["search"]);

    vi.resetModules();
    const reloaded = await import("./managementDataCache");
    expect(reloaded.getCachedMcpProbe("github", "v1")?.result.tools.map((tool) => tool.name)).toEqual(["search"]);
  });
});

describe("Codex account plugin catalog cache", () => {
  beforeEach(() => {
    vi.resetModules();
    listPluginCatalog.mockReset();
    persistedStorage.clear();
    vi.stubGlobal("localStorage", localStorageMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  const plugin = (name: string) => ({
    plugin_id: `${name}@fixture`,
    name,
    version: "1.0.0",
    installed: false,
    auth_policy: "ON_USE",
    source: null,
    display_name: null,
    description: null,
  });

  it("caches the account directory and deduplicates requests", async () => {
    const catalog = [plugin("a")];
    listPluginCatalog.mockResolvedValue(catalog);
    const cache = await import("./managementDataCache");

    expect(cache.getCachedPluginCatalog()).toBeNull();
    const request = cache.loadPluginCatalog(true);
    expect(cache.loadPluginCatalog(true)).toBe(request);
    expect(await request).toEqual(catalog);
    expect(cache.getCachedPluginCatalog()).toEqual(catalog);
    await cache.loadPluginCatalog();
    expect(listPluginCatalog).toHaveBeenCalledTimes(1);
  });

  it("persists the catalog and restores it after a reload so the board renders without a loading flash", async () => {
    const catalog = [plugin("a")];
    listPluginCatalog.mockResolvedValue(catalog);
    const cache = await import("./managementDataCache");
    await cache.loadPluginCatalog();
    expect(persistedStorage.get("agmux.plugin-catalog-cache-v1")).toContain("plugin_id");

    vi.resetModules();
    const reloaded = await import("./managementDataCache");
    expect(reloaded.getCachedPluginCatalog()).toEqual(catalog); // 缓存命中即直出，进页不闪「正在加载」
    await expect(reloaded.loadPluginCatalog()).resolves.toEqual(catalog);
    expect(listPluginCatalog).toHaveBeenCalledTimes(1); // 只有首次加载发过请求，重载命中持久化缓存
  });

  it("keeps the complete catalog in memory but restores only the first batch after reload", async () => {
    const catalog = [
      ...Array.from({ length: 50 }, (_, index) => ({ ...plugin(`installed-${index}`), installed: true })),
      ...Array.from({ length: 100 }, (_, index) => plugin(`item-${index}`)),
    ];
    listPluginCatalog.mockResolvedValueOnce(catalog);
    const cache = await import("./managementDataCache");
    await cache.loadPluginCatalog();
    expect(cache.getCachedPluginCatalog()).toEqual(catalog);
    vi.resetModules();
    const reloaded = await import("./managementDataCache");
    expect(reloaded.getCachedPluginCatalog()).toEqual(catalog.slice(50, 90));
    listPluginCatalog.mockResolvedValueOnce(catalog);
    expect(await reloaded.loadPluginCatalog(true)).toEqual(catalog);
  });

  it("does not restore a legacy envelope snapshot so a wrong board state never flashes", async () => {
    persistedStorage.set("agmux.plugin-catalog-cache-v1", JSON.stringify({ at: Date.now(), items: [plugin("old")] }));
    listPluginCatalog.mockResolvedValue([plugin("fresh")]);
    const cache = await import("./managementDataCache");

    expect(cache.getCachedPluginCatalog()).toBeNull(); // 旧版 { at, items } 信封不是当前格式，按无效缓存丢弃且不抛错
    await expect(cache.loadPluginCatalog()).resolves.toEqual([plugin("fresh")]);
  });

  it("does not restore the obsolete local marketplace snapshot after a reload", async () => {
    persistedStorage.set("agmux.marketplace-plugins-cache-v1", JSON.stringify({"old-market":[plugin("old")]}));
    listPluginCatalog.mockResolvedValue([plugin("remote")]);
    const cache = await import("./managementDataCache");
    expect(cache.getCachedPluginCatalog()).toBeNull();
    await expect(cache.loadPluginCatalog()).resolves.toEqual([plugin("remote")]);
  });

  it("lazily sweeps legacy plugin icon and catalog keys when a persisted cache is first read", async () => {
    // 完整 localStorage 协议（length/key/removeItem），模拟历史上图标键挤爆配额的现场
    persistedStorage.set("agmux.plugin-icon-v1:https://fixture/icon.png", "\"data:image/png;base64,fixture\"");
    persistedStorage.set("agmux.marketplace-plugins-cache-v1", "{}");
    persistedStorage.set("agmux.plugins-cache-v1", "[]");
    persistedStorage.set("agmux.plugins-cache-v2", JSON.stringify([plugin("kept")]));
    persistedStorage.set("agmux.proxy-status-v1", JSON.stringify({ proxy: null, error: false }));
    persistedStorage.set("agmux.plugin-catalog-cache-v1", JSON.stringify([plugin("kept")]));
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => persistedStorage.get(key) ?? null,
      setItem: (key: string, value: string) => persistedStorage.set(key, value),
      removeItem: (key: string) => persistedStorage.delete(key),
      get length() { return persistedStorage.size; },
      key: (index: number) => [...persistedStorage.keys()][index] ?? null,
    });
    const cache = await import("./managementDataCache");

    expect(cache.getCachedPluginCatalog()).toEqual([plugin("kept")]); // 清理不影响现役键照常直出
    expect(persistedStorage.has("agmux.plugin-icon-v1:https://fixture/icon.png")).toBe(false);
    expect(persistedStorage.has("agmux.marketplace-plugins-cache-v1")).toBe(false);
    expect(persistedStorage.has("agmux.plugins-cache-v1")).toBe(false);
    expect(persistedStorage.has("agmux.plugins-cache-v2")).toBe(true);
    expect(persistedStorage.has("agmux.proxy-status-v1")).toBe(true);
  });

  it("keeps a verified mutation when an older directory request finishes", async () => {
    let complete!: (items: ReturnType<typeof plugin>[]) => void;
    listPluginCatalog.mockReturnValue(new Promise((resolve) => { complete = resolve; }));
    const cache = await import("./managementDataCache");
    const request = cache.loadPluginCatalog();
    const updated = [{...plugin("a"), installed:true}];
    cache.setCachedPluginCatalog(updated);
    complete([plugin("a")]);
    await expect(request).resolves.toEqual(updated);
  });

  it("clears the in-flight request on failure so the next entry can retry", async () => {
    listPluginCatalog.mockRejectedValueOnce(new Error("directory failed"));
    const cache = await import("./managementDataCache");

    await expect(cache.loadPluginCatalog()).rejects.toThrow("directory failed");
    expect(cache.getCachedPluginCatalog()).toBeNull();

    listPluginCatalog.mockResolvedValueOnce([]);
    await expect(cache.loadPluginCatalog()).resolves.toEqual([]);
  });
});

describe("list cache persistence", () => {
  beforeEach(() => {
    vi.resetModules();
    listPlugins.mockReset();
    persistedStorage.clear();
    vi.stubGlobal("localStorage", localStorageMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  const plugin = { name: "ponytail", version: "1.0.0", enabled: true };

  it("persists the plugins cache and restores it after a module reload", async () => {
    listPlugins.mockResolvedValue([plugin]);
    const cache = await import("./managementDataCache");
    await cache.loadPlugins();
    expect(persistedStorage.get("agmux.plugins-cache-v2")).toContain("ponytail");

    vi.resetModules();
    const reloaded = await import("./managementDataCache");
    await expect(reloaded.loadPlugins()).resolves.toEqual([plugin]);
    expect(listPlugins).toHaveBeenCalledTimes(1); // 重载后命中持久化缓存，不再发请求
  });

  it("ignores corrupt persisted caches and falls back to a fresh load", async () => {
    persistedStorage.set("agmux.plugins-cache-v2", "{not-json");
    const cache = await import("./managementDataCache");
    listPlugins.mockResolvedValue([plugin]);

    await expect(cache.loadPlugins()).resolves.toEqual([plugin]);
    expect(listPlugins).toHaveBeenCalledTimes(1);
  });

  it("rejects persisted snapshots whose entries lack a string name", async () => {
    persistedStorage.set("agmux.plugins-cache-v2", JSON.stringify([{ version: "1.0.0" }]));
    const cache = await import("./managementDataCache");
    listPlugins.mockResolvedValue([plugin]);

    await expect(cache.loadPlugins()).resolves.toEqual([plugin]);
    expect(listPlugins).toHaveBeenCalledTimes(1);
  });

  it("keeps stale cache readable while a forced refresh is in flight", async () => {
    listPlugins.mockResolvedValueOnce([plugin]);
    const cache = await import("./managementDataCache");
    await cache.loadPlugins();

    // 强刷挂起（模拟慢扫盘）：期间普通读取必须直出旧缓存，不能转圈等请求
    listPlugins.mockReturnValueOnce(new Promise(() => {}));
    void cache.loadPlugins(true);
    await expect(cache.loadPlugins()).resolves.toEqual([plugin]);
    expect(cache.getCachedPlugins()).toEqual([plugin]);
  });

  it("keeps an installed snapshot older than a day available after reload", async () => {
    vi.useFakeTimers();
    listPlugins.mockResolvedValue([plugin]);
    const cache = await import("./managementDataCache");
    await cache.loadPlugins();
    vi.setSystemTime(Date.now() + 48 * 60 * 60 * 1000);

    vi.resetModules();
    const reloaded = await import("./managementDataCache");
    expect(reloaded.getCachedPlugins()).toEqual([plugin]); // 缓存永不过期：两天前落盘的快照照常直出
  });

  it("loads Claude installed plugins without fetching the available directory", async () => {
    claudeListPlugins.mockResolvedValue({ installed: [{ id: "fixture@market", enabled: true }], available: [] });
    const cache = await import("./managementDataCache");
    await cache.loadClaudePlugins(true, false);
    expect(claudeListPlugins).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("restores installed plugins from the previous combined Claude snapshot", async () => {
    const installed = [{ id: "fixture@market", enabled: true }];
    persistedStorage.set("agmux.claude-plugin-catalog-cache-v1", JSON.stringify({ installed, available: [] }));
    const cache = await import("./managementDataCache");
    expect(cache.getCachedClaudePlugins()?.installed).toEqual(installed);
  });

  it("persists installed plugins before bounded catalogs and survives a reload during refresh", async () => {
    vi.stubGlobal("localStorage", {
      ...localStorageMock,
      get length() { return persistedStorage.size; },
      key: (index: number) => [...persistedStorage.keys()][index] ?? null,
      removeItem: (key: string) => persistedStorage.delete(key),
      setItem: (key: string, value: string) => {
        const size = [...persistedStorage].reduce((sum, [storedKey, text]) => sum + (storedKey === key ? 0 : text.length), 0) + value.length;
        if (size > 12000) throw new DOMException("full", "QuotaExceededError");
        persistedStorage.set(key, value);
      },
    });
    const inventory = {
      installed: [{ id: "fixture@market", scope: "user", enabled: true, version: null, installPath: null, installedAt: null, lastUpdated: null, projectPath: null }],
      available: Array.from({ length: 100 }, (_, index) => ({ pluginId: `item-${index}@market`, name: `item-${index}`, marketplaceName: "market", description: "x".repeat(2000) })),
    };
    claudeListPlugins.mockResolvedValueOnce(inventory);
    const cache = await import("./managementDataCache");
    expect(await cache.loadClaudePlugins(true)).toEqual(inventory);
    expect(cache.getCachedClaudePlugins()).toEqual(inventory);
    const storedAvailable = JSON.parse(persistedStorage.get("agmux.claude-plugin-available-cache-v1")!);
    expect(storedAvailable.length).toBeGreaterThan(0);
    expect(storedAvailable.length).toBeLessThanOrEqual(40);
    listPlugins.mockResolvedValueOnce([{ ...plugin, description: "x".repeat(8000) }]);
    await cache.loadPlugins(true);
    claudeListPlugins.mockReturnValueOnce(new Promise(() => {}));
    void cache.loadClaudePlugins(true);

    vi.resetModules();
    const reloaded = await import("./managementDataCache");
    expect(reloaded.getCachedPlugins()).toMatchObject([{ name: "ponytail" }]);
    expect(reloaded.getCachedClaudePlugins()?.installed).toEqual(inventory.installed);
    expect(reloaded.getCachedClaudePlugins()?.available.length ?? 0).toBeLessThanOrEqual(40);
  });

  it("shares the in-flight request between a cold load and a forced refresh", async () => {
    listPlugins.mockReturnValueOnce(new Promise(() => {}));
    const cache = await import("./managementDataCache");

    const cold = cache.loadPlugins();
    expect(cache.loadPlugins(true)).toBe(cold);
    expect(listPlugins).toHaveBeenCalledTimes(1);
  });
});
