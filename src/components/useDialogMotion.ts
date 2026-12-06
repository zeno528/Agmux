import { useLayoutEffect } from "react";

export function startDialogEnter(event: AnimationEvent) {
  if (event.animationName !== "app-dialog-in") return;
  for (const animation of (event.target as Element).getAnimations()) {
    if ((animation as CSSAnimation).animationName === event.animationName && animation.playState === "paused") {
      animation.play();
    }
  }
}

/** CSS 保留进场首帧，等浏览器实际分发开始事件再播放，避免挂载耗时吃掉动画。 */
export function useDialogMotion() {
  useLayoutEffect(() => {
    document.addEventListener("animationstart", startDialogEnter, true);
    return () => document.removeEventListener("animationstart", startDialogEnter, true);
  }, []);
}
