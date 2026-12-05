// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FeedbackProvider } from "../../app/Feedback";
import { setupI18n } from "../../i18n";
import { AppUpdateProvider, releaseNotesUrl, UpdateNotice } from "./AppUpdateProvider";

const providerSource = readFileSync(new URL("./AppUpdateProvider.tsx", import.meta.url), "utf8");
const dialogSource = readFileSync(new URL("./UpdateNotesDialog.tsx", import.meta.url), "utf8");
const settingsSource = readFileSync(new URL("../settings/SettingsSections.tsx", import.meta.url), "utf8");

const render = (enabled: boolean) => renderToStaticMarkup(
  <FeedbackProvider>
    <AppUpdateProvider enabled={enabled}>
      <UpdateNotice />
    </AppUpdateProvider>
  </FeedbackProvider>,
);

describe("AppUpdateProvider", () => {
  it("未发现更新时横幅不产出任何 UI", () => {
    setupI18n("zh-CN");
    expect(render(true)).toBe(render(false));
    expect(render(true)).not.toContain("新版本 v");
  });

  it("启动自动检查静默进行：发现新版只更新状态（横幅出现），失败只写 console", () => {
    expect(providerSource).toContain('console.warn("自动检查更新失败');
    expect(providerSource).not.toContain("feedback.info");
    expect(providerSource).toContain("autoCheckedRef.current = true");
  });

  it("两个更新入口共用确认弹窗，只有确认动作触发安装", () => {
    expect(providerSource).not.toContain("void install()");
    expect(providerSource.match(/<UpdateNotesDialog\b/g)).toHaveLength(1);
    expect(providerSource).toContain("onClick={openNotes}");
    expect(settingsSource).toContain("onClick={openNotes}");
    expect(settingsSource).not.toContain("<UpdateNotesDialog");
    expect(dialogSource).toContain("void install()");
    expect(providerSource).toContain("feedback.error(updateFailureMessage(error, t))");
  });

  it("检查模块与日志渲染按需加载，日志直接使用检查响应", () => {
    expect(providerSource).toContain('import("./appUpdate")');
    expect(dialogSource).toContain('lazy(() => import("react-markdown"))');
    expect(dialogSource).toContain("<MarkdownPreview>{update.notes}</MarkdownPreview>");
    expect(dialogSource).not.toContain("fetch(");
  });

  it("升级标记也等首屏完成后再消费", () => {
    expect(providerSource).toContain("if (!ready) return;");
    expect(providerSource).toContain("api.takeUpdateMarker()");
    expect(providerSource.indexOf("if (!ready) return;")).toBeLessThan(providerSource.indexOf("api.takeUpdateMarker()"));
  });

  it("GitHub 入口只在设置-关于页，弹窗内不再有更新日志按钮，悬浮卡片已移除", () => {
    expect(settingsSource).toContain("releaseNotesUrl(");
    expect(dialogSource).not.toContain("releaseNotesUrl");
    expect(providerSource).not.toContain("update-notice-popover");
    expect(providerSource).not.toContain("releases/latest");
  });

  it("更新日志直达对应版本的 Release 页面", () => {
    expect(releaseNotesUrl("0.13.10")).toBe("https://github.com/zeno528/Agmux/releases/tag/v0.13.10");
    expect(releaseNotesUrl("v0.13.10")).toBe("https://github.com/zeno528/Agmux/releases/tag/v0.13.10");
  });

  it("启动自动发现更新时不自动弹窗，图标点击直达确认弹窗", () => {
    expect(providerSource).not.toContain("autoOpened");
    expect(providerSource).not.toContain("pinned");
    expect(providerSource).not.toContain("installingHere");
    expect(providerSource).toContain("const [confirming, setConfirming] = useState(false);");
    expect(providerSource).toContain("onClick={openNotes}");
    // 弹窗只允许点击触发；onMouseEnter 仅用于侧栏折叠态的飞出气泡 arm，不得承担开弹窗
    expect(providerSource).not.toContain("onMouseEnter={() => setConfirming");
    expect(providerSource).toContain('aria-haspopup="dialog"');
  });

  it("悬浮卡片交互已整体移除，弹窗关闭由 Radix onOpenChange 承担", () => {
    expect(providerSource).not.toContain("closeOnOutsidePointer");
    expect(providerSource).not.toContain("noticeRef");
    expect(providerSource).toContain("onOpenChange={setConfirming}");
    // 更新消失（重查无新版）时收起弹窗，避免下次出现更新时误弹
    expect(providerSource).toContain("if (!found) setConfirming(false);");
  });

  it("更新入口固定在侧栏底部，供应商页头展示产品标识", () => {
    const appShellSource = readFileSync(new URL("../../app/AppShell.tsx", import.meta.url), "utf8");
    const profilesSource = readFileSync(new URL("../codex/CodexProfilesView.tsx", import.meta.url), "utf8");
    expect(appShellSource).toContain("UpdateNotice");
    expect(appShellSource).toContain("update-notice--sidebar");
    expect(profilesSource).not.toContain("<UpdateNotice />");
    expect(profilesSource).toContain("provider-page-brand");
    expect(providerSource).toContain('className="apple-sidebar-nav-button app-selection-state"');
    expect(providerSource).toContain('className="apple-sidebar-label"');
    expect(providerSource).toContain("sidebarCollapsed && sidebarFlyoutArmed");
    expect(providerSource).toContain("w-[var(--sidebar-icon-size)]");
    expect(providerSource).toContain('<Download className="!h-3 !w-3" strokeWidth={2.5}');
    expect(appShellSource).toContain("icon: <McpIcon />");
    expect(appShellSource).not.toContain("McpIcon className=\"h-[18px] w-[18px]\"");
  });
});
