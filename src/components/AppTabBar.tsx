import type { ReactNode } from "react";

/** 页面视图导航与客户端筛选共用的顶部标签栏。 */
export function AppTabBar<T extends string>({ items, selected, onSelect, label, disabled, filter = false }: {
  items: readonly { id: T; label: string; icon?: ReactNode; count?: ReactNode; applied?: boolean; ariaLabel?: string }[];
  selected: T | null;
  onSelect: (id: T) => void;
  label: string;
  disabled?: boolean;
  filter?: boolean;
}) {
  const Container = filter ? "div" : "nav";
  return <Container className="app-tab-bar" role={filter ? "group" : undefined} aria-label={label}>
    {items.map((item) => <button
      key={item.id}
      type="button"
      className="app-tab"
      data-applied={item.applied || undefined}
      aria-current={!filter && selected === item.id ? "page" : undefined}
      aria-pressed={filter ? selected === item.id : undefined}
      aria-label={item.ariaLabel}
      title={item.ariaLabel}
      disabled={disabled}
      onClick={() => onSelect(item.id)}
    >
      {item.icon}
      <span className="app-tab__label" data-label={item.label}><span>{item.label}</span></span>
      {item.count != null ? <span className="app-tab__count">{item.count}</span> : null}
    </button>)}
  </Container>;
}
