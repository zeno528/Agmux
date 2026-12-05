import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, History } from "lucide-react";
import { AppDialog } from "../../components/AppDialog";
import { LoadingSpinner } from "../../components/LoadingSpinner";
import type { AppUpdate } from "./appUpdate";
import version from "../../../VERSION?raw";

// 与 SkillsView 一致：markdown 渲染懒加载，不进主 bundle
const MarkdownPreview = lazy(() => import("react-markdown"));

interface UpdateNotesDialogProps {
  update: AppUpdate;
  installing: boolean;
  install: () => Promise<void>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 确认式更新弹窗：先展示本次版本更新日志，用户在弹窗内确认后才下载安装。 */
export function UpdateNotesDialog({ update, installing, install, open, onOpenChange }: UpdateNotesDialogProps) {
  const { t } = useTranslation("updates");
  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      className="update-dialog"
      title={
        <span className="flex items-center gap-[var(--gap-actions)] pe-8">
          <img src="/logo.svg" alt="" width={48} height={48} className="app-logo shrink-0" />
          <span className="grid min-w-0 gap-1">
            {t("notice.heading")}
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal">
              <span className="muted">{t("notice.currentVersion", { version: version.trim() })}</span>
              <ArrowRight size={12} className="muted shrink-0" aria-hidden="true" />
              <span className="rounded-full bg-(--selection-bg) px-2 py-0.5 font-semibold">{t("notice.newVersion", { version: update.version })}</span>
            </span>
          </span>
        </span>
      }
      footer={
        <>
          <button type="button" className="apple-action-button" onClick={() => onOpenChange(false)}>
            {t("notice.later")}
          </button>
          <button type="button" className="apple-action-button app-button--primary" disabled={installing} onClick={() => void install()}>
            {installing ? <LoadingSpinner size="md" /> : null}
            {installing ? t("notice.installing") : t("notice.updateNow")}
          </button>
        </>
      }
    >
      <div className="update-dialog__notes">
        <h3 id="update-release-notes" className="flex items-center gap-2 text-base font-semibold leading-tight">
          <History size={16} className="muted shrink-0" aria-hidden="true" />
          {t("notice.releaseNotes")}
        </h3>
        {update.notes ? (
          <section className="skill-markdown-preview h-[min(18rem,42vh)]" tabIndex={0} aria-labelledby="update-release-notes">
            <Suspense fallback={<div className="grid h-full place-items-center muted" role="status" aria-label={t("loading", { ns: "common" })}><LoadingSpinner size="md" /></div>}>
              <MarkdownPreview>{update.notes}</MarkdownPreview>
            </Suspense>
          </section>
        ) : <p className="muted">{t("notice.noNotes")}</p>}
      </div>
    </AppDialog>
  );
}
