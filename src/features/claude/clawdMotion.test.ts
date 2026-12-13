import { describe, expect, it } from "vitest";
import crabwalk from "./clawd/crabwalk.json";
import laptop from "./clawd/laptop.json";
import snooze from "./clawd/snooze.json";
import stand from "./clawd/stand.json";
import stretch from "./clawd/stretch.json";
import { clawdScenes, frameAt, isGroupVisible, randomScene, type ClawdSceneData } from "./clawdMotion";

const scenes = { laptop, stretch, crabwalk, snooze, stand } as unknown as Record<string, ClawdSceneData>;

describe("clawdMotion", () => {
  it("实际 12fps 的非整数毫秒帧边界与循环回绕", () => {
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

  it("首次进页可抽到全部场景，再次进入只从上次以外的场景中选择", () => {
    for (const previous of [null, ...clawdScenes]) {
      const choices = clawdScenes.filter((scene) => scene !== previous);
      const picked = choices.map((_, index) => randomScene(previous, () => (index + 0.5) / choices.length));
      expect(picked).toEqual(choices);
      expect(randomScene(previous, () => 0)).toBe(choices[0]);
      expect(randomScene(previous, () => 0.999999)).toBe(choices[choices.length - 1]);
    }
  });
});
