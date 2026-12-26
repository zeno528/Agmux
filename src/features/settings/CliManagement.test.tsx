import { renderToStaticMarkup } from "react-dom/server";
import { Children, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createInstance, type TFunction } from "i18next";
import enSettings from "../../i18n/locales/en-US/settings";
import zhSettings from "../../i18n/locales/zh-CN/settings";
import type { CliFailure, CliStatus } from "../../types";
import AgentToolsView from "./AgentToolsView";
import { CliCard, useCliManagement } from "./CliManagement";
import { AppDialog } from "../../components/AppDialog";
import { CliUpgradePill, cliFailureMessage } from "../../components/CliUpgradePill";

const hooks = vi.hoisted(() => ({
  cells: [] as unknown[], effects: [] as (() => void | (() => void))[], index: 0, t: null as TFunction<"settings"> | null,
  error: vi.fn(), info: vi.fn(), success: vi.fn(), command: vi.fn(), confirm: vi.fn(),
  cached: vi.fn((): import("../../types").CliStatus | null => null), cacheSet: vi.fn(),
  cachedUpdate: vi.fn((): { latest_version: string; channel: string; available: boolean } | null => null),
  serviceCheck: vi.fn(), touch: vi.fn(), cacheUpdate: vi.fn(),
  openUrl: vi.fn(), desktopStatus: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const index = hooks.index++;
    const previous = hooks.cells[index] as unknown[] | undefined;
    hooks.cells[index] = deps;
    hooks.effects.push(!previous || deps.some((dep, i) => !Object.is(dep, previous[i])) ? effect : () => undefined);
  },
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    hooks.cells[index] ??= { current: initial };
    return hooks.cells[index];
  },
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.cells)) hooks.cells[index] = initial;
    return [hooks.cells[index], (value: unknown) => { hooks.cells[index] = value; }];
  },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: hooks.t ?? ((key: string, options?: { version?: string }) => `${key}${options?.version ?? ""}`) }) }));
vi.mock("../../app/Feedback", () => ({ useFeedback: () => ({ error: hooks.error, info: hooks.info, success: hooks.success, confirm: hooks.confirm }) }));
vi.mock("../../app/managementDataCache", () => ({ getCachedCliStatus: hooks.cached, getCachedCliUpdate: hooks.cachedUpdate, getConfirmedCliVersion: () => null, subscribeCliUpdate: () => () => undefined, setCliStatusCache: hooks.cacheSet, runCliUpdateCheck: hooks.serviceCheck, touchCliUpdateCheckedAt: hooks.touch, clearCachedCliUpdate: hooks.cacheUpdate }));
vi.mock("../../api", () => ({ api: {
  codexGetCliStatus: hooks.command, codexCheckCliUpdate: hooks.command, codexInstallCli: hooks.command, codexUpdateCli: hooks.command,
  claudeGetCliStatus: hooks.command, claudeCheckCliUpdate: hooks.command, claudeInstallCli: hooks.command, claudeUpdateCli: hooks.command,
  openUrl: hooks.openUrl,
  claudeDesktopGetStatus: hooks.desktopStatus,
} }));
beforeEach(() => {
  hooks.cells.length = 0;
  hooks.effects.length = 0;
  hooks.index = 0;
  hooks.t = null;
  hooks.command.mockReset();
  hooks.error.mockClear();
  hooks.info.mockClear();
  hooks.success.mockClear();
  hooks.confirm.mockReset().mockResolvedValue(true);
  hooks.cached.mockClear().mockReturnValue(null);
  hooks.cachedUpdate.mockClear().mockReturnValue(null);
  hooks.cacheSet.mockClear().mockImplementation((_client, next) => hooks.cached.mockReturnValue(next));
  hooks.serviceCheck.mockReset();
  hooks.touch.mockClear();
  hooks.cacheUpdate.mockClear();
  hooks.openUrl.mockClear();
  hooks.desktopStatus.mockReset();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function TestAgentTools(props: Omit<ComponentProps<typeof AgentToolsView>, "codexCli" | "claudeCli">) {
  const codexCli = useCliManagement("codex", props.active);
  const claudeCli = useCliManagement("claude", props.active);
  return <AgentToolsView {...props} codexCli={codexCli} claudeCli={claudeCli} />;
}

it("三个客户端依次显示，侧栏开关只有悬停提示，独立 Codex CLI 可安装", () => {
  hooks.cached.mockReturnValueOnce({ ...status, installation: "missing", version: null, path: null, embedded_paths: ["/fixture/desktop"] }).mockReturnValueOnce(status);
  const html = renderToStaticMarkup(<TestAgentTools active={false} desktopInstalled hiddenClients={new Set(["claudeDesktopProfiles"])} onClientVisibilityChange={vi.fn()} />);
  expect(html.match(/role="switch" aria-checked="true"/g)).toHaveLength(2);
  expect(html.match(/role="switch" aria-checked="false"/g)).toHaveLength(1);
  expect(html.match(/title="cli\.showInSidebar"/g)).toHaveLength(3);
  expect(html).not.toContain(">cli.showInSidebar<");
  const [codex, claude, desktop] = html.match(/<article\b.*?<\/article>/g) ?? [];
  expect(codex).toContain(">Codex CLI</h3>");
  expect(codex).toContain(">cli.install</button>");
  expect(codex).not.toContain("cli.standaloneMissing");
  expect(claude).toContain(">Claude Code</h3>");
  expect(claude).toContain(">cli.checkUpdate</button>");
  expect(desktop).toContain(">nav.groupClaudeDesktop</h3>");
  expect(desktop).not.toContain(">cli.install</button>");
});

it("只在 Agent 工具打开时读取已安装的 Claude Desktop 版本", async () => {
  hooks.desktopStatus.mockResolvedValue({ version: "5.11.2" });
  const render = (active: boolean) => {
    hooks.index = 0;
    hooks.effects.length = 0;
    return renderToStaticMarkup(<TestAgentTools active={active} desktopInstalled hiddenClients={new Set()} onClientVisibilityChange={vi.fn()} />);
  };
  render(false);
  hooks.effects[hooks.effects.length - 1]?.();
  expect(hooks.desktopStatus).not.toHaveBeenCalled();
  render(true);
  hooks.effects[hooks.effects.length - 1]?.();
  await flush();
  expect(render(true)).toContain("5.11.2");
  expect(hooks.desktopStatus).toHaveBeenCalledOnce();
});

const status: CliStatus = {
  installation: "native", source: null, version: "1.2.3", path: "/fixture/bin/cli", other_paths: [],
  platform: "darwin-arm64", network: "direct", proxy: null, busy: false,
};
const management = {
  active: true, status, busy: false, operation: null, update: null, confirmedVersion: null, flash: false,
  refresh: vi.fn(), check: vi.fn(), run: vi.fn(),
};
// 清空全部微任务：effect 里检测 → 静默更新检查是链式异步，单次微任务等不完。
const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

it.each(["codex", "claude"] as const)("%s 其他页面升级成功后直接采用共享结果，不再探测 CLI", (client) => {
  hooks.cached.mockReturnValue({ ...status, busy: true });
  expect(useCliManagement(client, true).status?.busy).toBe(true);
  hooks.index = 0;
  const upgraded = { ...status, version: "1.2.4" };
  hooks.cached.mockReturnValue(upgraded);
  expect(useCliManagement(client, true).status).toBe(upgraded);
  expect(hooks.command).not.toHaveBeenCalled();
});

it.each(["codex", "claude"] as const)("%s 首页任务结束后恢复 Agent 页状态", async (client) => {
  vi.useFakeTimers();
  hooks.cached.mockReturnValue(status);
  hooks.command.mockResolvedValueOnce({ ...status, busy: true }).mockResolvedValueOnce(status);
  const render = () => { hooks.index = 0; hooks.effects.length = 0; return useCliManagement(client, true); };
  render();
  hooks.effects[hooks.effects.length - 1](); // 进页检测读到首页任务仍在执行。
  await vi.advanceTimersByTimeAsync(0);
  const working = render();
  expect(working.status?.busy).toBe(true);
  expect(hooks.serviceCheck).not.toHaveBeenCalled();
  const stop = hooks.effects[0](); // 跟踪外部任务。
  await vi.advanceTimersByTimeAsync(2000);
  const settled = render();
  expect(settled.status).toEqual(status);
  expect(actionButton(CliCard({ client, management: settled })).disabled).toBe(false);
  if (stop) stop();
  expect(hooks.effects[0]()).toBeUndefined(); // 任务结束后不再轮询。
});

it.each(["codex", "claude"] as const)("%s 静默和主动检查共用按钮检查中状态，结束后恢复", async (client) => {
  const checked = { status, latest_version: "1.2.3", channel: "latest", available: false };
  hooks.cached.mockReturnValue(status);
  hooks.cachedUpdate.mockReturnValue({ latest_version: "1.2.4", channel: "latest", available: true });
  hooks.command.mockResolvedValueOnce(status);
  let finishQuiet!: (value: typeof checked) => void;
  hooks.serviceCheck.mockReturnValueOnce(new Promise<typeof checked>((resolve) => { finishQuiet = resolve; }));
  const render = () => { hooks.index = 0; return useCliManagement(client, true); };
  render();
  hooks.effects[hooks.effects.length - 1]();
  await flush();
  const assertChecking = () => {
    const current = render();
    expect(current.busy).toBe(true);
    expect(current.operation).toBe("check");
    const card = CliCard({ client, management: current });
    const button = actionButton(card);
    expect(button.disabled).toBe(true);
    expect(renderToStaticMarkup(<>{button.children}</>)).toContain("cli.checkingUpdate");
    expect(renderToStaticMarkup(card).match(/cli.checkingUpdate/g)).toHaveLength(1);
    expect(renderToStaticMarkup(card)).not.toContain("cli.working");
    expect(renderToStaticMarkup(card)).not.toContain("cliUpdate.upgrade"); // 检查中只保留一个操作入口。
  };
  assertChecking();
  await render().check();
  expect(hooks.serviceCheck).toHaveBeenCalledOnce();
  hooks.cachedUpdate.mockReturnValue(null); // 共享检查服务在无更新时清除旧的可升级状态。
  finishQuiet(checked);
  await flush();
  expect(render().busy).toBe(false);
  expect(actionButton(CliCard({ client, management: render() })).disabled).toBe(false);
  expect(hooks.success).not.toHaveBeenCalled();
  let finishManual!: (value: typeof checked) => void;
  hooks.serviceCheck.mockReturnValueOnce(new Promise<typeof checked>((resolve) => { finishManual = resolve; }));
  const manual = render().check();
  assertChecking();
  finishManual(checked);
  await manual;
  expect(render().busy).toBe(false);
  expect(render().operation).toBeNull();
  expect(hooks.success).toHaveBeenCalledWith("cli.noUpdate1.2.3");
});

it.each(["codex", "claude"] as const)("%s 本地检测期间安装按钮禁用，检测结束后恢复", async (client) => {
  const missing = { ...status, installation: "missing" as const, version: null, path: null };
  hooks.cached.mockReturnValue(missing);
  let finishDetection!: (value: CliStatus) => void;
  hooks.command.mockReturnValueOnce(new Promise<CliStatus>((resolve) => { finishDetection = resolve; }));
  const render = () => { hooks.index = 0; return useCliManagement(client, true); };
  render();
  hooks.effects[hooks.effects.length - 1]();
  expect(actionButton(CliCard({ client, management: render() })).disabled).toBe(true);
  expect(renderToStaticMarkup(CliCard({ client, management: render() }))).toContain('style="opacity:1"');
  finishDetection(missing);
  await flush();
  expect(actionButton(CliCard({ client, management: render() })).disabled).toBe(false);
  expect(hooks.serviceCheck).not.toHaveBeenCalled();
});

it("首次检测和不可管理状态隐藏操作，已有任务时禁用操作", () => {
  for (const current of [
    { ...management, status: null, busy: true, operation: "refresh" as const },
    { ...management, busy: true, operation: "install" as const },
    { ...management, status: { ...status, busy: true }, busy: true, operation: "refresh" as const },
    { ...management, status: { ...status, installation: "conflict" as const }, busy: true, operation: "refresh" as const },
  ]) {
    const card = CliCard({ client: "codex", management: current });
    const html = renderToStaticMarkup(card);
    if (!current.status || current.status.installation === "conflict") expect(html).not.toMatch(/>cli\.(install|checkUpdate)<\/button>/);
    else expect(actionButton(card).disabled).toBe(true);
    expect(html).not.toContain('style="opacity:1"');
  }
});

it.each(["codex", "claude"] as const)("%s Activity 隐藏后重新进入会检测升级后的版本", async (client) => {
  const render = (active: boolean) => { hooks.index = 0; const current = useCliManagement(client, active); hooks.effects[hooks.effects.length - 1](); return current; };
  render(false);
  expect(hooks.command).not.toHaveBeenCalled();
  const checked = { status, latest_version: "1.2.4", channel: "latest", available: true };
  hooks.command.mockResolvedValueOnce(status); // 本地检测
  hooks.serviceCheck.mockResolvedValueOnce(checked); // 静默更新检查走共享服务
  render(true);
  const reconnect = hooks.effects[hooks.effects.length - 1];
  expect(render(true).busy).toBe(true);
  expect(render(true).operation).toBe("refresh");
  await flush();
  const restored = render(true);
  expect(restored.status).toEqual(status);
  expect(hooks.serviceCheck).toHaveBeenCalledOnce(); // 静默检查结果写入共享缓存 → 升级胶囊自行订阅
  const refreshed = { ...status, version: "1.2.4", path: "/fixture/bin/cli-v2" };
  const checkedAgain = { status: refreshed, latest_version: "1.2.5", channel: "latest", available: false };
  hooks.command.mockResolvedValueOnce(refreshed);
  hooks.serviceCheck.mockResolvedValueOnce(checkedAgain);
  reconnect(); // Activity 重新显示时重跑 effect，不依赖 active=false 分支清理标记。
  await flush();
  const reentered = render(true);
  expect(hooks.command).toHaveBeenCalledTimes(2);
  expect(hooks.serviceCheck).toHaveBeenCalledTimes(2);
  expect(reentered.status).toEqual(refreshed);
  expect(renderCliDetails(client, reentered)).toContain(refreshed.path!);
  hooks.serviceCheck.mockResolvedValueOnce(checkedAgain);
  hooks.info.mockClear();
  hooks.success.mockClear();
  await reentered.check(); // 主动检查更新仍可用（走共享服务）
  expect(hooks.info).not.toHaveBeenCalled();
  expect(hooks.success).toHaveBeenCalledWith("cli.noUpdate1.2.4");
  expect(hooks.command).toHaveBeenCalledTimes(2);
});

it("进入分区首帧直出缓存状态不闪骨架，静默刷新补齐最新值并写穿缓存", async () => {
  const cached = { ...status, version: "1.2.0" };
  const checked = { status, latest_version: "1.2.4", channel: "latest", available: false };
  hooks.cached.mockReturnValueOnce(cached);
  hooks.command.mockResolvedValueOnce(status);
  hooks.serviceCheck.mockResolvedValueOnce(checked);
  const render = (active: boolean) => { hooks.index = 0; const current = useCliManagement("codex", active); hooks.effects[hooks.effects.length - 1](); return current; };
  // 首帧断言：不等任何异步，缓存值必须已经在状态里（闪骨架 = 这里拿到 null）
  const first = render(true);
  expect(first.status).toEqual(cached);
  await flush();
  const settled = render(true);
  expect(settled.status).toEqual(status);
  expect(hooks.command).toHaveBeenCalledOnce();
  expect(hooks.cacheSet).toHaveBeenCalledWith("codex", status);
  hooks.command.mockResolvedValueOnce(status);
  hooks.serviceCheck.mockResolvedValueOnce(checked);
  render(false);
  const reentered = render(true);
  expect(reentered.status).toEqual(status);
  await flush();
  expect(hooks.command).toHaveBeenCalledTimes(2);
});

it("静默更新检查失败不打扰界面，主动检查失败才透出", async () => {
  const render = (active: boolean) => { hooks.index = 0; const current = useCliManagement("codex", active); hooks.effects[hooks.effects.length - 1](); return current; };
  const failure = { stage: "fetch_version", kind: "timeout", message: "fixture" };
  hooks.command.mockResolvedValueOnce(status);
  hooks.serviceCheck.mockRejectedValueOnce(failure); // 静默失败由共用 catch 处理
  render(true);
  await flush();
  const settled = render(true);
  expect(settled.status).toEqual(status);
  expect(hooks.error).not.toHaveBeenCalled(); // 静默失败只留后端日志，不进界面
  expect(settled.busy).toBe(false);
  expect(hooks.touch).toHaveBeenCalledOnce();
  hooks.serviceCheck.mockRejectedValueOnce(failure);
  await settled.check(); // 主动检查失败照常透出
  expect(hooks.error).toHaveBeenCalledOnce();
  expect(hooks.touch).toHaveBeenCalledWith("codex"); // 两种检查失败都推进冷却闸
  expect(hooks.touch).toHaveBeenCalledTimes(2);
});

it("首次检测失败后再次进入仍可重试，未安装结果也会保留", async () => {
  const render = (active: boolean) => { hooks.index = 0; const current = useCliManagement("codex", active); hooks.effects[hooks.effects.length - 1](); return current; };
  hooks.command.mockRejectedValueOnce({ stage: "detect", kind: "io_error", message: "fixture" });
  render(true);
  await Promise.resolve();
  expect(render(false).status).toBeNull();
  const missing = { ...status, installation: "missing" as const, version: null, path: null };
  hooks.command.mockResolvedValueOnce(missing);
  render(true);
  await Promise.resolve();
  expect(render(true).status).toEqual(missing);
  expect(hooks.command).toHaveBeenCalledTimes(2);
});

it("两端卡片共用行为，运行中的 Codex 不会禁用 Claude 按钮", () => {
  const codex = renderToStaticMarkup(<CliCard client="codex" management={{
    ...management, busy: true,
    operation: "install" as const,
  }} />);
  const claude = renderToStaticMarkup(<CliCard client="claude" management={management} />);
  expect(codex.match(/disabled=""/g)).toHaveLength(1);
  expect(codex).toContain("animate-spin");
  expect(codex).toContain("cli.installing");
  expect(codex).toContain('role="status"');
  expect(codex).toContain('aria-live="polite"');
  expect(claude).not.toContain('disabled=""');
  expect(claude).not.toContain("animate-spin");
  expect(claude).toContain("cli.checkUpdate");
  expect(claude).not.toContain("cli.updateTo");
});

it("进行中反馈按动作显示对应文案", () => {
  const render = (operation: "refresh" | "check" | "install") => renderToStaticMarkup(<CliCard client="codex" management={{
    ...management, busy: true, operation,
  }} />);
  expect(render("refresh")).not.toContain("cli.refreshing");
  expect(render("refresh")).not.toContain('role="status"');
  expect(render("check")).toContain("cli.checkingUpdate");
  expect(render("install")).toContain("cli.installing");
});

it("详情显示安装方式，桌面内置副本不计为独立 CLI 安装", () => {
  const claude = renderCliDetails("claude", {
    ...management, status: { ...status, source: "native" },
  });
  const codex = renderCliDetails("codex", {
    ...management, status: { ...status, installation: "missing", source: "embedded", version: null },
  });
  expect(claude).toContain("<dt>cli.methodLabel</dt>");
  expect(claude).toContain(">cli.sources.claude.native</span>");
  expect(codex).not.toContain("cli.sources.codex.embedded");
  expect(codex).not.toContain("cli.missing");
});

it.each(["codex", "claude"] as const)("%s 详情表保留安装路径，未安装时改为展示安装命令", (client) => {
  const html = renderCliDetails(client, {
    ...management, status: { ...status, other_paths: ["/fixture/other/cli"], network: "proxy", proxy: "http://proxy.invalid:9001" },
  });
  expect(html).toContain("cli.pathLabel");
  expect(html).toContain(status.path!);
  expect(html).toContain("/fixture/other/cli");
  expect(html).not.toContain("cli.networkLabel");
  expect(html).not.toContain("proxy.invalid");
  const external = renderCliDetails(client, {
    ...management, status: { ...status, installation: "other", path: null, other_paths: ["/fixture/other/cli"] },
  });
  expect(external).toContain("/fixture/other/cli");
  expect(external).not.toContain("cli.pathUnavailable");
  const missing = renderCliDetails(client, {
    ...management, status: { ...status, installation: "missing" as const, path: null },
  });
  expect(html).toMatch(/^<dl[^>]*><dt>cli\.statusLabel<\/dt>/);
  expect(missing).toMatch(/^<dl[^>]*><dt>cli\.statusLabel<\/dt>/);
  expect(missing).toContain("cli.installCommandTitle");
  expect(missing).toContain('aria-label="cli.copyCommand"');
  expect(missing).not.toContain("cli.pathLabel");
  expect(missing).not.toContain("cli.pathUnavailable");
});

it("版本查询错误随界面语言翻译，不显示后端中文或内部阶段标识", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en-US", defaultNS: "settings", resources: {
    "en-US": { settings: enSettings }, "zh-CN": { settings: zhSettings },
  } });
  const failure: CliFailure = { stage: "fetch_version", kind: "timeout", message: "版本查询超时，请检查网络或代理" };
  hooks.t = i18n.getFixedT("en-US", "settings");
  for (const client of ["codex", "claude"] as const) {
    const html = renderToStaticMarkup(<CliCard client={client} management={management} />);
    expect(html).not.toContain('role="alert"');
    for (const kind of ["network_error", "parse_error", "unknown"]) {
      const message = cliFailureMessage({ ...failure, kind }, client, hooks.t);
      expect(message).not.toMatch(/版本查询|cli\./);
    }
  }
  expect(cliFailureMessage(failure, "claude", hooks.t)).toBe("Claude Code: The version query timed out. Check your network or proxy and retry");
  hooks.t = i18n.getFixedT("zh-CN", "settings");
  expect(cliFailureMessage(failure, "claude", hooks.t)).toContain("版本查询超时");
});

it("刷新失败静默，主动检查和安装失败透出，均恢复状态且不写回结果", async () => {
  hooks.cached.mockReturnValue(status);
  const failure: CliFailure = { stage: "fetch_version", kind: "timeout", message: "诊断信息" };
  for (const client of ["codex", "claude"] as const) {
    hooks.cells.length = 0;
    hooks.success.mockClear();
    const render = () => { hooks.index = 0; return useCliManagement(client, false); };
    for (const action of ["refresh", "check", "install"] as const) {
      if (action === "refresh") hooks.command.mockRejectedValueOnce(failure);
      else if (action === "check") hooks.serviceCheck.mockRejectedValueOnce(failure);
      else hooks.command.mockRejectedValueOnce(failure);
      const current = render();
      const result = await (action === "refresh" ? current.refresh() : action === "check" ? current.check() : current.run());
      if (action === "refresh") expect(result).toBeNull();
      expect(render().busy).toBe(false);
      expect(render().operation).toBeNull();
      expect(render().status).toEqual(status);
      expect(hooks.error).toHaveBeenCalledTimes(action === "refresh" ? 0 : 1);
      expect(hooks.success).not.toHaveBeenCalled();
      hooks.error.mockClear();
    }
    hooks.command.mockResolvedValueOnce(status);
    await render().run();
    expect(render().status).toEqual(status);
    expect(hooks.success).toHaveBeenCalledOnce();
    expect(hooks.success).toHaveBeenCalledWith("cli.installComplete1.2.3");
    expect(hooks.error).not.toHaveBeenCalled();
  }
});

function findDetailsDialog(node: ReactNode): ReactElement<ComponentProps<typeof AppDialog>> | undefined {
  if (!isValidElement<ComponentProps<typeof AppDialog>>(node)) return;
  if (node.type === AppDialog) return node;
  return Children.toArray(node.props.children).map(findDetailsDialog).find(Boolean);
}

function renderCliDetails(client: Parameters<typeof CliCard>[0]["client"], management: ReturnType<typeof useCliManagement>) {
  return renderToStaticMarkup(findDetailsDialog(CliCard({ client, management }))!.props.children);
}

function buttons(node: ReactNode): { children?: ReactNode; onClick: () => void; disabled?: boolean; title?: string }[] {
  const result: { children?: ReactNode; onClick: () => void; disabled?: boolean; title?: string }[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement<{ children?: ReactNode; onClick: () => void; disabled?: boolean; title?: string }>(child)) return;
    if (child.type === AppDialog) return;
    if (child.type === "button") result.push(child.props);
    else result.push(...buttons(child.props.children));
  });
  return result;
}

// 测试卡片的最后一个按钮是主行操作。
function actionButton(node: ReactNode) {
  const all = buttons(node);
  return all[all.length - 1];
}

it.each(["codex", "claude"] as const)("%s 首页只为原生安装且有更新的 CLI 显示升级按钮", (client) => {
  const available = { latest_version: "1.2.4", channel: "latest", available: true };
  hooks.cachedUpdate.mockReturnValue(available);
  hooks.cached.mockReturnValue({ ...status, installation: "missing", version: null, path: null });
  expect(CliUpgradePill({ client })).toBeNull();
  hooks.cached.mockReturnValue({ ...status, installation: "other" });
  expect(CliUpgradePill({ client })).toBeNull();
  hooks.cached.mockReturnValue(status);
  hooks.cachedUpdate.mockReturnValue(null);
  expect(CliUpgradePill({ client })).toBeNull();
  hooks.cachedUpdate.mockReturnValue(available);
  expect(buttons(CliUpgradePill({ client }))[0]?.title).toBe("cliUpdate.upgradeTitle1.2.4");
});

it.each([
  ["codex", "win32-x64", 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"'],
  ["claude", "win32-arm64", "irm https://claude.ai/install.ps1 | iex"],
  ["codex", "darwin-arm64", "curl -fsSL https://chatgpt.com/codex/install.sh | sh"],
  ["claude", "darwin-x64", "curl -fsSL https://claude.ai/install.sh | bash"],
] as const)("%s 在 %s 安装前展示命令，取消或等待确认时不安装", async (client, platform, command) => {
  const missing = { ...status, platform, installation: "missing" as const, path: null };
  hooks.cached.mockReturnValue(missing);
  const render = () => { hooks.index = 0; return useCliManagement(client, true); };
  // 详情弹窗可以查看并复制安装命令。
  const card = CliCard({ client, management: render() });
  const details = findDetailsDialog(card)!.props.children;
  const html = renderToStaticMarkup(details);
  expect(html).toContain(command.replace(/"/g, "&quot;"));
  expect(html).toContain("cli.installCommandTitle");
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const copy = buttons(details).find((button) => button.title === "cli.copyCommand")!;
  await copy.onClick();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(command);
  expect(hooks.success).toHaveBeenCalledWith("cli.commandCopied");
  writeText.mockRejectedValueOnce(new Error("denied"));
  hooks.success.mockClear();
  await copy.onClick();
  expect(hooks.error).toHaveBeenCalledWith("cli.copyFailed");
  expect(hooks.success).not.toHaveBeenCalled();

  // 确认弹窗只做确认，不再重复输出终端命令。
  let finish!: (confirmed: boolean) => void;
  hooks.confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => { finish = resolve; }));
  const pending = render().run();
  const options = hooks.confirm.mock.calls[0][0];
  expect(renderToStaticMarkup(<>{options.description}</>)).not.toContain("<code");
  expect(hooks.command).not.toHaveBeenCalled();
  expect(render().busy).toBe(false);
  await render().run();
  expect(hooks.confirm).toHaveBeenCalledOnce();
  finish(false);
  await pending;
  expect(hooks.command).not.toHaveBeenCalled();
  expect(render().busy).toBe(false);

  hooks.confirm.mockResolvedValueOnce(true);
  let complete!: (result: CliStatus) => void;
  hooks.command.mockReturnValueOnce(new Promise<CliStatus>((resolve) => { complete = resolve; }));
  const installing = render().run();
  await flush();
  expect(hooks.command).toHaveBeenCalledOnce();
  const current = render();
  expect(current.busy).toBe(true);
  const button = actionButton(CliCard({ client, management: current }));
  expect(button.disabled).toBe(true);
  expect(renderToStaticMarkup(<>{button.children}</>)).toContain("cli.installing");
  complete(status);
  await installing;
  expect(render().busy).toBe(false);
  expect(hooks.success).toHaveBeenCalledOnce();
});

it("检查只查询，发现更新后仍需单独点击升级；没有更新时不提供升级", () => {
  hooks.cached.mockReturnValue(status);
  for (const client of ["codex", "claude"] as const) {
    const actions = { ...management, check: vi.fn(), run: vi.fn() };
    const unchecked = CliCard({ client, management: actions });
    buttons(unchecked).find((button) => button.children === "cli.checkUpdate")!.onClick();
    expect(actions.check).toHaveBeenCalledOnce();
    expect(actions.run).not.toHaveBeenCalled();
    for (const available of [false, true]) {
      hooks.cachedUpdate.mockReturnValue(available ? { latest_version: "1.2.4", channel: "latest", available: true } : null);
      const checked = CliCard({ client, management: {
        ...actions,
        update: available ? { available: true, latest_version: "1.2.4", channel: "latest" } : null,
      } });
      const html = renderToStaticMarkup(checked);
      expect(html.includes('title="cliUpdate.upgradeTitle1.2.4"')).toBe(available);
      expect(html.includes("cli.checkUpdate")).toBe(!available);
      expect(html).not.toContain("cli.noUpdate");
      expect(actions.run).not.toHaveBeenCalled();
    }
  }
});

it.each(["codex", "claude"] as const)("%s 只有当前版本已确认最新时，列表和详情才显示对号", (client) => {
  for (const state of [
    { confirmedVersion: null, available: false, latest: false },
    { confirmedVersion: "1.2.2", available: false, latest: false },
    { confirmedVersion: "1.2.3", available: false, latest: true },
    { confirmedVersion: "1.2.3", available: true, latest: false },
  ]) {
    const update = state.available ? { available: true, latest_version: "1.2.4", channel: "latest" } : null;
    hooks.cached.mockReturnValue(status);
    hooks.cachedUpdate.mockReturnValue(update);
    const source = client === "claude" ? "native" : "standalone";
    const current = { ...management, status: { ...status, source }, confirmedVersion: state.confirmedVersion, update };
    const html = renderToStaticMarkup(<CliCard client={client} management={current} />);
    const details = renderCliDetails(client, current);
    expect(html.includes('aria-label="cli.upToDate"')).toBe(state.latest);
    expect(details.includes('aria-label="cli.upToDate"')).toBe(state.latest);
    expect(details).toContain(state.latest ? ">cli.upToDate<" : state.available ? ">cli.updateReady<" : ">cli.installed<");
  }
});

it("可更新说明位于详情弹窗，卡片保留版本和升级按钮", () => {
  hooks.cached.mockReturnValue(status);
  hooks.cachedUpdate.mockReturnValue({ latest_version: "1.2.4", channel: "latest", available: true });
  const update = { available: true, latest_version: "1.2.4", channel: "latest" };
  const card = CliCard({ client: "claude", management: { ...management, update } });
  const html = renderToStaticMarkup(card);
  expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"[^>]*>cli\.details<\/button>/);
  expect(html).toContain("1.2.3");
  expect(html).not.toContain(">cli.updateReady<");
  expect(html).toContain('title="cliUpdate.upgradeTitle1.2.4"');
  expect(html).not.toContain(status.path!);
  const title = renderToStaticMarkup(findDetailsDialog(card)?.props.title);
  expect(title).toContain('src="/claude-code.svg"');
  expect(title).toContain("cli.detailsTitle");
  expect(title).toContain("1.2.3");
  expect(renderToStaticMarkup(findDetailsDialog(card)?.props.children)).toContain(">cli.updateReady<");
  expect(findDetailsDialog(CliCard({ client: "claude", management: { ...management, active: false, update } }))).toBeUndefined();
  expect(html).not.toContain("cli.checkUpdate");
});

it.each(["codex", "claude"] as const)("%s 跨页升级失败后不被旧忙碌缓存锁住，可以重试", async (client) => {
  hooks.cached.mockReturnValue(status);
  hooks.cachedUpdate.mockReturnValue({ latest_version: "1.2.4", channel: "latest", available: true });
  hooks.serviceCheck.mockResolvedValue({ status, available: true });
  let fail!: (error: Error) => void;
  hooks.command.mockReturnValueOnce(new Promise<CliStatus>((_, reject) => { fail = reject; }));
  const render = () => { hooks.index = 0; return buttons(CliUpgradePill({ client }))[0]; };
  render().onClick();
  await flush();
  expect(hooks.command).toHaveBeenCalledOnce();
  hooks.cached.mockReturnValue({ ...status, busy: true }); // 进 Agent 页检测到任务，离页后缓存不再刷新。
  expect(render().disabled).toBe(true);
  fail(new Error("fixture"));
  await flush();
  expect(hooks.error).toHaveBeenCalledOnce();
  expect(hooks.success).not.toHaveBeenCalled();
  expect(render().disabled).toBe(false);
  hooks.command.mockResolvedValueOnce(status);
  render().onClick();
  await flush();
  expect(hooks.command).toHaveBeenCalledTimes(2);
  expect(hooks.success).toHaveBeenCalledOnce();
  expect(render().disabled).toBe(false);
});

it.each(["codex", "claude"] as const)("%s 外部任务的进度显示在底部禁用的升级按钮内，结束后恢复", (client) => {
  for (const available of [false, true]) {
    hooks.cachedUpdate.mockReturnValue(available ? { latest_version: "1.2.4", channel: "latest", available: true } : null);
    for (const busy of [true, false]) {
      const current = { ...status, busy };
      hooks.cached.mockReturnValue(current);
      const html = renderToStaticMarkup(<CliCard client={client} management={{
        ...management,
        status: current,
        update: available ? { available: true, latest_version: "1.2.4", channel: "latest" } : null,
      }} />);
      if (busy) {
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="cli\.updating"[^>]*>.*cli.updating.*<\/button>/);
        expect(html.match(/cli.updating<\/span>/g)).toHaveLength(1);
        expect(html).toContain('role="status"');
      } else {
        expect(html).not.toContain("cli.updating");
        expect(html).not.toContain('disabled=""');
        expect(html.includes('title="cliUpdate.upgradeTitle1.2.4"')).toBe(available);
      }
    }
  }
});

it("外部安装和混装只提供详情，桌面内置副本可以共存，进行中的任务禁用操作", () => {
  for (const installation of ["other", "conflict"] as const) {
    const card = renderToStaticMarkup(<CliCard client="codex" management={{
      ...management, status: { ...status, installation },
    }} />);
    expect(card).toMatch(/<button[^>]*aria-expanded="false"[^>]*>cli\.details<\/button>/);
    expect(card).not.toContain(">cli.install</button>");
  }
  const missing = CliCard({ client: "codex", management: {
    ...management, status: { ...status, installation: "missing", version: null, embedded_paths: ["/fixture/desktop"] },
  } });
  const card = renderToStaticMarkup(missing);
  expect(card).not.toContain('disabled=""');
  expect(card).toContain(">cli.install</button>");
  expect(card).not.toContain("/fixture/desktop");
  expect(card).not.toContain("cli.standaloneMissing");
  expect(renderToStaticMarkup(findDetailsDialog(missing)?.props.children)).toContain(">cli.standaloneMissing<");
  hooks.cached.mockReturnValue({ ...status, busy: true });
  const remoteTask = renderToStaticMarkup(<CliCard client="claude" management={{
    ...management, status: { ...status, busy: true },
  }} />);
  expect(remoteTask.match(/disabled=""/g)).toHaveLength(1);
});
