import { Activity, ArrowRight, Check, Layers2, Play, Plus, Plug, RefreshCw, Route } from "lucide-react";
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { DndContext, DragOverlay, closestCenter } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { createPortal } from "react-dom";
import { api } from "../../api";
import { AppSegmentedControl } from "../../components/AppSegmentedControl";
import { AppTooltip } from "../../components/AppTooltip";
import { AppSelect } from "../../components/AppSelect";
import { EmptyStateCard } from "../../components/EmptyStateCard";
import { LoadingSpinner } from "../../components/LoadingSpinner";
import { getCachedClaudeDesktopProfiles, loadClaudeDesktopProfiles, setClaudeDesktopProfilesCache } from "../../app/managementDataCache";
import { connectionErrorMessage, connectionExceptionMessage, missingProviderFields } from "../profiles/connectionText";
import { useFeedback } from "../../app/Feedback";
import { SyncFailureIndicator } from "../../components/SyncFailureIndicator";
import SortableCard, { CardDragPreview } from "../../components/SortableCard";
import { useCardDragReorder } from "../../components/useCardDragReorder";
import { ProfileCardActions, ProfileCardContent } from "../profiles/ProfileCard";
import { codexActionFor } from "../codex/CodexProfilesView";
import ClaudeDesktopProfileEdit from "./ClaudeDesktopProfileEdit";
import ClaudeDesktopDiagnostics from "./ClaudeDesktopDiagnostics";
import type { ClaudeDesktopAppStatus, ClaudeDesktopMode, ClaudeDesktopProfileDetail, ClaudeDesktopProfileSummary, ProfileBalanceInfo, SyncFailure } from "../../types";
import { applyProfileWithConfirmation } from "../profiles/applyProfile";
import { useProfileBalance } from "../profiles/useProfileBalance";
import { claudeBalanceQueryKinds } from "../../presets";

function cardProfile(profile: ClaudeDesktopProfileSummary) {
  return {
    name: profile.name,
    icon: profile.icon,
    kind: "third_party" as const,
    provider: profile.kind ?? null,
    plan_type: null,
    admin_url: profile.admin_url,
    show_balance: profile.show_balance,
  };
}

function ClaudeDesktopProfileCard({ profile, active, live, reapply, busy, testing, activationEpoch, coldStart, balanceCache, onEdit, onApply, onDuplicate, onTest, onRemove, member, onMember, defaultMember, savingMembers }: {
  /** 当前标签模式已生效且这张卡就是生效项——只有这时整卡才高亮；active 仍表示"是否在用"，驱动按钮、删除保护与余额轮询。 */
  live: boolean;
  member?: boolean;
  savingMembers: boolean;
  defaultMember?: boolean;
  onMember?: () => void;
  profile: ClaudeDesktopProfileSummary;
  active: boolean;
  reapply: boolean;
  activationEpoch: number;
  coldStart: boolean;
  balanceCache: Record<string, ProfileBalanceInfo>;
  onApply?: () => void;
  busy: boolean;
  testing: boolean;
  onEdit: () => void;
  onDuplicate: () => void;
  onTest: () => void;
  onRemove: () => void;
}) {
  const feedback = useFeedback();
  const { t: tProfiles } = useTranslation("profiles");
  const { t: tDesktop } = useTranslation("claudeDesktop");
  const supportsBalance = claudeBalanceQueryKinds.has(profile.kind ?? "");
  const balance = useProfileBalance({
    profileId: profile.id,
    showBalance: profile.show_balance,
    supportsBalance,
    hasEndpoint: Boolean(profile.base_url?.trim()),
    hasCredential: profile.has_key,
    active,
    activationEpoch,
    coldStart,
    cachedBalance: balanceCache[profile.id],
    source: "claude-desktop",
  });
  const titleBadge = defaultMember ? tDesktop("modes.defaultProvider")
    : active && profile.has_unapplied_changes ? tDesktop("modes.pending") : undefined;
  return (
    <SortableCard id={profile.id} active={live} onClick={onEdit} title={tProfiles("card.clickToEdit")} handleTitle={tProfiles("card.dragToReorder")}>
      <ProfileCardContent profile={cardProfile(profile)} titleBadge={titleBadge} balanceInfos={balance.balanceInfos} balanceError={balance.balanceError} balanceRefreshing={balance.balanceRefreshing} onRefreshBalance={balance.refreshBalance} onOpenAdmin={() => void api.openUrl(profile.admin_url!).catch((error) => feedback.error(String(error)))} />
      <ProfileCardActions active={active} reapply={reapply} busy={busy} testing={testing}
        modelControl={onMember ? (
          <label className="relative grid size-[var(--icon-button-size)] shrink-0 place-items-center has-[:disabled]:opacity-50"
            title={tDesktop("modes.include")} onMouseDown={(event) => event.stopPropagation()}>
            <input type="checkbox" className="peer size-4 appearance-none rounded-sm border-2 border-(--text-secondary) checked:border-accent checked:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              checked={Boolean(member)} disabled={busy} aria-disabled={savingMembers || undefined} onChange={onMember} aria-label={`${tDesktop("modes.include")} ${profile.name}`} />
            <Check className="pointer-events-none absolute text-white opacity-0 peer-checked:opacity-100" size={12} strokeWidth={3} aria-hidden="true" />
          </label>
        ) : undefined}
        onApply={onApply} onDuplicate={onDuplicate} onTest={onTest} onRemove={onRemove} />
    </SortableCard>
  );
}

interface ClaudeDesktopProfilesViewProps {
  activeId: string | null;
  status: ClaudeDesktopAppStatus;
  onChanged: () => Promise<void>;
  onMembersSaved: (members: string[]) => void;
  activationEpoch: number;
  coldStart: boolean;
  balanceCache: Record<string, ProfileBalanceInfo>;
  popEpoch: number;
  syncFailure: SyncFailure | undefined;
}

export function selectedAggregateMembers(status: Pick<ClaudeDesktopAppStatus, "members" | "selected_members">, activeId: string | null): string[] {
  return status.selected_members ?? [...new Set([...(activeId ? [activeId] : []), ...status.members])];
}

export default function ClaudeDesktopProfilesView({ activeId, status, onChanged, onMembersSaved, activationEpoch, coldStart, balanceCache, popEpoch, syncFailure }: ClaudeDesktopProfilesViewProps) {
  const feedback = useFeedback();
  const { t } = useTranslation("claudeDesktop");
  const { t: tProfiles } = useTranslation("profiles");
  const { t: tClaude } = useTranslation("claude");
  const [mode, setMode] = useState<ClaudeDesktopMode>(status.mode);
  const [members, setMembers] = useState<string[]>(() => selectedAggregateMembers(status, activeId));
  // undefined 沿用已应用默认或首位成员，null 表示等待重新选择。
  const [defaultDraft, setDefaultDraft] = useState<string | null>();
  useEffect(() => { setMode(status.mode); }, [status.mode]);
  useEffect(() => { setMembers(selectedAggregateMembers(status, activeId)); }, [activeId, status.members.join("\0"), status.selected_members?.join("\0")]);
  const cached = getCachedClaudeDesktopProfiles();
  const [items, setItems] = useState<ClaudeDesktopProfileSummary[]>(cached ?? []);
  const [loaded, setLoaded] = useState(cached !== null);
  const [busy, setBusy] = useState<boolean | "members" | "apply">(false);
  // 与 Codex 同一套语义：点击时的运行状态决定这次是"启动"还是"重启"，图标与提示跟随它。
  const [desktopAction, setDesktopAction] = useState<ReturnType<typeof codexActionFor> | null>(null);
  const restarting = desktopAction !== null;
  const [editingProfile, setEditingProfile] = useState<ClaudeDesktopProfileSummary | null>(null);
  const [editDetail, setEditDetail] = useState<ClaudeDesktopProfileDetail | null>(null);
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const profiles = await loadClaudeDesktopProfiles(true);
      setItems(profiles);
      return profiles;
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setLoaded(true);
    }
  };

  useEffect(() => { void refresh(); }, [activationEpoch]);

  // 侧栏重复点击本视图 = 弹回一级（对齐 ClaudeProfilesView）。
  useEffect(() => {
    if (!popEpoch) return;
    setEditingProfile(null);
    setEditDetail(null);
    setCreatingProfile(false);
    setDiagnosticsOpen(false);
  }, [popEpoch]);

  const persistOrder = async (previous: ClaudeDesktopProfileSummary[], next: ClaudeDesktopProfileSummary[]) => {
    try {
      await api.claudeDesktopReorderProfiles(next.map((item) => item.id));
      setClaudeDesktopProfilesCache(next);
    } catch (error) {
      setItems(previous);
      feedback.error(String(error));
    }
  };
  const { sensors, dragPreview, onDragStart, onDragEnd, onDragCancel } = useCardDragReorder(items, setItems, persistOrder);

  const openEdit = async (profile: ClaudeDesktopProfileSummary) => {
    try {
      const detail = await api.claudeDesktopGetProfile(profile.id);
      setEditDetail(detail);
      setEditingProfile(profile);
    } catch (error) {
      feedback.error(String(error));
    }
  };

  const closeEdit = async (savedId?: string) => {
    setEditingProfile(null);
    setEditDetail(null);
    setCreatingProfile(false);
    const profiles = await refresh();
    if (savedId && profiles) {
      const saved = profiles.find(({ id }) => id === savedId);
      feedback.success(mode === "direct" && saved?.requires_routing
        ? t("modes.savedForRouting", { name: saved.name })
        : creatingProfile ? tProfiles("edit.providerAdded") : tProfiles("edit.providerUpdated"));
    }
    onChanged();
  };

  const restartDesktop = async () => {
    if (desktopAction) return false;
    setDesktopAction(codexActionFor(status.running));
    try {
      await api.claudeDesktopRestart();
      onChanged();
      return true;
    } catch (error) {
      feedback.error(String(error));
      return false;
    } finally {
      setDesktopAction(null);
    }
  };

  const restoreOfficial = async () => {
    if (busy) return;
    const confirmed = await feedback.confirm({
      title: t("status.restoreTitle"),
      description: t("status.restoreDescription"),
      confirmText: t("status.restoreOfficial"),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await api.claudeDesktopRestoreOfficial();
      feedback.success(t("status.restoreDone"));
      onChanged();
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  if (diagnosticsOpen) return <ClaudeDesktopDiagnostics profiles={items} activeId={activeId} restarting={restarting} onRestart={restartDesktop} onBack={() => setDiagnosticsOpen(false)} restoreAvailable={status.deployment_mode === "3p"} onRestore={() => void restoreOfficial()} />;

  if (creatingProfile || editingProfile) {
    return (
      <ClaudeDesktopProfileEdit
        profile={editingProfile}
        create={creatingProfile}
        initialDetail={editDetail}
        onBack={closeEdit}
      />
    );
  }

  const applyDesktopProfile = async (profile: ClaudeDesktopProfileSummary) => {
    if (busy) return;
    const nextMembers = mode === "aggregate"
      ? [...new Set([profile.id, ...members.filter((id) => items.some((item) => item.id === id))])]
      : status.members;
    setBusy(mode === "aggregate" ? "apply" : true);
    try {
      const applied = await applyProfileWithConfirmation(
        (overwrite) => api.claudeDesktopApplyProfile(profile.id, overwrite, mode, nextMembers),
        () => feedback.confirm({ title: t("writeback.overwriteTitle", { ns: "common" }), description: t("writeback.overwriteDescription", { ns: "common", file: "claude_desktop_config.json", name: profile.name }), confirmText: t("writeback.overwriteConfirm", { ns: "common" }), destructive: true }),
      );
      if (!applied) return;
      if (mode === "aggregate") setMembers(nextMembers);
      feedback.success(t("status.applyRestartHint"));
      await refresh();
      await onChanged();
      if (mode === "aggregate") setDefaultDraft(undefined);
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  const toggleMember = async (id: string) => {
    if (busy || restarting) return;
    const previous = members;
    const next = (members.includes(id) ? members.filter((member) => member !== id) : [...members, id])
      .filter((member) => items.some((item) => item.id === member));
    const nextDefault = next.length <= 1 ? undefined : id === selectedDefault?.id && !next.includes(id) ? null : defaultDraft;
    setBusy("members");
    setMembers(next);
    setDefaultDraft(nextDefault);
    try {
      await api.claudeDesktopSetMembers(next);
      onMembersSaved(next);
    } catch (error) {
      setMembers(previous);
      setDefaultDraft((current) => current === nextDefault ? defaultDraft : current);
      feedback.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  const duplicateProfile = async (profile: ClaudeDesktopProfileSummary) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.claudeDesktopDuplicateProfile(profile.id);
      feedback.success(tProfiles("feedback.providerDuplicated"));
      await refresh();
      onChanged();
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  const testProfile = async (profile: ClaudeDesktopProfileSummary) => {
    if (testingId) return;
    const missing = missingProviderFields(Boolean(profile.base_url?.trim()), Boolean(profile.has_key), tProfiles);
    if (missing) { feedback.warning(missing); return; }
    setTestingId(profile.id);
    try {
      const result = await api.claudeDesktopTestProfile(profile.id);
      if (!result.ok) feedback.error(tClaude("connectionFailed", { error: connectionErrorMessage(result, tProfiles) }));
      else feedback.success(tClaude("connectionOk", { latency: ` · ${result.latency_ms}ms` }));
    } catch (error) {
      feedback.error(tClaude("connectionFailed", { error: connectionExceptionMessage(error, tProfiles) }));
    } finally {
      setTestingId(null);
    }
  };

  const deleteProfile = async (profile: ClaudeDesktopProfileSummary) => {
    if (busy) return;
    const confirmed = await feedback.confirm({
      title: tProfiles("confirm.deleteTitle"),
      description: <Trans ns="profiles" i18nKey="confirm.deleteConfirm" values={{ name: profile.name }} components={{ strong: <strong /> }} />,
      confirmText: tProfiles("confirm.delete"),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await api.claudeDesktopDeleteProfile(profile.id);
      feedback.success(tProfiles("feedback.providerDeleted"));
      await refresh();
      onChanged();
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  const appliedMembers = [...new Set([...(activeId ? [activeId] : []), ...status.members])];
  const membershipChanged = members.length !== appliedMembers.length || members.some((id) => !appliedMembers.includes(id));
  const directItems = items.filter((profile) => !profile.requires_routing);
  const visibleItems = mode === "direct" ? directItems : items;
  const hiddenCount = items.length - visibleItems.length;
  const activeProfile = items.find(({ id }) => id === activeId);
  const showApplied = activeProfile && (mode !== status.mode || !visibleItems.includes(activeProfile));
  const routeLink = (
    <button type="button" className="inline-flex items-center gap-1 font-medium text-accent" onClick={() => setMode("route")}>
      {t("modes.viewRouting")}<ArrowRight size={14} aria-hidden="true" />
    </button>
  );
  const aggregate = mode === "aggregate";
  const selectedMembers = items.filter((profile) => members.includes(profile.id));
  const selectedDefault = defaultDraft === undefined
    ? selectedMembers.find((profile) => profile.id === activeId) ?? selectedMembers[0]
    : selectedMembers.find((profile) => profile.id === defaultDraft);
  const aggregateChanged = status.mode !== "aggregate" || membershipChanged || selectedDefault?.id !== activeId || Boolean(selectedDefault?.has_unapplied_changes);
  const aggregateApplied = !aggregateChanged && status.gateway_running;
  const aggregateAction = busy === "apply" ? "aggregateApplying" : aggregateApplied ? "aggregateApplied" : "applyAggregate";
  const modes = ["direct", "route", "aggregate"] as const;
  const icons = { direct: Plug, route: Route, aggregate: Layers2 };
  const savingMembers = busy === "members";
  const working = (busy !== false && !savingMembers) || restarting;
  const nextDesktopAction = codexActionFor(status.running);
  const desktopActionLabel = desktopAction ? t(`status.${desktopAction}ing`) : t(status.running ? "status.restartButton" : "status.startButton");

  return (
    <section className="apple-scroll-page mx-auto w-full max-w-none">
      <header className="apple-page-bar flex-wrap justify-between gap-4">
        <div className="provider-page-brand">
          <img src="/claude.svg" alt="" className="provider-page-brand__logo" draggable="false" />
          <span>{t("list.title")}</span>
          <span className="plan-badge">Beta</span>
          <SyncFailureIndicator failure={syncFailure} />
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 text-sm">
          <div className={`codex-status-control codex-status--${status.running ? "running" : "stopped"} text-xs font-medium`}>
            <span className="codex-status" role="status" aria-live="polite" aria-atomic="true" title={status.installed ? `${t("status.path")}: ${status.display_path}` : undefined}>
              <span className="codex-status__signal" aria-hidden="true"><span className="codex-status__signal-dot" /></span>
              {status.installed ? t(status.running ? "status.running" : "status.notRunning") : t("status.notInstalled")}
            </span>
            <button type="button" className="codex-status__action" disabled={!status.installed || working} title={desktopActionLabel} aria-label={desktopActionLabel} onClick={() => void restartDesktop()}>
              {desktopAction === "start" ? <LoadingSpinner size="md" /> : (desktopAction ?? nextDesktopAction) === "restart" ? <RefreshCw className={`h-4 w-4 ${desktopAction ? "animate-spin" : ""}`} strokeWidth={2} /> : <Play className="h-4 w-4" strokeWidth={2} />}
            </button>
          </div>
          <button type="button" className="apple-action-button apple-action-button--plain disabled:!opacity-100" disabled={working} onClick={() => setCreatingProfile(true)}>
            <Plus size={16} strokeWidth={2} aria-hidden="true" />{tProfiles("toolbar.addProvider")}
          </button>
        </div>
      </header>
      <div className="settings-tab-bar flex items-center gap-1">
        <AppSegmentedControl role="tablist" label={t("modes.label")} selectedIndex={modes.indexOf(mode)}
          className="h-[var(--toolbar-control-height)] w-96 max-w-full">
          {modes.map((id) => {
            const Icon = icons[id];
            return (
              <button key={id} type="button" role="tab" aria-selected={mode === id} className="apple-action-button" onClick={() => setMode(id)}>
                <Icon size={16} aria-hidden="true" />
                {t(`modes.${id}`)}
                {loaded && id !== "aggregate" ? <span className="muted tabular-nums">{id === "direct" ? directItems.length : items.length}</span> : null}
              </button>
            );
          })}
        </AppSegmentedControl>
        <AppTooltip label={t("modes.label")}>
          <div className="field-subtitle">{t("modes.label")}</div>
          {modes.map((id) => <p key={id} className="muted meta-xs"><strong className="font-semibold">{t(`modes.${id}`)}</strong>{" · "}{t(`modes.${id}Hint`)}</p>)}
        </AppTooltip>
        <button type="button" className="settings-tab ml-auto flex h-10 items-center gap-1.5 rounded-md px-3 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]" onClick={() => setDiagnosticsOpen(true)}>
          <Activity size={16} strokeWidth={2} aria-hidden="true" /><span>{t("diagnostics.title")}</span>
        </button>
      </div>
      <div className="apple-edit-content">
        <div className="mb-3 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
          <p className="muted">{t(`modes.${mode}Summary`)}</p>
          {showApplied ? <span className="truncate rounded-full bg-(--selection-bg) px-2.5 py-1 font-semibold" role="status">
            {t("modes.appliedMode", { mode: t(`modes.${status.mode}`), name: activeProfile.name })}
          </span> : null}
        </div>
        {activeId && status.mode !== "direct" && !status.gateway_running ? <p className="setting-description mb-4" role="status">{t("modes.gatewayStopped")}</p> : null}
        {!status.installed ? <p className="setting-description mb-4">{t("status.notInstalledHint")}</p> : null}
        {!loaded ? <EmptyStateCard icon={<Layers2 size={18} strokeWidth={2} />} loading>{null}</EmptyStateCard> : items.length === 0 ? (
          <EmptyStateCard icon={<Layers2 size={18} strokeWidth={2} />}>
            <p className="muted">{t("list.emptyHint")}</p>
          </EmptyStateCard>
        ) : !visibleItems.length ? (
          <EmptyStateCard icon={<Plug size={18} />}>
            <p className="muted">{t("modes.noDirect")}</p>
            {routeLink}
          </EmptyStateCard>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragCancel={onDragCancel} onDragEnd={onDragEnd}>
            <div className="profile-list relative space-y-[var(--gap-page)]">
              {aggregate ? (
                <div className="apple-group desktop-aggregate-summary flex items-center gap-4 px-5 py-2">
                  <div className="muted flex min-w-0 flex-1 items-center gap-2 text-sm" role="status">
                    <span className="shrink-0 whitespace-nowrap">{t("modes.memberCount", { count: selectedMembers.length })}</span>
                    {!selectedMembers.length ? <span className="truncate">{t("modes.chooseMembers")}</span> : aggregateChanged ? <span className="truncate">{t("modes.pending")}</span> : null}
                  </div>
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="field-label shrink-0 whitespace-nowrap">{t("modes.defaultProvider")}</span>
                    <div className="flex w-52 min-w-0">
                      <AppSelect value={selectedDefault?.id} disabled={working || !selectedMembers.length} placeholder={t("modes.chooseDefault")}
                        options={selectedMembers.map(({ id, name }) => ({ value: id, label: name }))} onChange={setDefaultDraft} />
                    </div>
                    <button type="button" className={`apple-action-button profile-apply-button desktop-aggregate-apply shrink-0 whitespace-nowrap${aggregateAction === "aggregateApplied" ? "" : " app-button--primary"}`}
                      data-applied={aggregateAction === "aggregateApplied" || undefined} disabled={working || aggregateApplied || !selectedDefault}
                      aria-disabled={savingMembers || undefined} aria-busy={busy === "apply" || undefined} aria-label={t(`modes.${aggregateAction}`)}
                      onClick={() => { if (selectedDefault) void applyDesktopProfile(selectedDefault); }}>
                      {(["applyAggregate", "aggregateApplying", "aggregateApplied"] as const).map((label) => (
                        <span key={label} className={label === aggregateAction ? undefined : "invisible"} aria-hidden="true">{t(`modes.${label}`)}</span>
                      ))}
                    </button>
                  </div>
                </div>
              ) : null}
              <SortableContext items={visibleItems.map((item) => item.id)} strategy={verticalListSortingStrategy}>
                {visibleItems.map((profile) => <ClaudeDesktopProfileCard key={profile.id} profile={profile}
                  active={profile.id === activeId} live={mode === status.mode && profile.id === activeId} reapply={mode !== status.mode || profile.has_unapplied_changes || (mode !== "direct" && !status.gateway_running)}
                  busy={working} testing={testingId === profile.id} activationEpoch={activationEpoch} coldStart={coldStart} balanceCache={balanceCache}
                  member={members.includes(profile.id)} savingMembers={savingMembers} onMember={aggregate ? () => void toggleMember(profile.id) : undefined}
                  defaultMember={aggregate && selectedDefault?.id === profile.id}
                  onEdit={() => void openEdit(profile)} onApply={aggregate ? undefined : () => void applyDesktopProfile(profile)} onDuplicate={() => void duplicateProfile(profile)} onTest={() => void testProfile(profile)} onRemove={() => void deleteProfile(profile)} />)}
              </SortableContext>
              {hiddenCount > 0 ? (
                <div className="muted flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm">
                  <span>{t("modes.requiresRouting", { count: hiddenCount })}</span>
                  {routeLink}
                </div>
              ) : null}
            </div>
            {createPortal(<DragOverlay dropAnimation={null}>{dragPreview ? <CardDragPreview card={dragPreview} /> : null}</DragOverlay>, document.body)}
          </DndContext>
        )}
      </div>
    </section>
  );
}
