import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { api } from "../../api";
import { useFeedback } from "../../app/Feedback";
import type { AppUpdate } from "./appUpdate";
import { updateFailureMessage } from "./updateText";
import { UpdateNotesDialog } from "./UpdateNotesDialog";
import type { Settings } from "../../types";

/** 更新日志入口：直接打开对应版本的 GitHub Release 页，避免 /latest 重定向。 */
export const releaseNotesUrl = (version: string) => `https://github.com/zeno528/Agmux/releases/tag/v${encodeURIComponent(version.replace(/^v/, ""))}`;
const UPDATED_VERSION_KEY = "budtty.updated-version";

interface AppUpdateContextValue {
  /** 已发现的可用更新；null 表示已是最新或尚未检查 */
  update: AppUpdate | null;
  checking: boolean;
  installing: boolean;
  confirming: boolean;
  openNotes: () => void;
  /** null 表示已是最新版，undefined 表示请求被代理变更取代。 */
  check: () => Promise<AppUpdate | null | undefined>;
}

const AppUpdateContext = createContext<AppUpdateContextValue | null>(null);

export function useAppUpdate() {
  const value = useContext(AppUpdateContext);
  if (!value) throw new Error("useAppUpdate 必须在 AppUpdateProvider 内使用"); // i18n-exempt: 开发者契约错误，用户不可见
  return value;
}

export function AppUpdateProvider({ enabled, ready = true, proxyMode = "auto", proxyUrl = "", children }: {
  enabled: boolean; ready?: boolean; children: ReactNode;
  proxyMode?: Settings["proxy_mode"]; proxyUrl?: string;
}) {
  const feedback = useFeedback();
  const { t } = useTranslation("updates");
  const [availableUpdate, setUpdate] = useState<AppUpdate | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const autoCheckedRef = useRef(false);
  const pendingCheck = useRef<{ network: string; request: ReturnType<AppUpdateContextValue["check"]> } | null>(null);
  const network = JSON.stringify([proxyMode, proxyMode === "custom" ? proxyUrl : ""]);
  const networkRef = useRef(network);
  const checkedNetworkRef = useRef<string | null>(null);
  networkRef.current = network;
  const update = checkedNetworkRef.current === network ? availableUpdate : null;

  // 未开始安装的更新结果不能继续沿用旧代理；正在下载的任务保持原网络快照。
  useEffect(() => { setUpdate(null); setConfirming(false); }, [network]);

  const check = useCallback<AppUpdateContextValue["check"]>(() => {
    const checkingNetwork = networkRef.current;
    if (pendingCheck.current?.network === checkingNetwork) return pendingCheck.current.request;
    setChecking(true);
    const request: ReturnType<AppUpdateContextValue["check"]> = import("./appUpdate")
      .then(({ checkForAppUpdate }) => checkForAppUpdate())
      .then((found) => {
        if (pendingCheck.current?.request !== request || checkingNetwork !== networkRef.current) return;
        autoCheckedRef.current = true;
        checkedNetworkRef.current = checkingNetwork;
        setUpdate(found);
        if (!found) setConfirming(false);
        return found;
      })
      .finally(() => {
        if (pendingCheck.current?.request !== request) return;
        pendingCheck.current = null;
        setChecking(false);
      });
    pendingCheck.current = { network: checkingNetwork, request };
    return request;
  }, []);
  const openNotes = useCallback(() => setConfirming(true), []);

  // 首屏就绪后给界面留出短暂缓冲，再静默检查一次。
  useEffect(() => {
    if (!ready || !enabled || autoCheckedRef.current) return;
    const timer = window.setTimeout(() => {
      if (autoCheckedRef.current) return;
      autoCheckedRef.current = true;
      void check().catch((error) => console.warn("自动检查更新失败：", updateFailureMessage(error, t))); // i18n-exempt: 仅写控制台，用户不可见
    }, 250);
    return () => window.clearTimeout(timer);
  }, [ready, enabled, check, t]);

  // 应用内更新重启回来：读到安装时留下的版本标记即弹「更新成功」通知（与 enabled 无关，标记只会在更新后存在一次）。
  // 标记由后端原子落盘（Windows 安装器会立即杀进程，localStorage 异步提交可能丢）；
  // 旧版本写在 localStorage 的键也兜底消费一次，覆盖升级过渡期
  useEffect(() => {
    if (!ready) return;
    void (async () => {
      const legacy = localStorage.getItem(UPDATED_VERSION_KEY);
      if (legacy) localStorage.removeItem(UPDATED_VERSION_KEY);
      const updatedVersion = legacy ?? (await api.takeUpdateMarker().catch(() => null));
      if (!updatedVersion) return;
      feedback.success(t("toast.updated", { version: updatedVersion }));
    })();
  }, [feedback, ready, t]);

  const install = useCallback(async () => {
    if (!update || installing || checkedNetworkRef.current !== networkRef.current) return;
    setInstalling(true);
    try {
      await update.install();
    } catch (error) {
      feedback.error(updateFailureMessage(error, t));
    } finally {
      setInstalling(false);
    }
  }, [update, installing, feedback, t]);

  const value = useMemo(() => ({ update, checking, installing, confirming, check, openNotes }), [update, checking, installing, confirming, check, openNotes]);
  return (
    <AppUpdateContext.Provider value={value}>
      {children}
      {update ? <UpdateNotesDialog update={update} installing={installing} install={install} open={confirming} onOpenChange={setConfirming} /> : null}
    </AppUpdateContext.Provider>
  );
}

/** 状态栏更新图标：点击直接打开更新日志确认弹窗（先看日志，确认后才安装）。 */
export function UpdateNotice({
  className = "",
  sidebarCollapsed = false,
  sidebarFlyoutArmed = false,
  onMouseEnter,
}: {
  className?: string;
  sidebarCollapsed?: boolean;
  sidebarFlyoutArmed?: boolean;
  onMouseEnter?: () => void;
} = {}) {
  const { update, confirming, openNotes } = useAppUpdate();
  const { t } = useTranslation("updates");
  if (!update) return null;
  return (
    <div className={`update-notice ${className}`.trim()} onMouseEnter={onMouseEnter}>
      <button
        type="button"
        className="apple-sidebar-nav-button app-selection-state"
        aria-label={t("notice.title", { version: update.version })}
        aria-expanded={confirming}
        aria-haspopup="dialog"
        onClick={openNotes}
      >
        <span className="relative flex shrink-0">
          <span className="grid h-[var(--sidebar-icon-size)] w-[var(--sidebar-icon-size)] shrink-0 place-items-center rounded-full bg-accent text-white">
            <Download className="!h-3 !w-3" strokeWidth={2.5} aria-hidden="true" />
          </span>
        </span>
        <span className="apple-sidebar-label" aria-hidden={sidebarCollapsed}>{t("notice.available")}</span>
        {sidebarCollapsed && sidebarFlyoutArmed ? <span className="apple-sidebar-flyout" aria-hidden="true">{t("notice.available")}</span> : null}
      </button>
    </div>
  );
}
