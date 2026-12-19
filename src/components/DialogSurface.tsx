import { restoreDialogFocus, syncDialogInert } from "./dialogFocus";
import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";

interface DialogSurfaceProps extends Pick<ComponentProps<typeof Dialog.Content>,
  "onOpenAutoFocus" | "onCloseAutoFocus" | "aria-label" | "aria-describedby" | "role"> {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  dismissible?: boolean;
  className: string;
  children: ReactNode;
}

/** 全局弹窗基座：Radix 管理 Presence、焦点循环和关闭；原生 inert 隔离背景与下层弹窗。
 * 避免 hideOthers 对所有保活页面逐项改写 aria-hidden，触发 WebKit 的同步可访问性树重建。 */
export function DialogSurface({ open, onOpenChange, trigger, dismissible = true, className, children, onCloseAutoFocus, ...contentProps }: DialogSurfaceProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const contentNode = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const shown = open ?? internalOpen;
  const contentRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    contentNode.current = node;
    opener.current = document.activeElement as HTMLElement | null;
    syncDialogInert();
    return () => {
      contentNode.current = null;
      if (!node.inert) {
        syncDialogInert(node);
        restoreDialogFocus(node, opener.current);
      }
    };
  }, []);
  const blockDismiss = (event: Event) => event.preventDefault();
  useLayoutEffect(() => {
    const panel = contentNode.current;
    if (!panel) return;
    // 退场中重开会复用原节点，Radix 不会再次触发挂载时的自动聚焦。
    if (shown && !panel.inert) return;
    syncDialogInert();
    if (shown) panel.focus({ preventScroll: true });
    else restoreDialogFocus(panel, opener.current);
  }, [shown]);
  return <Dialog.Root modal={false} open={shown} onOpenChange={(next) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  }}>
    {trigger ? <Dialog.Trigger asChild>{trigger}</Dialog.Trigger> : null}
    <Dialog.Portal>
      <div className="app-dialog-overlay" data-state={shown ? "open" : "closed"} />
      <Dialog.Content {...contentProps} ref={contentRef} className={className} aria-modal="true"
        onFocusOutside={blockDismiss}
        onInteractOutside={(event) => { if (!dismissible || contentNode.current?.inert) event.preventDefault(); }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          event.preventDefault();
        }}
        onEscapeKeyDown={dismissible ? undefined : blockDismiss}>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
