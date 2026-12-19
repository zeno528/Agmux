export function syncDialogInert(excluded?: Element) {
  const panels = [...document.querySelectorAll<HTMLElement>(".app-dialog-panel")].filter((panel) => panel !== excluded);
  const top = panels.reverse().find((panel) => panel.dataset.state === "open");
  const workspace = document.querySelector<HTMLElement>(".apple-workspace");
  if (workspace && workspace.inert !== Boolean(top)) workspace.inert = Boolean(top);
  panels.forEach((panel) => { panel.inert = panel !== top; });
}

// 退场首帧就归还键盘焦点，避免等到动画结束才响应下一次操作。
export function restoreDialogFocus(panel: HTMLElement, opener: HTMLElement | null) {
  if (document.activeElement === document.body || panel.contains(document.activeElement)) {
    opener?.focus({ preventScroll: true });
  }
}
