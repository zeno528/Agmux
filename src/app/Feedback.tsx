import * as Dialog from "@radix-ui/react-dialog";
import { DialogSurface } from "../components/DialogSurface";
import * as Toast from "@radix-ui/react-toast";
import i18next from "i18next";
import { Check, Info, Trash2, TriangleAlert, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

type ToastTone = "success" | "error" | "warning" | "info";

interface ConfirmOptions {
  title: string;
  description: ReactNode;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
  warning?: boolean;
}

interface FeedbackContextValue {
  showToast: (tone: ToastTone, message: string) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  warning: (message: string) => void;
  info: (message: string) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null);

interface ToastState {
  id: number;
  tone: ToastTone;
  message: string;
  exit?: "dismiss" | "replace";
}

interface ConfirmationState extends ConfirmOptions {
  id: number;
  resolve: (confirmed: boolean) => void;
  result?: boolean;
}

const toastIcons = { success: Check, error: X, warning: TriangleAlert, info: Info } as const;
const TOAST_REMOVE_MS = 220;
const TOAST_HANDOFF_REMOVE_MS = 550;

export function replaceToast(toasts: ToastState[], next: ToastState): ToastState[] {
  const current = toasts[toasts.length - 1];
  if (!current || current.exit) return [next];
  return [toasts[0].exit === "replace" ? toasts[0] : { ...current, exit: "replace" }, next];
}

export function beginToastExit(toasts: ToastState[], id: number): ToastState[] {
  const current = toasts[toasts.length - 1];
  return current?.id === id && !current.exit ? [{ ...current, exit: "dismiss" }] : toasts;
}

export function normalizeToastMessage(message: string) {
  // 下面两条匹配的是 Rust 侧原文，不是待展示文案：翻译会破坏去重逻辑。
  const normalized = message
    .trim()
    .replace(/^Error:\s*/i, "")
    .replace(/连接失败[：:]\s*连接失败(?:[：:]\s*)?/g, "连接失败：") // i18n-exempt: 匹配后端原文
    .replace(/连接失败：\s*$/, "连接失败"); // i18n-exempt: 匹配后端原文
  return normalized || i18next.t("feedback.genericError");
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [toasts, setToasts] = useState<ToastState[]>([]);
  const [confirmation, setConfirmation] = useState<ConfirmationState | null>(null);
  const confirmActionRef = useRef<HTMLButtonElement>(null);
  const nextConfirmationId = useRef(0);
  const nextToastId = useRef(0);

  const closeToast = useCallback((id: number) => {
    setToasts((current) => beginToastExit(current, id));
  }, []);

  const removeToast = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const showToast = useCallback((tone: ToastTone, message: string) => {
    const toast = { id: ++nextToastId.current, tone, message: normalizeToastMessage(message) };
    setToasts((current) => replaceToast(current, toast));
  }, []);

  const confirm = useCallback((options: ConfirmOptions) => {
    // 连续确认可能合并到同一次渲染，新请求必须重新挂载才能播放进场。
    const id = ++nextConfirmationId.current;
    return new Promise<boolean>((resolve) => setConfirmation({ ...options, id, resolve }));
  }, []);

  const closeConfirmation = (confirmed: boolean) => {
    setConfirmation((current) => current && current.result === undefined ? { ...current, result: confirmed } : current);
  };

  const currentToast = toasts[toasts.length - 1];
  const activeToastId = currentToast?.exit ? undefined : currentToast?.id;
  const exitingToast = toasts[0]?.exit ? toasts[0] : undefined;

  useEffect(() => {
    if (activeToastId === undefined) return;
    const timer = window.setTimeout(() => closeToast(activeToastId), 3200);
    return () => window.clearTimeout(timer);
  }, [activeToastId, closeToast]);

  useEffect(() => {
    if (!exitingToast) return;
    const timer = window.setTimeout(() => removeToast(exitingToast.id),
      exitingToast.exit === "replace" ? TOAST_HANDOFF_REMOVE_MS : TOAST_REMOVE_MS);
    return () => window.clearTimeout(timer);
  }, [exitingToast, removeToast]);

  // context value 必须引用稳定：toast 出现/消失只动 toasts state，不能反过来让
  // 依赖 useFeedback() 的 effect（编辑页加载、更新检查等）跟着重跑。
  const value = useMemo<FeedbackContextValue>(() => ({
    showToast,
    success: (message) => showToast("success", message),
    error: (message) => showToast("error", message),
    warning: (message) => showToast("warning", message),
    info: (message) => showToast("info", message),
    confirm,
  }), [showToast, confirm]);

  return (
    <FeedbackContext.Provider value={value}>
      <Toast.Provider swipeDirection="right">
        {children}
        {toasts.map((toast) => {
          const ToastIcon = toastIcons[toast.tone];
          return (
            <Toast.Root
              key={toast.id}
              forceMount
              open={!toast.exit}
              data-exit={toast.exit}
              inert={Boolean(toast.exit)}
              duration={Infinity}
              onOpenChange={(open) => {
                if (!open) closeToast(toast.id);
              }}
              className="app-toast"
            >
              <ToastIcon className={`app-toast__icon app-toast__icon--${toast.tone}`} size={16} strokeWidth={2.5} aria-hidden="true" />
              <Toast.Description className="app-toast__content">{toast.message}</Toast.Description>
              <Toast.Close className="app-toast__close" aria-label={t("feedback.dismissToast")} title={t("feedback.dismissToast")}>
                <X size={12} strokeWidth={2} aria-hidden="true" />
              </Toast.Close>
            </Toast.Root>
          );
        })}
        <Toast.Viewport className="app-toast-viewport" data-handoff={exitingToast?.exit === "replace" || undefined}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget && exitingToast?.exit === "replace") removeToast(exitingToast.id);
          }} />
      </Toast.Provider>

      <DialogSurface
        role="alertdialog" dismissible={false}
        className="app-dialog-panel app-dialog-content app-dialog-content--confirm"
        key={confirmation?.id}
        open={confirmation !== null && confirmation.result === undefined}
        onOpenChange={(open) => {
          if (!open) closeConfirmation(false);
        }}
        onOpenAutoFocus={(event) => {
          if (confirmation?.warning || !confirmActionRef.current) return;
          event.preventDefault();
          confirmActionRef.current.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={() => {
          if (confirmation?.result === undefined) return;
          setConfirmation((current) => current?.id === confirmation.id ? null : current);
          confirmation.resolve(confirmation.result);
        }}
      >
        <Dialog.Title className="app-dialog-title flex items-center gap-1.5">
          {confirmation?.destructive ? <Trash2 className="relative top-px shrink-0 text-[var(--danger)]" size={18} strokeWidth={2} aria-hidden="true" /> : null}
          {confirmation?.warning && !confirmation.destructive ? <TriangleAlert className="shrink-0 text-(--warning)" size={18} strokeWidth={2} aria-hidden="true" /> : null}
          {confirmation?.title}
        </Dialog.Title>
        <Dialog.Description className="app-dialog-description">
          {confirmation?.description}
        </Dialog.Description>
        <div className="app-dialog-actions">
          <button type="button" className="apple-action-button" onClick={() => closeConfirmation(false)}>
            {confirmation?.cancelText ?? t("feedback.cancel")}
          </button>
          <button type="button"
            ref={confirmActionRef}
            className={`apple-action-button ${confirmation?.destructive ? "app-button--danger" : "app-button--primary"}`}
            onClick={() => closeConfirmation(true)}
          >
            {confirmation?.confirmText ?? t("feedback.confirm")}
          </button>
        </div>
      </DialogSurface>
    </FeedbackContext.Provider>
  );
}

export function useFeedback(): FeedbackContextValue {
  const value = useContext(FeedbackContext);
  if (!value) throw new Error("useFeedback must be used inside FeedbackProvider");
  return value;
}
