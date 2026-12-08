import { useEffect, useMemo, useRef, useState } from "react";
import { frameAt, isGroupVisible, type ClawdScene, type ClawdSceneData } from "./clawdMotion";

const loaders: Record<ClawdScene, () => Promise<{ default: unknown }>> = {
  laptop: () => import("./clawd/laptop.json"),
  stretch: () => import("./clawd/stretch.json"),
  crabwalk: () => import("./clawd/crabwalk.json"),
  snooze: () => import("./clawd/snooze.json"),
};

/** 标志与动画交叉淡入淡出的时长，须与 style.css 里对应的 transition / animation 一致。 */
const FADE_MS = 160;

/** 同色像素块合成一条路径：官方播放器就是整组一个 path，按帧整体显隐。 */
function pathD(rects: number[]): string {
  let d = "";
  for (let i = 0; i < rects.length; i += 4) d += `M${rects[i]} ${rects[i + 1]}h${rects[i + 2]}v${rects[i + 3]}h${-rects[i + 2]}z`;
  return d;
}

/**
 * Claude Code 页头 logo：静止时是原标志，触发时在同一个方框里换成官方 Clawd 像素动画，播完换回。
 * 帧号与显隐规则照搬 Claude 桌面端的 Clawd 播放器：12fps 向下取整、透明度 hold 关键帧、
 * 播一次停在最后一帧、循环按总帧数取模；系统「减弱动态效果」开启时不播。
 */
export default function ClaudeCodeLogo({ scene, loop, onSceneEnd }: { scene: ClawdScene | null; loop: boolean; onSceneEnd: () => void }) {
  const [loaded, setLoaded] = useState<{ scene: ClawdScene; data: ClawdSceneData } | null>(null);
  // active = 动画在场。置 false 后 SVG 淡出、标志同时淡入，淡完再卸载，归位不硬切。
  const [active, setActive] = useState(false);
  const [frame, setFrame] = useState(0);
  // 结束回调经 ref 转发：父组件每次渲染都会传入新的内联函数，不能让它重启动画。
  const endRef = useRef(onSceneEnd);
  useEffect(() => { endRef.current = onSceneEnd; });

  useEffect(() => {
    if (!scene) { setActive(false); return; }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { endRef.current(); return; }
    setActive(true);
    setFrame(0);
    let cancelled = false;
    void loaders[scene]().then(
      (mod) => { if (!cancelled) setLoaded({ scene, data: mod.default as ClawdSceneData }); },
      () => { if (!cancelled) endRef.current(); },
    );
    return () => { cancelled = true; };
  }, [scene]);

  useEffect(() => {
    if (active || !loaded) return;
    const timer = window.setTimeout(() => setLoaded(null), FADE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [active, loaded]);

  // 淡出期间沿用刚播完的那支，让最后一帧留在原地淡出而不是直接消失。
  const data = loaded && (scene ? loaded.scene === scene : true) ? loaded.data : null;
  const paths = useMemo(() => data?.groups.map((group) => pathD(group.rects)), [data]);

  useEffect(() => {
    if (!scene || !data) return;
    const start = performance.now();
    let last = 0;
    let raf = 0;
    const tick = (now: number) => {
      const next = frameAt(now - start, data.fr, data.op, loop);
      if (next === null) { setFrame(data.op - 1); endRef.current(); return; }
      if (next !== last) { last = next; setFrame(next); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [scene, data, loop]);

  return (
    <span className="provider-page-brand__logo-wrap">
      <img src="/claude-code.svg" alt="" className={`provider-page-brand__logo${active ? " provider-page-brand__logo--hidden" : ""}`} draggable="false" />
      {data && paths ? (
        <svg className={`provider-page-brand__clawd${active ? "" : " provider-page-brand__clawd--hidden"}`} viewBox={data.viewBox} aria-hidden="true">
          {data.groups.map((group, index) => (
            <path key={index} fill={group.fill} d={paths[index]} visibility={isGroupVisible(group.opacity, frame) ? "visible" : "hidden"} />
          ))}
        </svg>
      ) : null}
    </span>
  );
}
