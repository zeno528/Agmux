import { useLayoutEffect, useRef, type RefObject } from "react";

export function useMenuExit(open: boolean, menuRef: RefObject<HTMLDivElement | null>, afterExit?: RefObject<(() => void) | null>) {
  const wasOpen = useRef(false);

  // Activity also runs layout-effect cleanup when a page is hidden.
  useLayoutEffect(() => () => { wasOpen.current = false; }, []);

  useLayoutEffect(() => {
    const closing = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closing) return;
    const onExit = afterExit?.current;
    if (afterExit) afterExit.current = null;
    const menu = menuRef.current;
    if (!menu || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      onExit?.();
      return;
    }

    menu.setAttribute("data-popover-out", "");
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.target !== menu || event.animationName !== "app-select-menu-out") return;
      cleanup();
      onExit?.();
    };
    const cleanup = () => {
      menu.removeEventListener("animationend", onAnimationEnd);
      menu.removeEventListener("animationcancel", onAnimationEnd);
      menu.removeAttribute("data-popover-out");
    };
    menu.addEventListener("animationend", onAnimationEnd);
    menu.addEventListener("animationcancel", onAnimationEnd);
    return cleanup;
  }, [open, menuRef, afterExit]);
}
