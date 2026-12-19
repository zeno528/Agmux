import { Activity, ChevronLeft, CircleAlert, CircleCheck, Settings2, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveShortcut } from "../../app/saveShortcut";
import { api } from "../../api";
import { useFeedback } from "../../app/Feedback";
import { AppDialog } from "../../components/AppDialog";
import { AppDisclosure } from "../../components/AppDisclosure";
import { AppTabBar } from "../../components/AppTabBar";
import { EmptyStateCard } from "../../components/EmptyStateCard";
import { ProfileIconTile } from "../../components/ProfileIconTile";
import type { ClaudeDesktopDiagnostics as Diagnostics, ClaudeDesktopModelUsage, ClaudeDesktopProfileSummary, ClaudeDesktopRequestInfo } from "../../types";

const number = (value: number | null) => value === null ? "—" : value.toLocaleString();
const pair = (first: number | null, second: number | null) => `${number(first)} / ${number(second)}`;
const requestFailed = ({ outcome }: ClaudeDesktopRequestInfo) =>
  outcome !== "completed" && outcome !== "pending" && outcome !== "cancelled";

export function summarizeModelUsage(models: ClaudeDesktopModelUsage[]) {
  return models.reduce((total, model) => ({
    requests: total.requests + model.requests,
    completed: total.completed + model.completed,
    failed: total.failed + model.failed,
    cancelled: total.cancelled + model.cancelled,
    reported: total.reported + model.usage_reported,
    input: model.tokens.input_tokens === null ? total.input : (total.input ?? 0) + model.tokens.input_tokens,
    output: model.tokens.output_tokens === null ? total.output : (total.output ?? 0) + model.tokens.output_tokens,
  }), { requests: 0, completed: 0, failed: 0, cancelled: 0, reported: 0, input: null as number | null, output: null as number | null });
}

export function connectionStatus(data: Pick<Diagnostics, "mode" | "active_name" | "live_matches" | "gateway_running">) {
  if (!data.active_name) return "notApplied";
  if (!data.live_matches) return "mismatched";
  if (data.mode === "direct") return "directReady";
  return data.gateway_running ? "gatewayReady" : "stopped";
}

export function groupRoutesByProvider(routes: Diagnostics["routes"]) {
  const groups = new Map<string, Diagnostics["routes"]>();
  for (const route of routes) {
    const key = route.provider_id ?? route.desktop_model;
    const group = groups.get(key);
    if (group) group.push(route);
    else groups.set(key, [route]);
  }
  return groups;
}

function GatewaySettings({ port, onSaved }: { port: number; onSaved: (changedLive: boolean) => void }) {
  const { t } = useTranslation("claudeDesktop");
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const nextPort = Number(draft);
  const canSave = !saving && Number.isInteger(nextPort) && nextPort >= 1024 && nextPort <= 65535 && nextPort !== port;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      const changedLive = await api.claudeDesktopSetGatewayPort(nextPort);
      setDraft(null);
      onSaved(changedLive);
    } catch (error) {
      setError(String(error));
    } finally {
      setSaving(false);
    }
  };

  return <AppDialog
    open={draft !== null}
    onOpenChange={(next) => {
      if (saving) return;
      setError("");
      setDraft(next ? String(port || "") : null);
    }}
    trigger={<button type="button" className="apple-action-button flex items-center gap-1.5"><Settings2 size={15} aria-hidden="true" />{t("diagnostics.gatewaySettings")}</button>}
    title={t("diagnostics.gatewaySettings")}
    description={t("diagnostics.portHint")}
    initialFocusRef={input}
    footer={<>
      <button type="button" className="apple-action-button" disabled={saving} onClick={() => setDraft(null)}>{t("dialog.cancel", { ns: "profiles" })}</button>
      <button aria-keyshortcuts={saveShortcut} type="submit" form="desktop-gateway-settings" className="apple-action-button app-button--primary" disabled={!canSave}>{t("diagnostics.savePort")}</button>
    </>}
  >
    <form id="desktop-gateway-settings" className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label htmlFor="desktop-gateway-port" className="setting-title">{t("diagnostics.localPort")}</label>
      <input ref={input} id="desktop-gateway-port" type="number" min={1024} max={65535} required value={draft ?? ""} placeholder={t("diagnostics.automaticPort")} onChange={(event) => { setDraft(event.target.value); setError(""); }} disabled={saving} aria-invalid={Boolean(error)} className="app-input" />
      {error ? <p className="setting-description" role="alert">{error}</p> : null}
    </form>
  </AppDialog>;
}

function GatewayActivity({ activity }: { activity: Diagnostics["activity"] }) {
  const { t } = useTranslation("claudeDesktop");
  const [tab, setTab] = useState<"requests" | "usage">("requests");
  const [onlyFailures, setOnlyFailures] = useState(false);
  const totals = summarizeModelUsage(activity.models);
  const pending = totals.requests - totals.completed - totals.failed - totals.cancelled;
  const failures = activity.requests.filter(requestFailed);
  const requests = onlyFailures ? failures : activity.requests;
  const showingRequests = tab === "requests";

  return <section aria-labelledby="desktop-activity-title" className="panel desktop-diagnostics__panel desktop-diagnostics__activity">
    <header className="desktop-diagnostics__heading">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="desktop-activity-title" className="title-sm">{t("diagnostics.session")}</h2>
        <AppTabBar items={[{ id: "requests", label: t("diagnostics.requests") }, { id: "usage", label: t("diagnostics.usage") }]} selected={tab} onSelect={setTab} label={t("diagnostics.details")} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {showingRequests && (failures.length > 0 || onlyFailures) ? <label className="desktop-diagnostics__filter"><input type="checkbox" checked={onlyFailures} onChange={(event) => setOnlyFailures(event.target.checked)} />{t("diagnostics.onlyFailures", { count: failures.length })}</label> : null}
        {activity.started_at_ms !== null ? <span className="desktop-diagnostics__meta">{t("diagnostics.since", { time: new Date(activity.started_at_ms).toLocaleTimeString() })}</span> : null}
      </div>
    </header>
    {tab === "usage" && totals.requests > 0 ? <dl className="desktop-diagnostics__totals">
      <div><dt>{t("diagnostics.totalCalls")}</dt><dd>{number(totals.requests)}</dd></div>
      <div><dt>{t("diagnostics.completedCalls")}</dt><dd>{number(totals.completed)}</dd></div>
      <div><dt>{t("diagnostics.failedCalls")}</dt><dd>{number(totals.failed)}</dd></div>
      {pending > 0 ? <div><dt>{t("diagnostics.outcomes.pending")}</dt><dd>{number(pending)}</dd></div> : null}
      {totals.cancelled > 0 ? <div><dt>{t("diagnostics.outcomes.cancelled")}</dt><dd>{number(totals.cancelled)}</dd></div> : null}
      <div><dt>{t("diagnostics.inputOutput")}</dt><dd>{pair(totals.input, totals.output)}</dd></div>
    </dl> : null}
    {(showingRequests ? requests.length : activity.models.length) > 0 ? <div className="desktop-diagnostics__table-scroll">
      {showingRequests ? <table className="desktop-diagnostics__table" aria-label={t("diagnostics.requests")}>
        <thead><tr><th scope="col">{t("diagnostics.time")}</th><th scope="col">{t("diagnostics.model")}</th><th scope="col">{t("diagnostics.result")}</th><th scope="col" className="desktop-diagnostics__numeric">{t("diagnostics.latency")}</th><th scope="col" className="desktop-diagnostics__numeric">{t("diagnostics.inputOutput")}</th></tr></thead>
        <tbody className="divide-y divide-[var(--diagnostics-divider)]">{requests.map((event, index) => <tr key={`${event.at_ms}-${index}`}>
          <td className="desktop-diagnostics__time">{new Date(event.at_ms).toLocaleTimeString()}</td>
          <td><div className="desktop-diagnostics__identity">{event.route?.label ?? t("diagnostics.local")}</div><div className="desktop-diagnostics__meta">{event.route?.upstream_model ?? event.path}</div></td>
          <td><span className={event.outcome === "completed" ? "text-success" : requestFailed(event) ? "text-[var(--warning)]" : undefined}>{t(`diagnostics.outcomes.${event.outcome}`)}</span>{event.status !== null ? <div className="desktop-diagnostics__meta">{t(event.upstream_status === null ? "diagnostics.localStatus" : "diagnostics.upstreamStatus", { status: event.upstream_status ?? event.status })}</div> : null}</td>
          <td className="desktop-diagnostics__numeric" title={event.header_ms === null ? undefined : t("diagnostics.headersAfter", { time: event.header_ms })}>{pair(event.first_chunk_ms, event.duration_ms)}</td>
          <td className="desktop-diagnostics__numeric">{pair(event.usage.input_tokens, event.usage.output_tokens)}</td>
        </tr>)}</tbody>
      </table> : <table className="desktop-diagnostics__table" aria-label={t("diagnostics.usage")}>
        <thead><tr><th scope="col">{t("diagnostics.model")}</th><th scope="col" className="desktop-diagnostics__numeric">{t("diagnostics.totalCalls")}</th><th scope="col" className="desktop-diagnostics__numeric">{t("diagnostics.inputOutput")}</th><th scope="col" className="desktop-diagnostics__numeric">{t("diagnostics.cachePair")}</th></tr></thead>
        <tbody className="divide-y divide-[var(--diagnostics-divider)]">{activity.models.map(({ route, requests, completed, failed, tokens }) => <tr key={route.desktop_model}>
          <td><div className="desktop-diagnostics__identity">{route.label}</div><code className="desktop-diagnostics__meta">{route.desktop_model}</code></td>
          <td className="desktop-diagnostics__numeric">{number(requests)}<div className="desktop-diagnostics__meta">{t("diagnostics.modelOutcome", { completed, failed })}</div></td>
          <td className="desktop-diagnostics__numeric">{pair(tokens.input_tokens, tokens.output_tokens)}</td>
          <td className="desktop-diagnostics__numeric">{pair(tokens.cache_read_input_tokens, tokens.cache_creation_input_tokens)}</td>
        </tr>)}</tbody>
      </table>}
      <p className="desktop-diagnostics__meta desktop-diagnostics__footnote">{showingRequests ? t("diagnostics.requestScope") : <>{t("diagnostics.reported", { reported: totals.reported })} · {t("diagnostics.usageScope")}</>}</p>
    </div> : <p className="desktop-diagnostics__meta">{t(showingRequests ? onlyFailures ? "diagnostics.noFailures" : "diagnostics.noRequests" : "diagnostics.noUsage")}</p>}
  </section>;
}

export default function ClaudeDesktopDiagnostics({ profiles, activeId, restarting, onRestart, onBack, restoreAvailable, onRestore }: {
  profiles: ClaudeDesktopProfileSummary[];
  activeId: string | null;
  restarting: boolean;
  onRestart: () => Promise<boolean>;
  onBack: () => void;
  restoreAvailable: boolean;
  onRestore: () => void;
}) {
  const { t } = useTranslation("claudeDesktop");
  const feedback = useFeedback();
  const [data, setData] = useState<Diagnostics | null>(null);
  const [error, setError] = useState("");
  const [routesOpen, setRoutesOpen] = useState(false);
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);

  const refresh = () => setRefreshEpoch((value) => value + 1);
  useEffect(() => {
    let alive = true;
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const next = await api.claudeDesktopGetDiagnostics();
        if (alive) { setData(next); setError(""); setUpdatedAt(new Date()); }
      } catch (error) {
        if (alive) setError(String(error));
      } finally { pending = false; }
    };
    void load();
    const timer = window.setInterval(() => void load(), 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [refreshEpoch]);

  const restart = async () => {
    if (await onRestart()) {
      setRestartRequired(false);
      refresh();
    }
  };

  const status = data && connectionStatus(data);
  const ready = status === "gatewayReady" || status === "directReady";
  const StatusIcon = ready ? CircleCheck : CircleAlert;
  const direct = data?.mode === "direct";
  const live = data?.live_gateway;
  const showLocal = data && !direct && data.gateway_port > 0 && (!data.live_matches || !live);
  const profilesById = new Map(profiles.map((profile) => [profile.id, profile]));
  const providerIcon = activeId ? profilesById.get(activeId)?.icon : null;
  const aggregate = data?.mode === "aggregate";
  const routeGroups = aggregate ? groupRoutesByProvider(data.routes) : null;
  const routes = routeGroups ? [...routeGroups.values()].flat() : data?.routes ?? [];
  const otherProviders = routeGroups ? [...routeGroups.keys()]
    .flatMap((id) => id !== activeId ? profilesById.get(id) ?? [] : []) : [];
  const hosts = [...new Set(data?.routes.map((route) => route.host))];
  const showSource = aggregate || hosts.length > 1;

  return <section className="apple-edit-page desktop-diagnostics mx-auto flex w-full max-w-none flex-col">
    <div className="apple-page-bar apple-edit-toolbar apple-edit-toolbar--header">
      <h1><button type="button" className="apple-page-header apple-back-button" aria-label={t("edit.back", { ns: "profiles" })} onClick={onBack}>
        <ChevronLeft className="h-4 w-4 shrink-0 text-accent" strokeWidth={2} aria-hidden="true" />
        <span className="apple-title">{t("diagnostics.title")}</span>
      </button></h1>
      <div className="flex flex-wrap items-center gap-2">
        {/* 接入级的两个常驻控制：切回官方推理罕用、放左；网关设置常规、放右。置灰时用 title 说明原因 */}
        <button type="button" className="apple-action-button" disabled={!restoreAvailable} title={restoreAvailable ? t("status.restoreTitle") : t("status.restoreUnavailable")} onClick={onRestore}>
          <Undo2 size={15} aria-hidden="true" />{t("status.restoreOfficial")}
        </button>
        {data ? <GatewaySettings port={data.gateway_port} onSaved={(changedLive) => {
          if (changedLive) setRestartRequired(true);
          else feedback.success(t("diagnostics.portConfigured"));
          refresh();
        }} /> : null}
      </div>
    </div>
    <div className="apple-edit-content">
      <div className="apple-edit-surface desktop-diagnostics__content">
        {error ? <div className="desktop-diagnostics__error" role="alert"><div><p>{error}</p>{updatedAt ? <p className="desktop-diagnostics__meta">{t("diagnostics.lastUpdated", { time: updatedAt.toLocaleTimeString() })}</p> : null}</div><button type="button" className="apple-action-button" onClick={refresh}>{t("diagnostics.retry")}</button></div> : null}
        {!data && !error ? <EmptyStateCard loading icon={<Activity size={20} />}>{null}</EmptyStateCard> : null}
        {data && status ? <>
          <section className="panel desktop-diagnostics__panel" aria-labelledby="desktop-connection-title">
            <header className="desktop-diagnostics__heading">
              <div className="flex items-center gap-2">
                <StatusIcon size={18} className={ready ? "text-success" : status === "notApplied" ? "muted" : "text-[var(--warning)]"} aria-hidden="true" />
                <h2 id="desktop-connection-title" className="title-md" aria-live="polite">{t(`diagnostics.${status}`)}</h2>
              </div>
              {data.active_name ? <span className="apple-chip">{t(`modes.${data.mode}`)}</span> : null}
            </header>
            {restartRequired ? <div className="desktop-diagnostics__heading desktop-diagnostics__restart" role="status"><p className="setting-description">{t("diagnostics.portSaved")}</p><button type="button" className="apple-action-button" disabled={restarting} onClick={() => void restart()}>{t("status.restartButton")}</button></div> : null}
            {data.active_name || live || showLocal ? <dl className="desktop-diagnostics__facts">
              {data.active_name ? <div>
                <dt>{t(aggregate ? "diagnostics.appliedProviders" : "diagnostics.targetNode")}</dt>
                <dd className="desktop-diagnostics__fact-value">
                  <ProfileIconTile name={data.active_name} icon={providerIcon ?? null} size="xs" />
                  {data.active_name}
                  {aggregate ? <span className="desktop-diagnostics__meta">{t("diagnostics.defaultProvider")}</span> : null}
                  {otherProviders.map(({ id, name, icon }) => <span key={id} role="img" aria-label={name} title={name}><ProfileIconTile name={name} icon={icon} size="xs" /></span>)}
                </dd>
                {hosts.length === 1 ? <dd className="desktop-diagnostics__meta">{hosts[0]}</dd> : null}
              </div> : null}
              {live ? <div>
                <dt>{t("diagnostics.desktopAddress")}</dt>
                <dd className="desktop-diagnostics__fact-value"><code>127.0.0.1:{live.port}</code></dd>
                <dd className="desktop-diagnostics__meta">{t(`diagnostics.gatewayStatus.${live.status}`)}</dd>
              </div> : null}
              {showLocal ? <div>
                <dt>{t("diagnostics.gatewayNode")}</dt>
                <dd className="desktop-diagnostics__fact-value"><code>127.0.0.1:{data.gateway_port}</code></dd>
                <dd className="desktop-diagnostics__meta">{t(data.gateway_running ? "diagnostics.running" : "diagnostics.stopped")}</dd>
              </div> : null}
            </dl> : null}
            {direct && ready ? <p className="setting-description">{t("diagnostics.directScope")}</p> : null}
            {status === "notApplied" || status === "mismatched" ? <p className="setting-description">{t("diagnostics.applyHint")}</p> : null}
            {status === "stopped" ? <p className="setting-description">{t("diagnostics.stoppedHint")}</p> : null}
            {!direct && data.routes.length ? <AppDisclosure open={routesOpen} onOpenChange={setRoutesOpen} className="desktop-diagnostics__routes border-t border-[var(--diagnostics-divider)]" summary={<><span className="setting-title">{t("diagnostics.routes")}</span><span className="desktop-diagnostics__meta">{data.routes.length}</span></>}>
              <table className="desktop-diagnostics__table desktop-diagnostics__mapping" aria-label={t("diagnostics.routes")}>
                <thead><tr>
                  <th scope="col">{t("diagnostics.desktopModelId")}</th>
                  <th scope="col">{t("diagnostics.upstreamModelId")}</th>
                  {showSource ? <th scope="col">{t("diagnostics.routeSource")}</th> : null}
                </tr></thead>
                <tbody className="divide-y divide-[var(--diagnostics-divider)]">{routes.map((route) => {
                  const repeatedModel = ` / ${route.upstream_model}`;
                  const source = route.label.endsWith(repeatedModel) ? route.label.slice(0, -repeatedModel.length) : route.label;
                  const provider = route.provider_id ? profilesById.get(route.provider_id) : undefined;
                  return <tr key={route.desktop_model}>
                    <td><code>{route.desktop_model}</code></td>
                    <td title={route.label}><code>{route.upstream_model}</code></td>
                    {showSource ? <td>
                      <div className="desktop-diagnostics__source">
                        {aggregate ? <ProfileIconTile name={provider?.name ?? source} icon={provider?.icon ?? null} size="xs" /> : null}
                        <span>{source}{hosts.length > 1 ? <span className="desktop-diagnostics__meta"> · {route.host}</span> : null}</span>
                      </div>
                    </td> : null}
                  </tr>;
                })}</tbody>
              </table>
            </AppDisclosure> : null}
          </section>
          {!direct ? <GatewayActivity activity={data.activity} /> : null}
        </> : null}
      </div>
    </div>
  </section>;
}
