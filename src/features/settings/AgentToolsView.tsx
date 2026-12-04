import { Bot } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api";
import { AppSwitch } from "../../components/AppSwitch";
import type { ClientSidebarView } from "../../types";
import { AgentToolHeader, CliCard, useCliManagement } from "./CliManagement";

export default function AgentToolsView({ active, desktopInstalled, hiddenClients, onClientVisibilityChange }: {
  active: boolean;
  desktopInstalled: boolean;
  hiddenClients: ReadonlySet<string>;
  onClientVisibilityChange: (client: ClientSidebarView, visible: boolean) => void;
}) {
  const { t } = useTranslation("common");
  const { t: tSettings } = useTranslation("settings");
  const codexCli = useCliManagement("codex", active);
  const claudeCli = useCliManagement("claude", active);
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!active || !desktopInstalled) return;
    let cancelled = false;
    void api.claudeDesktopGetStatus().then(({ version }) => {
      if (!cancelled) setDesktopVersion(version);
    }).catch((error) => console.warn("Claude Desktop version read failed", error));
    return () => { cancelled = true; };
  }, [active, desktopInstalled]);
  const sidebarControl = (client: ClientSidebarView, name: string) => (
    <>
      <span aria-hidden="true">{tSettings("cli.sidebarVisibility")}</span>
      <AppSwitch size="sm" checked={!hiddenClients.has(client)} onCheckedChange={(visible) => onClientVisibilityChange(client, visible)} label={tSettings("cli.showInSidebar", { client: name })} />
    </>
  );
  const desktopName = t("nav.groupClaudeDesktop");
  const tools = [
    { installed: codexCli.status ? codexCli.status.installation !== "missing" : null, card: <CliCard key="codex" client="codex" management={codexCli} sidebarControl={sidebarControl("codexProfiles", t("nav.groupCodex"))} /> },
    { installed: claudeCli.status ? claudeCli.status.installation !== "missing" : null, card: <CliCard key="claude" client="claude" management={claudeCli} sidebarControl={sidebarControl("claudeProfiles", t("nav.groupClaude"))} /> },
    { installed: desktopInstalled, card: (
      <article key="claude-desktop" className="panel cli-card">
        <AgentToolHeader name={desktopName} icon="/claude.svg" version={desktopInstalled ? desktopVersion : null} />
        <div className="cli-card__controls">{sidebarControl("claudeDesktopProfiles", desktopName)}</div>
      </article>
    ) },
  ];
  const groups = [
    { installed: true, label: "cli.installed" },
    { installed: false, label: "cli.notInstalled" },
    { installed: null, label: "cli.installationUnknown" },
  ] as const;
  return <section className="apple-scroll-page mx-auto w-full max-w-none">
    <header className="apple-page-bar">
      <div className="management-page-title">
        <span className="settings-icon-tile grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-accent"><Bot className="h-[18px] w-[18px]" strokeWidth={2} aria-hidden="true" /></span>
        <h1 className="apple-title management-page-title__label"><span>{t("nav.agentTools")}</span></h1>
      </div>
    </header>
    <div className="apple-edit-content">
      <div className="agent-tools-list">
        {groups.flatMap(({ installed, label }) => {
          const cards = tools.filter((tool) => tool.installed === installed).map(({ card }) => card);
          return cards.length ? [<h2 key={label} className="agent-tools-group-title setting-title muted">{tSettings(label)}</h2>, ...cards] : [];
        })}
      </div>
    </div>
  </section>;
}
