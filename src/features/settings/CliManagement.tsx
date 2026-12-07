import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, ExternalLink } from "lucide-react";
import { api } from "../../api";
import { useFeedback } from "../../app/Feedback";
import { clearCachedCliUpdate, getCachedCliStatus, getCachedCliUpdate, getConfirmedCliVersion, runCliUpdateCheck, setCliStatusCache, subscribeCliUpdate, touchCliUpdateCheckedAt } from "../../app/managementDataCache";
import { AppDialog } from "../../components/AppDialog";
import { CliUpgradePill, cliFailure, cliFailureMessage } from "../../components/CliUpgradePill";
import { LoadingSpinner } from "../../components/LoadingSpinner";
import type { CliStatus } from "../../types";

const clients = {
  codex: {
    label: "Codex", icon: "/codex.svg", installer: "https://chatgpt.com/codex/install",
    repository: "openai/codex",
    status: api.codexGetCliStatus, check: api.codexCheckCliUpdate, install: api.codexInstallCli,
  },
  claude: {
    label: "Claude Code", icon: "/claude-code.svg", installer: "https://claude.ai/install",
    repository: "anthropics/claude-code",
    status: api.claudeGetCliStatus, check: api.claudeCheckCliUpdate, install: api.claudeInstallCli,
  },
};
type Client = keyof typeof clients;
type CliOperation = "refresh" | "check" | "install" | null;

/// 官方安装命令：macOS 走系统 shell 的 curl 管道，Windows 走 PowerShell 的 irm 管道。
function installCommand(client: Client, platform: string) {
  const installer = clients[client].installer;
  if (platform.startsWith("win32-")) {
    return client === "codex"
      ? `powershell -ExecutionPolicy ByPass -c "irm ${installer}.ps1 | iex"`
      : `irm ${installer}.ps1 | iex`;
  }
  return `curl -fsSL ${installer}.sh | ${client === "codex" ? "sh" : "bash"}`;
}

/// 标注安装命令实际使用的 Shell。

// 在 SettingsView 中调用；切分区只隐藏卡片，不丢失任务和错误。
export function useCliManagement(client: Client, active: boolean) {
  const { t } = useTranslation("settings");
  const { success, error: reportError, info, confirm } = useFeedback();
  // 缓存直出：进分区首帧就渲染上次检测结果，骨架闪帧由静默刷新消除（同备份列表的取缓存写法）。
  const [status, setStatus] = useState<CliStatus | null>(getCachedCliStatus(client));
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState<CliOperation>(null);
  const running = useRef(false);
  const commands = clients[client];
  // 升级结论走共享缓存（与供应商页的胶囊同源），卡片只订阅不另存一份。
  const update = useSyncExternalStore(subscribeCliUpdate, () => getCachedCliUpdate(client), () => getCachedCliUpdate(client));
  const confirmedVersion = useSyncExternalStore(subscribeCliUpdate, () => getConfirmedCliVersion(client), () => null);
  const [flash, setFlash] = useState(false);

  // 缓存写穿：检测/安装/升级的每个落点都同步进缓存，下次进页直出最新状态。
  const applyStatus = (next: CliStatus) => { setCliStatusCache(client, next); setStatus(next); };

  const refresh = async (): Promise<CliStatus | null> => {
    if (running.current) return null;
    running.current = true;
    setBusy(true);
    setOperation("refresh");
    try {
      const next = await commands.status();
      applyStatus(next);
      return next;
    }
    catch {
      return null;
    }
    finally {
      running.current = false;
      setBusy(false); setOperation(null);
    }
  };

  // 其他页面发起的任务也要跟踪到结束；离页或任务结束即停止检测。
  useEffect(() => {
    if (!active || !status?.busy) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [active, status?.busy]);

  // 装完的瞬间给一圈成功描边，提示这一步已经完成。
  const previous = useRef(status?.installation);
  useEffect(() => {
    const before = previous.current;
    previous.current = status?.installation;
    if (!before || before === "native" || status?.installation !== "native") return;
    setFlash(true);
    const timer = window.setTimeout(() => setFlash(false), 700);
    return () => window.clearTimeout(timer);
  }, [status?.installation]);

  // 每次重新进入 Agent 工具分区都检测一次，纠正外部安装/升级造成的本地缓存过期；
  // 检测成功且为原生安装时顺带静默检查线上更新。
  // 离开分区时丢弃"当前没有更新"这类一次性反馈（常驻只会变成视觉噪音）；
  // 升级胶囊是可行动状态，保留到真正升级或版本变化。
  useEffect(() => {
    if (!active) return;
    void (async () => {
      const next = await refresh();
      if (next?.installation === "native" && !next.busy) await check(false);
    })();
  }, [active, client]);

  // 静默和主动检查共用状态；静默检查仅更新缓存，不弹通知。
  const check = async (notify = true) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setOperation("check");
    try {
      const result = await runCliUpdateCheck(client);
      applyStatus(result.status);
      if (!notify) return;
      if (result.available) {
        info(t("cli.updateAvailable", { version: result.latest_version, channel: result.channel }));
      } else {
        success(t("cli.noUpdate", { version: result.status.version ?? result.latest_version }));
      }
    } catch (error) {
      touchCliUpdateCheckedAt(client); // 静默和手动失败都推进冷却，定时器不立刻重试
      if (notify) reportError(cliFailureMessage(cliFailure(error, "fetch_version"), client, t));
    }
    finally { running.current = false; setBusy(false); setOperation(null); }
  };

  const run = async () => {
    if (running.current || !status) return;
    running.current = true;
    try {
      if (!await confirm({
        title: t("cli.installConfirmTitle", { client: commands.label }),
        // 终端命令在工具详情里查看，确认弹窗只说明会执行的操作。
        description: t("cli.installConfirmDescription"),
        confirmText: t("cli.install"),
      })) return;
      setBusy(true);
      setOperation("install");
      const result = await commands.install();
      applyStatus(result);
      // 安装完成先移除旧的升级提示，版本状态等下次检查确认。
      clearCachedCliUpdate(client);
      success(t("cli.installComplete", {
        client: commands.label,
        version: result.version ?? "",
      }));
    } catch (error) {
      reportError(cliFailureMessage(cliFailure(error, "run_cli"), client, t, "install"));
    }
    finally { running.current = false; setBusy(false); setOperation(null); }
  };

  return { active, status, busy, operation, update, confirmedVersion, flash, refresh, check, run };
}

export function AgentToolHeader({ name, icon, version, children }: {
  name: string;
  icon: string;
  version: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="cli-card__head">
      <img className="cli-card__icon" src={icon} alt="" draggable={false} />
      <div className="cli-card__identity">
        <div className="cli-card__title-line">
          <h3 className="title-sm">{name}</h3>
          {version ? <span className="cli-card__version">{version}</span> : null}
        </div>
        <div className="cli-card__metadata">{children}</div>
      </div>
    </div>
  );
}

export function CliCard({ client, management, sidebarControl }: {
  client: Client;
  management: ReturnType<typeof useCliManagement>;
  sidebarControl?: ReactNode;
}) {
  const { t } = useTranslation("settings");
  const { success, error: reportError } = useFeedback();
  const { active, status, busy, operation, update, confirmedVersion, flash, check, refresh, run } = management;
  const name = client === "codex" ? "Codex CLI" : clients[client].label;
  const native = status?.installation === "native";
  const canManage = status && ["missing", "broken", "native"].includes(status.installation);
  // 检查进度放在按钮上；原生安装的外部任务由升级胶囊反馈。
  const showProgress = busy && operation === "install";
  const command = status ? installCommand(client, status.platform) : "";
  const repository = `github.com/${clients[client].repository}`;
  const paths = status?.path ? [status.path, ...status.other_paths.filter((path) => path !== status.path)] : status?.other_paths;

  const copyCommand = async () => {
    try { await navigator.clipboard.writeText(command); success(t("cli.commandCopied")); }
    catch { reportError(t("cli.copyFailed")); }
  };

  const showUpgrade = native && !busy && (update?.available || status?.busy);
  const latestMark = native && status.version && status.version === confirmedVersion && !update?.available ? (
    <Check className="app-toast__icon--success cli-success-mark" size={14} role="img" aria-label={t("cli.upToDate")}><title>{t("cli.upToDate")}</title></Check>
  ) : null;
  const detailStates = {
    missing: client === "codex" ? "cli.standaloneMissing" : "cli.notInstalled",
    broken: "cli.broken",
    other: "cli.other",
    conflict: "cli.conflict",
    native: update?.available ? "cli.updateReady" : latestMark ? "cli.upToDate" : "cli.installed",
  } as const;
  const version = status?.version ? <>
    {status.version}
    {latestMark}
  </> : null;
  const detailsTitle = <span className="cli-details__title">
    <img src={clients[client].icon} alt="" draggable={false} />
    <span>{t("cli.detailsTitle", { client: name })}</span>
    {status?.version ? <span className="cli-card__version">{status.version}</span> : null}
  </span>;

  const body = status ? (
    <dl className="cli-details">
      <dt>{t("cli.statusLabel")}</dt>
      <dd className="cli-details__status">
        {t(detailStates[status.installation])}
        {latestMark ? <span className="inline-flex" aria-hidden="true">{latestMark}</span> : null}
      </dd>
      {native || status.installation === "other" || status.installation === "conflict" ? (
        <>
          {status.source && status.source !== "embedded" ? <>
            <dt>{t("cli.methodLabel")}</dt>
            <dd><span className="plan-badge">{t(`cli.sources.${client}.${status.source}`, { defaultValue: status.source })}</span></dd>
          </> : null}
          <dt>{t("cli.pathLabel")}</dt>
          <dd>
            {paths?.length ? <ul className="cli-details__paths">{paths.map((path) => <li key={path}>{path}</li>)}</ul> : t("cli.pathUnavailable")}
          </dd>
          <dt>{t("cli.repository")}</dt>
          <dd>
            <button type="button" className="cli-details__link" onClick={() => void api.openUrl(`https://${repository}`).catch((error) => reportError(String(error)))}>
              {repository}<ExternalLink className="ml-1 inline h-3 w-3 align-middle" strokeWidth={2} aria-hidden="true" />
            </button>
          </dd>
        </>
      ) : (
        <>
          <dt>{t("cli.installCommandTitle")}</dt>
          <dd className="cli-command">
            <code className="cli-command__code">{command}</code>
            <button type="button" className="apple-icon-button" title={t("cli.copyCommand")} aria-label={t("cli.copyCommand")} onClick={() => void copyCommand()}>
              <Copy size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          </dd>
        </>
      )}
    </dl>
  ) : null;

  return (
    <article className={`apple-list-row cli-card${flash ? " cli-card--flash" : ""}`}>
      <AgentToolHeader name={name} icon={clients[client].icon} version={version}>
        {!status ? <p className="setting-description">{t("cli.installationUnknown")}</p> : null}
        {status?.busy && !native && !showProgress ? (
          <span className="inline-flex items-center gap-1.5 text-(--text-secondary)" role="status" aria-live="polite">
            <LoadingSpinner size="md" />
            <span className="meta-xs">{t("cli.working")}</span>
          </span>
        ) : null}
      </AgentToolHeader>
      {body ? (
        <div className="cli-card__actions">
          {canManage && (
            showUpgrade ? (
              <CliUpgradePill client={client} className="apple-inline-btn" busy={status.busy || busy} onUpdated={() => void refresh()} />
            ) : (
              <button type="button" className="apple-inline-btn apple-inline-btn--quiet"
                style={busy && operation === "refresh" && !status.busy ? { opacity: 1 } : undefined}
                disabled={busy || status.busy} onClick={() => native ? void check() : void run()}>
                {showProgress
                  ? <span className="inline-flex items-center gap-1" role="status" aria-live="polite"><LoadingSpinner />{t("cli.installing")}</span>
                  : busy && operation === "check"
                  ? <span role="status" aria-live="polite">{t("cli.checkingUpdate")}</span>
                  : t(native ? "cli.checkUpdate" : "cli.install")}
              </button>
            )
          )}
          {active ? (
            <AppDialog title={detailsTitle} className="cli-details-dialog"
              trigger={<button type="button" className="apple-inline-btn cli-card__details-button">{t("cli.details")}</button>}>
              {body}
            </AppDialog>
          ) : null}
        </div>
      ) : null}
      {sidebarControl ? <div className="cli-card__controls">{sidebarControl}</div> : null}
    </article>
  );
}
