import { expect, it, vi } from "vitest";
import { startDialogEnter } from "./useDialogMotion";

it("首帧准备好后播放暂停的弹窗，不倒带已开始的动画", () => {
  const waiting = { animationName: "app-dialog-in", playState: "paused", currentTime: 0, play: vi.fn() };
  const running = { animationName: "app-dialog-in", playState: "running", currentTime: 40, play: vi.fn() };
  const other = { animationName: "other", playState: "paused", play: vi.fn() };
  startDialogEnter({ animationName: "app-dialog-in", target: {
    getAnimations: () => [waiting, running, other],
  } } as unknown as AnimationEvent);
  expect(waiting.play).toHaveBeenCalledOnce();
  expect(running.play).not.toHaveBeenCalled();
  expect(running.currentTime).toBe(40);
  expect(other.play).not.toHaveBeenCalled();
});

it("退场不等待进场启动器", () => {
  const getAnimations = vi.fn();
  startDialogEnter({ animationName: "app-dialog-out", target: { getAnimations } } as unknown as AnimationEvent);
  expect(getAnimations).not.toHaveBeenCalled();
});
