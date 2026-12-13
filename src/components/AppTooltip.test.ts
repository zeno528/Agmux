// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { tooltipOriginX, tooltipOriginY, tooltipPosition, waitForTooltipExit } from "./AppTooltip";

const styleSource = readFileSync(new URL("../style.css", import.meta.url), "utf8");

describe("tooltipPosition", () => {
  it("prefers the top when requested and flips below if needed", () => {
    const panel = { width: 240, height: 72 };
    const viewport = { width: 800, height: 600 };
    expect(tooltipPosition({ left: 20, top: 120, bottom: 144 }, panel, viewport, "top").top).toBe(40);
    expect(tooltipPosition({ left: 20, top: 20, bottom: 44 }, panel, viewport, "top").top).toBe(52);
  });
  it("stays inside the viewport and flips above a bottom-edge trigger", () => {
    expect(tooltipPosition({ left: 760, top: 550, bottom: 574 }, { width: 320, height: 120 }, { width: 800, height: 600 })).toEqual({ left: 472, top: 422 });
    expect(tooltipPosition({ left: 20, top: 20, bottom: 44 }, { width: 320, height: 120 }, { width: 800, height: 600 })).toEqual({ left: 20, top: 52 });
  });
});

describe("浮层缩放原点", () => {
  it("提示卡在按钮下方时贴上缘，上方时贴下缘", () => {
    // 卡片在按钮下方（panelTop >= trigger.bottom）→ 从上边胀开
    expect(tooltipOriginY({ top: 100, bottom: 124 }, 132)).toBe("0%");
    // 空间不足翻到按钮上方 → 从下边胀开
    expect(tooltipOriginY({ top: 500, bottom: 524 }, 368)).toBe("100%");
  });

  it("横向取离按钮中心更近的卡片边缘", () => {
    // 卡片中心在按钮中心右侧 → 贴左边
    expect(tooltipOriginX({ left: 100, right: 124 }, 100, 320)).toBe("0%");
    // 卡片被视口夹到按钮左侧（如贴右边缘的触发器）→ 贴右边
    expect(tooltipOriginX({ left: 700, right: 724 }, 468, 320)).toBe("100%");
  });
  it("按钮在左、卡片也在左时，横向原点贴左边", () => {
    // 回归：曾用 panel.offsetLeft 自身偏移算原点，但卡片此刻尚未写入 left/top，
    // 读到未定位的值导致首次悬停从右侧展开。
    const trigger = { left: 100, right: 124, top: 200, bottom: 224 };
    const pos = tooltipPosition(trigger, { width: 320, height: 120 }, { width: 1200, height: 800 });
    expect(pos.left).toBe(100);
    expect(tooltipOriginX(trigger, pos.left, 320)).toBe("0%");
    expect(tooltipOriginY(trigger, pos.top)).toBe("0%");
  });

  it("位置解算完成前不挂进场动画，避免首帧退回兜底原点", () => {
    const source = readFileSync(new URL("./AppTooltip.tsx", import.meta.url), "utf8");
    expect(source).toContain("const placed = position !== null;");
    expect(source).toContain('data-popover-in={open && placed ? "" : undefined}');
  });

  it("打开时不能清空 position：被动 effect 跑在定位 effect 之后会抹掉解算结果", () => {
    // 回归：曾在退出管理的 useEffect 里 setPosition(null)，它晚于定位 useLayoutEffect 执行，
    // 把刚算好的位置抹掉，而定位 effect 依赖 [open] 不会重跑，
    // position 永远为 null → 卡片停在 visibility: hidden，悬停完全无反应。
    const source = readFileSync(new URL("./AppTooltip.tsx", import.meta.url), "utf8");
    expect(source.indexOf("if (open || !placed) return;")).toBeGreaterThan(0);
    expect(source.indexOf("setPosition(null)")).toBeGreaterThan(source.indexOf("if (open || !placed) return;"));
  });
});

describe("提示卡出场", () => {
  it.each(["finish", "cancel"])("退场 %s 后才卸载，重新悬停时取消卸载", (event) => {
    const exit = Object.assign(new EventTarget(), { transitionProperty: "opacity" });
    const unmount = vi.fn();
    const reopen = waitForTooltipExit([exit], unmount);
    reopen?.();
    exit.dispatchEvent(new Event(event));
    expect(unmount).not.toHaveBeenCalled();
    waitForTooltipExit([exit], unmount);
    expect(unmount).not.toHaveBeenCalled();
    exit.dispatchEvent(new Event(event));
    expect(unmount).toHaveBeenCalledOnce();
  });

  it("减弱动态效果时直接卸载", () => {
    const unmount = vi.fn();
    waitForTooltipExit([], unmount);
    expect(unmount).toHaveBeenCalledOnce();
  });

  it("出场缓出而非 antd 的 motionEaseInQuint", () => {
    // cubic-bezier(.755,.05,.855,.06) 在 200ms 里前 140ms 只走完 14%，
    // 可见动作全挤在最后 3 帧，为悬停菜单的 mouseLeaveDelay 设计；
    // 本项目浮层点击触发、关闭零延迟，必须用缓出曲线才看得见。
    expect(styleSource).toMatch(/\.app-popover\[data-popover-out\]\s*\{[^}]*opacity [^,]*ease-out/);
    expect(styleSource).not.toContain("cubic-bezier(0.755, 0.05, 0.855, 0.06)");
  });

  it("退场时保留定位节点，允许中途反向", () => {
    const source = readFileSync(new URL("./AppTooltip.tsx", import.meta.url), "utf8");
    expect(source).toContain('data-popover-out={open ? undefined : (placed ? "" : undefined)}');
    // 出场期间节点仍在场，由已定位的面板保留节点
    expect(source).toContain("const mounted = open || placed;");
  });
});
