import { AppTabBar } from "./AppTabBar";
import { SkillTargetLogo } from "./SkillTargetLogo";

export type ClientTarget = "codex" | "claude";

/** MCP 与插件页共用的客户端导航。 */
export function ClientTargetSwitch({ value, onChange, label, labels, badges }: {
  value: ClientTarget;
  onChange: (target: ClientTarget) => void;
  label: string;
  labels: Record<ClientTarget, string>;
  badges?: Partial<Record<ClientTarget, string | null>>;
}) {
  return <AppTabBar
    label={label}
    selected={value}
    onSelect={onChange}
    items={(["codex", "claude"] as const).map((target) => ({
      id: target,
      label: labels[target],
      icon: <SkillTargetLogo target={target} variant="title" />,
      count: badges?.[target] ? <span className="apple-count-badge" aria-hidden="true">{badges[target]}</span> : null,
    }))}
  />;
}
