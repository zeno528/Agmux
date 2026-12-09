import { describe, expect, it } from "vitest";
import { frameAt, isGroupVisible } from "./clawdMotion";

// 固定种子的 mulberry32：每次运行生成同一批样本，失败可直接复现。
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 能整除 1000 的帧率：每帧毫秒数是整数，帧边界可以精确命中
const EVEN_RATES = [1, 2, 4, 5, 8, 10, 20, 25, 40, 50, 100, 125, 200, 250, 500, 1000];
// 另加除不尽与小数帧率（含官方动画的 12fps），只用于范围检查
const RATES = [...EVEN_RATES, 12, 29.97, 59.94, 0.5, 7.5, 23.976];

describe("clawdMotion 性质", () => {
  it("任意非负时间、正帧率、正帧数：循环播放的帧号是总帧数范围内的整数，播一次未结束时两种模式显示同一帧", () => {
    const random = mulberry32(20261209);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    for (let run = 0; run < 500; run += 1) {
      const fr = pick(RATES);
      const op = 1 + Math.floor(random() * 80);
      const elapsed = random() < 0.5 ? Math.floor(random() * 20000) : random() * 20000;
      const label = "run " + run + ": " + elapsed + "ms " + fr + "fps " + op + "帧";
      const frame = frameAt(elapsed, fr, op, true);
      expect(frame !== null && Number.isInteger(frame) && frame >= 0 && frame < op, label + " 循环帧号 " + frame).toBe(true);
      const once = frameAt(elapsed, fr, op, false);
      if (once !== null) expect(frame, label).toBe(once);
    }
  });

  it("播一次：第 0 到 op-2 帧依次各显示一帧时长，到最后一帧返回 null 且之后一直为 null", () => {
    const random = mulberry32(20261210);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    for (let run = 0; run < 150; run += 1) {
      const fr = pick(EVEN_RATES);
      const op = 1 + Math.floor(random() * 60);
      const ms = 1000 / fr;
      const label = "run " + run + ": " + fr + "fps " + op + "帧";
      for (let frame = 0; frame < op - 1; frame += 1) {
        expect(frameAt(frame * ms, fr, op, false), label + " 第 " + frame + " 帧起点").toBe(frame);
        expect(frameAt((frame + 0.5) * ms, fr, op, false), label + " 第 " + frame + " 帧中点").toBe(frame);
      }
      for (const elapsed of [(op - 1) * ms, op * ms, (op + 20) * ms]) {
        expect(frameAt(elapsed, fr, op, false), label + " 播完后的 " + elapsed + "ms").toBeNull();
      }
    }
  });

  it("isGroupVisible 按 hold 取值：首个关键帧之前不可见，之后每个区间内保持该关键帧的数值，与数值型透明度一致", () => {
    const random = mulberry32(20261211);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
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
