import { describe, expect, it } from "vitest";
import crabwalk from "./clawd/crabwalk.json";
import laptop from "./clawd/laptop.json";
import snooze from "./clawd/snooze.json";
import stand from "./clawd/stand.json";
import stretch from "./clawd/stretch.json";
import { clawdScenes, frameAt, isGroupVisible, randomScene, type ClawdSceneData } from "./clawdMotion";

const scenes = { laptop, stretch, crabwalk, snooze, stand } as unknown as Record<string, ClawdSceneData>;

describe("clawdMotion", () => {
  it("透明度按 hold 取值：不晚于当前帧的最后一个关键帧生效，首个关键帧之前不可见", () => {
    const opacity: Array<[number, number]> = [[4, 100], [9, 0], [12, 100]];
    expect(isGroupVisible(opacity, 0)).toBe(false);
    expect(isGroupVisible(opacity, 4)).toBe(true);
    expect(isGroupVisible(opacity, 8)).toBe(true);
    expect(isGroupVisible(opacity, 9)).toBe(false);
    expect(isGroupVisible(opacity, 40)).toBe(true);
    expect(isGroupVisible(100, 0)).toBe(true);
    expect(isGroupVisible(0, 0)).toBe(false);
  });

  it("帧号按帧率向下取整：播一次到最后一帧结束，循环按总帧数取模", () => {
    expect(frameAt(0, 12, 43, false)).toBe(0);
    expect(frameAt(82, 12, 43, false)).toBe(0);
    expect(frameAt(84, 12, 43, false)).toBe(1);
    expect(frameAt(3499, 12, 43, false)).toBe(41);
    expect(frameAt(3500, 12, 43, false)).toBeNull();
    expect(frameAt(1666, 12, 20, true)).toBe(19);
    expect(frameAt(2050, 12, 20, true)).toBe(4);
  });

  it("四支官方动画与站立姿态每一帧都有可见像素块，且体积不超过 16KB", () => {
    for (const [name, scene] of Object.entries(scenes)) {
      expect(scene.fr).toBe(12);
      for (let frame = 0; frame < scene.op; frame += 1) {
        expect(scene.groups.some((group) => isGroupVisible(group.opacity, frame)), `${name} 第 ${frame} 帧`).toBe(true);
      }
      expect(JSON.stringify(scene).length).toBeLessThan(16_000);
    }
  });

  it("应用供应商时从全部场景里随机选：每个场景都能抽到，且不会越界", () => {
    const picked = clawdScenes.map((_, index) => randomScene(() => (index + 0.5) / clawdScenes.length));
    expect(picked).toEqual([...clawdScenes]);
    expect(randomScene(() => 0)).toBe(clawdScenes[0]);
    expect(randomScene(() => 0.999999)).toBe(clawdScenes[clawdScenes.length - 1]);
  });
});
