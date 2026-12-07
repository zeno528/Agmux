import type { ReactNode } from "react";

interface ManagementPageTitleProps {
  icon: ReactNode;
  title: string;
  /** undefined = 加载中（暂不显示计数）；null = 该页不展示计数；数字 = 展示计数。 */
  count?: number | null;
  countLabel?: string;
  className?: string;
}

/** 插件、MCP、Skill 入口统一的标题 + 总数。 */
export function ManagementPageTitle({ icon, title, count, countLabel, className = "" }: ManagementPageTitleProps) {
  return (
    <span className={`management-page-title ${className}`}>
      {icon}
      <span className="apple-title management-page-title__label">
        <span>{title}</span>
        {typeof count === "number" ? <span className="management-page-title__count" title={countLabel} aria-label={countLabel}><span aria-hidden="true">·</span><span>{count}</span></span> : null}
      </span>
    </span>
  );
}
