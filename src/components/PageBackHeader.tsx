import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";

/** 编辑页共用的返回按钮，箭头和标题构成一个点击区域。 */
export function PageBackHeader({ label, onBack, disabled, children }: {
  label: string;
  onBack?: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return <button type="button" className="apple-page-header apple-back-button" aria-label={label} disabled={disabled} onClick={onBack}>
    <ChevronLeft size={16} strokeWidth={2} aria-hidden="true" />
    <span className="apple-back-button__content">{children}</span>
  </button>;
}
