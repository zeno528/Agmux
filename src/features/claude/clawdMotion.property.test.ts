import { describe, expect, it } from "vitest";
import { seededRandom } from "../../test/random";
import { clawdScenes, frameAt, isGroupVisible } from "./clawdMotion";

describe("clawdMotion 性质", () => {
  it.each(clawdScenes)("%s 逐帧校验首轮、循环回绕和单次播放结束", async (scene) => {
    const { fr, op } = (await import(`./clawd/${scene}.json`)).default;
    for (let frame = 0; frame < op * 2; frame++) {
      // 取帧中点，避免非整数毫秒边界的舍入误差。
      const elapsed = (frame + 0.5) * 1000 / fr;
      expect(frameAt(elapsed, fr, op, true)).toBe(frame % op);
      expect(frameAt(elapsed, fr, op, false)).toBe(frame < op - 1 ? frame : null);
    }
  });

  it("isGroupVisible 按 hold 取值：首个关键帧之前不可见，之后每个区间内保持该关键帧的数值，与数值型透明度一致", () => {
    const { random, pick } = seededRandom(20261211);
    for (let run = 0; run < 300; run += 1) {
      const frames = Array.from({ length: 1 + Math.floor(random() * 6) }, () => Math.floor(random() * 40))
        .sort((a, b) => a - b).filter((at, index, all) => all[index + 1] !== at);
      const keyframes = frames.map((at) => [at, pick([-1, 0, 0.5, 1, 50, 100, Math.floor(random() * 101)])] as [number, number]);
      const label = "run " + run + ": " + JSON.stringify(keyframes);
      keyframes.forEach(([from, value], index) => {
        const to = index + 1 < keyframes.length ? keyframes[index + 1][0] - 1 : from + 4;
        for (let frame = from; frame <= to; frame += 0.5) {
          expect(isGroupVisible(keyframes, frame), label + " 第 " + frame + " 帧").toBe(value > 0);
          expect(isGroupVisible(value, frame), label + " 第 " + frame + " 帧").toBe(value > 0);
        }
      });
      for (let frame = keyframes[0][0] - 3; frame < keyframes[0][0]; frame += 0.5) {
        expect(isGroupVisible(keyframes, frame), label + " 第 " + frame + " 帧").toBe(false);
      }
    }
  });
});
