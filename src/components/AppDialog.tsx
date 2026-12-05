import * as Dialog from "@radix-ui/react-dialog";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { type ReactElement, type ReactNode, type RefObject } from "react";

interface AppDialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
}

export function AppDialog({ open, onOpenChange, trigger, title, description, children, footer, initialFocusRef, className = "" }: AppDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <Dialog.Trigger asChild>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal>
        <Dialog.Overlay className="app-dialog-overlay" />
        <Dialog.Content
          className={`app-dialog-panel app-dialog-content ${className}`}
          {...(!description ? { "aria-describedby": undefined } : {})}
          onOpenAutoFocus={(event) => {
            const focusTarget = initialFocusRef?.current;
            if (!focusTarget) return;
            event.preventDefault();
            focusTarget.focus({ preventScroll: true });
            if (focusTarget instanceof HTMLInputElement) focusTarget.select();
          }}
          onCloseAutoFocus={trigger ? undefined : (event) => {
            event.preventDefault();
            (document.activeElement as HTMLElement | null)?.blur();
          }}
        >
          <Dialog.Title className="app-dialog-title">{title}</Dialog.Title>
          {description ? <Dialog.Description className="app-dialog-description">{description}</Dialog.Description> : null}
          <div className="app-dialog-body">{children}</div>
          {footer ? <div className="app-dialog-actions">{footer}</div> : null}
          <Dialog.Close aria-label={t("window.close")} className="app-dialog-close">
            <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
