const isMac = /Macintosh/.test(globalThis.navigator?.userAgent ?? "");
export const saveShortcut = isMac ? "Meta+Enter" : "Control+Enter";
const saveButton = `button[aria-keyshortcuts="${saveShortcut}"]`;

export function handleSaveShortcut(event: KeyboardEvent) {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
  const target = event.target as HTMLElement;
  const shortcut = !event.altKey && !event.shiftKey && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
  if (!shortcut && !target.matches(`${saveButton}, form input`)) return;

  // 刚进入编辑页、焦点还在 body 时，跳过隐藏草稿和弹窗背后的页面。
  const button = target === event.currentTarget
    ? [...target.querySelectorAll<HTMLButtonElement>(`:is(.apple-edit-page, .app-dialog-panel) ${saveButton}`)]
      .find((item) => !item.closest("[inert]") && item.getClientRects().length)
    : target.closest(".apple-edit-page, .app-dialog-panel, [data-save-scope]")?.querySelector<HTMLButtonElement>(saveButton);
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  if (shortcut && !event.repeat) button.click();
}
