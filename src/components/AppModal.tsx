import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DialogSurface } from "./DialogSurface";

interface AppModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 无标题弹窗的无障碍名称：以 aria-label 代替 Dialog.Title */
  label: string;
  /** 是否允许 ESC / 点击空白处关闭；进行中的流程与全局确认弹窗传 false。 */
  dismissible?: boolean;
  className?: string;
  closeClassName?: string;
  children: ReactNode;
}

/** 自由布局卡片弹窗：复用全局基座，内容由 className 定制。 */
export function AppModal({ open, onOpenChange, label, dismissible = true, className = "", closeClassName = "", children }: AppModalProps) {
  const { t } = useTranslation();
  return (
    <DialogSurface open={open} onOpenChange={onOpenChange} dismissible={dismissible}
      className={`app-dialog-panel ${className}`}
      aria-label={label}
    >
      {children}
      <Dialog.Close aria-label={t("window.close")} className={closeClassName}>
        <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
      </Dialog.Close>
    </DialogSurface>
  );
}
