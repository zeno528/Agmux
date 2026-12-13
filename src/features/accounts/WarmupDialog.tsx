import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api";
import { useFeedback } from "../../app/Feedback";
import { AppDialog } from "../../components/AppDialog";
import { AppSegmentedControl } from "../../components/AppSegmentedControl";
import type { WarmupPlan, WarmupSchedule } from "../../types";

const modes = ["off", "daily", "smart"] as const;
const clock = (minutes: number) => [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, "0")).join(":");
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export function WarmupDialog({ source, accountId, login, onClose }: {
  source: "desktop" | "oauth"; accountId: string; login: string; onClose: () => void;
}) {
  const { t, i18n } = useTranslation("settings");
  const feedback = useFeedback();
  const [plan, setPlan] = useState<WarmupPlan | null>();
  const [mode, setMode] = useState<typeof modes[number]>("off");
  const [start, setStart] = useState("07:00");
  const [end, setEnd] = useState("23:00");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api.authWarmupPlan(source, accountId).then((value) => {
      if (cancelled) return;
      setPlan(value);
      if (!value) return;
      setMode(value.schedule.mode);
      setStart(clock(value.schedule.start));
      if (value.schedule.mode === "smart") setEnd(clock(value.schedule.end));
    }, (error) => {
      if (!cancelled) { feedback.error(String(error)); onClose(); }
    });
    return () => { cancelled = true; };
  }, [source, accountId]);

  const invalid = mode === "smart" && start === end;
  const save = async () => {
    const schedule: WarmupSchedule | null = mode === "off" ? null : mode === "daily"
      ? { mode, start: minutes(start) }
      : { mode, start: minutes(start), end: minutes(end) };
    setSaving(true);
    try { await api.authSetWarmupPlan(source, accountId, schedule); onClose(); }
    catch (error) { feedback.error(String(error)); setSaving(false); }
  };

  const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(i18n.language, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  if (plan === undefined) return null;
  const unchanged = plan && mode === plan.schedule.mode && start === clock(plan.schedule.start)
    && (plan.schedule.mode === "daily" || end === clock(plan.schedule.end));
  return <AppDialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}
    title={t("warmup.title")} description={login} className="max-w-md"
    footer={<>
      <button type="button" className="apple-action-button" disabled={saving} onClick={onClose}>{t("warmup.cancel")}</button>
      <button type="button" className="apple-action-button app-button--primary" disabled={saving || invalid || (mode !== "off" && !start) || (mode === "smart" && !end)} onClick={() => void save()}>{t("warmup.save")}</button>
    </>}>
    <div className="flex flex-col gap-4">
      <AppSegmentedControl className="h-9 w-full" label={t("warmup.title")} selectedIndex={modes.indexOf(mode)}>
        {modes.map((item) => <button key={item} type="button" aria-pressed={mode === item} disabled={saving} onClick={() => setMode(item)}>{t(`warmup.${item}`)}</button>)}
      </AppSegmentedControl>
      {mode !== "off" && <>
        <div className="flex gap-3">
          <label className="flex flex-1 flex-col gap-1 text-sm">{t(mode === "daily" ? "warmup.time" : "warmup.start")}
            <input type="time" className="app-input" value={start} disabled={saving} onChange={(event) => setStart(event.target.value)} />
          </label>
          {mode === "smart" && <label className="flex flex-1 flex-col gap-1 text-sm">{t("warmup.end")}
            <input type="time" className="app-input" value={end} disabled={saving} onChange={(event) => setEnd(event.target.value)} />
          </label>}
        </div>
        {invalid && <p role="alert" className="text-sm text-(--danger)">{t("warmup.invalid")}</p>}
        <div className="setting-description space-y-1">
          <p>{t(mode === "daily" ? "warmup.dailyHint" : "warmup.smartHint")}</p>
          <p>{t("warmup.note")}</p>
        </div>
        {plan && <div className="space-y-1 text-sm">
          {plan.last_success && <div className="flex justify-between">{t("warmup.last")}<span>{date(plan.last_success)}</span></div>}
          {plan.paused ? <p>{t("warmup.paused")}</p> : plan.failures > 0 ? <p>{t("warmup.failed")}</p> : null}
          {unchanged && !plan.paused && plan.next_check > 0 &&
            <div className="flex justify-between">{t("warmup.next")}<span>{date(plan.next_check)}</span></div>}
        </div>}
      </>}
    </div>
  </AppDialog>;
}
