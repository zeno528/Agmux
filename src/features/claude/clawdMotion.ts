/** Clawd 像素动画数据：由 Claude 桌面端的官方 Lottie 按其播放器的解析规则转换而来（矩形色块 + 透明度关键帧）。 */
export type ClawdOpacity = number | Array<[frame: number, value: number]>;
export type ClawdSceneData = {
  fr: number;
  op: number;
  viewBox: string;
  groups: Array<{ fill: string; rects: number[]; opacity: ClawdOpacity }>;
};
/** 进页时随机播放一支，CLI 升级中循环 crabwalk。 */
export const clawdScenes = ["laptop", "stretch", "crabwalk", "snooze"] as const;
export type ClawdScene = (typeof clawdScenes)[number];

export function randomScene(previous: string | null, random: () => number = Math.random): ClawdScene {
  const choices = clawdScenes.filter((scene) => scene !== previous);
  return choices[Math.floor(random() * choices.length)];
}

/** 官方语义：透明度关键帧按 hold 取值——取「时间不晚于当前帧」的最后一个关键帧，首个关键帧之前不可见。 */
export function isGroupVisible(opacity: ClawdOpacity, frame: number): boolean {
  if (typeof opacity === "number") return opacity > 0;
  let value = 0;
  for (const [at, current] of opacity) {
    if (at > frame) break;
    value = current;
  }
  return value > 0;
}

/** 官方语义：帧号 = floor(经过毫秒 × 帧率 ÷ 1000)。循环按总帧数取模；播一次到最后一帧（op - 1）即结束，返回 null。 */
export function frameAt(elapsedMs: number, fr: number, op: number, loop: boolean): number | null {
  const frame = Math.floor((elapsedMs * fr) / 1000);
  if (loop) return frame % op;
  return frame < op - 1 ? frame : null;
}
