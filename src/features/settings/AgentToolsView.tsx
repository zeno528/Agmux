import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api";
import { AppSwitch } from "../../components/AppSwitch";
import type { ClientSidebarView } from "../../types";
import { AgentToolHeader, CliCard, type useCliManagement } from "./CliManagement";

export default function AgentToolsView({ active, codexCli, claudeCli, desktopInstalled, hiddenClients, onClientVisibilityChange }: {
  active: boolean;
  codexCli: ReturnType<typeof useCliManagement>;
  claudeCli: ReturnType<typeof useCliManagement>;
  desktopInstalled: boolean;
  hiddenClients: ReadonlySet<string>;
  onClientVisibilityChange: (client: ClientSidebarView, visible: boolean) => void;
}) {
  const { t } = useTranslation("common");
  const { t: tSettings } = useTranslation("settings");
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!active || !desktopInstalled) return;
    let cancelled = false;
    void api.claudeDesktopGetStatus().then(({ version }) => {
      if (!cancelled) setDesktopVersion(version);
    }).catch((error) => console.warn("Claude Desktop version read failed", error));
    return () => { cancelled = true; };
  }, [active, desktopInstalled]);
  const sidebarControl = (client: ClientSidebarView, name: string) => {
    const label = tSettings("cli.showInSidebar", { client: name });
    return <AppSwitch size="sm" checked={!hiddenClients.has(client)} onCheckedChange={(visible) => onClientVisibilityChange(client, visible)} label={label} title={label} />;
  };
  const desktopName = t("nav.groupClaudeDesktop");
  return <div className="apple-group apple-list-card">
    <CliCard client="codex" management={codexCli} sidebarControl={sidebarControl("codexProfiles", t("nav.groupCodex"))} />
    <CliCard client="claude" management={claudeCli} sidebarControl={sidebarControl("claudeProfiles", t("nav.groupClaude"))} />
    <article className="apple-list-row cli-card">
      <AgentToolHeader name={desktopName} icon="/claude.svg" version={desktopInstalled ? desktopVersion : null}>
        {desktopInstalled ? null : <p className="setting-description">{tSettings("cli.notInstalled")}</p>}
      </AgentToolHeader>
      <div className="cli-card__controls">{sidebarControl("claudeDesktopProfiles", desktopName)}</div>
    </article>
  </div>;
}
