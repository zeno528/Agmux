import type { ReactNode } from "react";
import { LoadingSpinner } from "./LoadingSpinner";

interface ManagementPageTitleProps {
  icon: ReactNode;
  title: string;
  /** undefined = 加载中（转圈）；null = 该页不展示计数；数字 = 展示计数。 */
  count?: number | null;
  countLabel?: string;
  loading?: boolean;
  loadingLabel?: string;
  className?: string;
}

/** 插件、MCP、Skill 入口统一的标题 + 总数。 */
export function ManagementPageTitle({ icon, title, count, countLabel, loading = count === undefined, loadingLabel, className = "" }: ManagementPageTitleProps) {
  return (
    <span className={`management-page-title ${className}`}>
      {icon}
      <span className="apple-title management-page-title__label">
        <span>{title}</span>
        {typeof count === "number" ? <span className="management-page-title__count" title={countLabel} aria-label={countLabel}><span aria-hidden="true">·</span><span>{count}</span></span> : null}
        {loading ? <span className="text-accent" role="status" aria-label={loadingLabel}><LoadingSpinner size="md" /></span> : null}
      </span>
    </span>
  );
}
