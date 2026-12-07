import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * 菜单关闭时播出场动画（挂 data-popover-out，animationend 后摘掉）。
 * 点菜单项导致的关闭不播：动作必须在点击瞬间生效，动画既不能延后它，也不该和随之
 * 打开的对话框、页面切换打架。只有没点任何选项的收起（外点、Escape、滚动）才走完整出场。
 */
export function useMenuExit(open: boolean, menuRef: RefObject<HTMLDivElement | null>) {
  const wasOpen = useRef(false);
  const activated = useRef(false);

  // Activity also runs layout-effect cleanup when a page is hidden.
  useLayoutEffect(() => () => { wasOpen.current = false; }, []);

  // 捕获阶段先于 React 的 onClick 记下"点了菜单内部"；复选菜单点完不关，
  // 等这次点击的状态更新落定后（宏任务）发现菜单还开着就清掉。
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!open || !menu) return;
    const onMenuClick = () => {
      activated.current = true;
      setTimeout(() => { if (menu.dataset.open === "true") activated.current = false; });
    };
    menu.addEventListener("click", onMenuClick, true);
    return () => menu.removeEventListener("click", onMenuClick, true);
  }, [open, menuRef]);

  useLayoutEffect(() => {
    const closing = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closing) return;
    if (activated.current) { activated.current = false; return; }
    const menu = menuRef.current;
    if (!menu || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    menu.setAttribute("data-popover-out", "");
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.target !== menu || event.animationName !== "app-select-menu-out") return;
      cleanup();
    };
    const cleanup = () => {
      menu.removeEventListener("animationend", onAnimationEnd);
      menu.removeEventListener("animationcancel", onAnimationEnd);
      menu.removeAttribute("data-popover-out");
    };
    menu.addEventListener("animationend", onAnimationEnd);
    menu.addEventListener("animationcancel", onAnimationEnd);
    return cleanup;
  }, [open, menuRef]);
}
