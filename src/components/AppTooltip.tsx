import { CircleQuestionMark } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/** 提示卡位置与缩放原点的解算结果。 */
interface PlacedPosition extends CSSProperties {
  "--app-popover-origin"?: string;
}

interface AppTooltipProps {
  label: string;
  children: ReactNode;
  icon?: ReactNode;
  placement?: "top" | "bottom";
  compact?: boolean;
  alignRightTo?: RefObject<HTMLElement | null>;
}

export function tooltipPosition(trigger: Pick<DOMRect, "left" | "top" | "bottom">, panel: { width: number; height: number }, viewport: { width: number; height: number }, placement: "top" | "bottom" = "bottom") {
  const gap = 8;
  const above = trigger.top - panel.height - gap;
  const below = trigger.bottom + gap;
  return {
    left: Math.max(gap, Math.min(trigger.left, viewport.width - panel.width - gap)),
    top: (placement === "top" && above >= gap) || below + panel.height > viewport.height
      ? Math.max(gap, above)
      : below,
  };
}

/** 提示卡纵向展开方向：卡片在按钮下方贴上缘，在按钮上方贴下缘。 */
export function tooltipOriginY(trigger: Pick<DOMRect, "top" | "bottom">, panelTop: number) {
  return panelTop >= trigger.bottom ? "0%" : "100%";
}

/** 提示卡横向展开方向：取卡片左右边缘中离按钮中心更近的一侧。 */
export function tooltipOriginX(trigger: Pick<DOMRect, "left" | "right">, panelLeft: number, panelWidth: number) {
  const triggerCenter = (trigger.left + trigger.right) / 2;
  const panelCenter = panelLeft + panelWidth / 2;
  return panelCenter >= triggerCenter ? "0%" : "100%";
}

export function waitForTooltipExit(animations: (EventTarget & { transitionProperty?: string })[], unmount: () => void) {
  const exit = animations.find((item) => item.transitionProperty === "opacity");
  if (!exit) { unmount(); return; }
  exit.addEventListener("finish", unmount);
  exit.addEventListener("cancel", unmount);
  return () => {
    exit.removeEventListener("finish", unmount);
    exit.removeEventListener("cancel", unmount);
  };
}

/** 与 MCP 差异说明同款的悬停卡片；Portal 避免被卡片的 overflow: hidden 裁切。 */
export function AppTooltip({ label, children, icon, placement, compact = false, alignRightTo }: AppTooltipProps) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [position, setPosition] = useState<PlacedPosition | null>(null);
  const open = hovered || focused;
  const placed = position !== null;
  // 已定位的面板留到退场结束。重新打开时取消卸载，减弱动态效果时直接卸载。
  const mounted = open || placed;
  useLayoutEffect(() => {
    if (open || !placed) return;
    return waitForTooltipExit(panelRef.current?.getAnimations() ?? [], () => setPosition(null));
  }, [open, placed]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current?.getBoundingClientRect();
      const panel = panelRef.current;
      if (!trigger || !panel) return;
      const rightEdge = alignRightTo?.current?.getBoundingClientRect().right;
      panel.style.maxWidth = rightEdge === undefined ? "" : `min(${compact ? "16rem" : "100vw - 1rem"}, ${rightEdge - 8}px)`;
      const box = { width: panel.offsetWidth, height: panel.offsetHeight };
      const pos = tooltipPosition(trigger, box, { width: window.innerWidth, height: window.innerHeight }, placement);
      // 原点必须按"解算后的落位"算，不能读 panel.offsetLeft/offsetTop：
      // 卡片此刻还没拿到 left/top（正是这次 setPosition 要写进去的），
      // 读自身偏移只会拿到未定位的值，横向原点因此算反、从错误的一侧展开。
      setPosition({
        top: pos.top,
        ...(rightEdge === undefined ? { left: pos.left } : { right: window.innerWidth - rightEdge }),
        "--app-popover-origin": `${rightEdge === undefined ? tooltipOriginX(trigger, pos.left, box.width) : "100%"} ${tooltipOriginY(trigger, pos.top)}`,
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, placement, compact, alignRightTo]);

  return <>
    <button
      ref={triggerRef}
      type="button"
      className="grid h-6 w-6 shrink-0 cursor-help place-items-center text-(--text-secondary) transition-colors hover:text-accent focus:text-accent"
      title=""
      aria-label={label}
      aria-describedby={open ? id : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onClick={(event) => { event.currentTarget.blur(); event.stopPropagation(); }}
    >
      {icon ?? <CircleQuestionMark className="h-4 w-4" strokeWidth={2} aria-hidden="true" />}
    </button>
    {mounted && typeof document !== "undefined" ? createPortal(
      <div
        ref={panelRef}
        id={id}
        role="tooltip"
        className={`app-popover fixed z-50 space-y-1.5 rounded-[var(--radius-control)] border border-(--panel-border) bg-(--panel-bg) p-3 shadow-lg ${compact ? "w-max max-w-[min(16rem,calc(100vw-1rem))]" : "w-80 max-w-[calc(100vw-1rem)]"}`}
        data-popover-in={open && placed ? "" : undefined}
        data-popover-out={open ? undefined : (placed ? "" : undefined)}
        style={position ?? { visibility: "hidden" }}
      >{children}</div>,
      document.body,
    ) : null}
  </>;
}
