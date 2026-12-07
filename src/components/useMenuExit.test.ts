// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const hookSource = readFileSync(new URL("./useMenuExit.ts", import.meta.url), "utf8");
const desktopSource = readFileSync(new URL("../features/claudeDesktop/ClaudeDesktopProfilesView.tsx", import.meta.url), "utf8");
const styleSource = readFileSync(new URL("../style.css", import.meta.url), "utf8");

describe("useMenuExit", () => {
  it("点菜单项导致的关闭不播出场动画，动作不等待动画", () => {
    // 捕获阶段记下菜单内的点击，关闭时据此跳过 data-popover-out
    expect(hookSource).toContain('menu.addEventListener("click", onMenuClick, true)');
    expect(hookSource).toContain("if (activated.current) { activated.current = false; return; }");
    // 不再提供"动画播完再执行"的延后入口
    expect(hookSource).not.toContain("afterExit");
    expect(desktopSource).toContain("run: onDiagnostics }");
    expect(desktopSource).not.toContain("afterMenuExit");
  });

  it("对话框打开时跳过档案菜单出场动画的特例已由全局规则取代", () => {
    expect(styleSource).not.toContain("body:has(> .app-dialog-overlay) .profile-action-menu[data-popover-out]");
    expect(styleSource).toContain(".app-select-menu[data-popover-out]");
  });
});
