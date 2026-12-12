import { useEffect, useMemo, useRef, useState } from "react";
import { frameAt, isGroupVisible, type ClawdScene, type ClawdSceneData } from "./clawdMotion";
import stand from "./clawd/stand.json";

const loaders: Record<ClawdScene, () => Promise<{ default: unknown }>> = {
  laptop: () => import("./clawd/laptop.json"),
  stretch: () => import("./clawd/stretch.json"),
  crabwalk: () => import("./clawd/crabwalk.json"),
  snooze: () => import("./clawd/snooze.json"),
};

/** 站立姿态随主包加载：首帧就有 logo，不必等动画数据块。 */
const STAND = stand as unknown as ClawdSceneData;

/** 末帧淡出的时长，须与 style.css 里 provider-logo-fade-out 一致。 */
const FADE_MS = 160;

/** 同色像素块合成一条路径：官方播放器就是整组一个 path，按帧整体显隐。 */
function pathD(rects: number[]): string {
  let d = "";
  for (let i = 0; i < rects.length; i += 4) d += `M${rects[i]} ${rects[i + 1]}h${rects[i + 2]}v${rects[i + 3]}h${-rects[i + 2]}z`;
  return d;
}

function ClawdSvg({ data, frame, leaving = false }: { data: ClawdSceneData; frame: number; leaving?: boolean }) {
  const paths = useMemo(() => data.groups.map((group) => pathD(group.rects)), [data]);
  return (
    <svg className={`provider-page-brand__clawd${leaving ? " provider-page-brand__clawd--out" : ""}`} viewBox={data.viewBox} aria-hidden="true">
      {data.groups.map((group, index) => (
        <path key={index} fill={group.fill} d={paths[index]} visibility={isGroupVisible(group.opacity, frame) ? "visible" : "hidden"} />
      ))}
    </svg>
  );
}

/**
 * Claude Code 页头 logo：静止与动画都是官方 Clawd 像素画，不存在「标志 ↔ 动画」两张图交替。
 * 帧号与显隐规则照搬 Claude 桌面端的 Clawd 播放器：12fps 向下取整、透明度 hold 关键帧、
 * 播一次停在最后一帧、循环按总帧数取模；系统「减弱动态效果」开启时不播。
 */
export default function ClaudeCodeLogo({ scene, loop, onSceneEnd }: { scene: ClawdScene | null; loop: boolean; onSceneEnd: () => void }) {
  // play = 正在播的那支；leaving = 刚播完那支的末帧，淡出后露出下面的站立姿态。
  const [play, setPlay] = useState<ClawdSceneData | null>(null);
  const [leaving, setLeaving] = useState<ClawdSceneData | null>(null);
  const [frame, setFrame] = useState(0);
  // 结束回调经 ref 转发：父组件每次渲染都会传入新的内联函数，不能让它重启动画。
  const endRef = useRef(onSceneEnd);
  useEffect(() => { endRef.current = onSceneEnd; });

  useEffect(() => {
    if (!scene) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { endRef.current(); return; }
    let cancelled = false;
    void loaders[scene]().then(
      (mod) => {
        if (cancelled) return;
        setLeaving(null);
        setFrame(0);
        setPlay(mod.default as ClawdSceneData);
        if (!loop) localStorage.setItem("agmux.clawd-last-entry", scene);
      },
      () => { if (!cancelled) endRef.current(); },
    );
    return () => { cancelled = true; };
  }, [scene, loop]);

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(null), FADE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  useEffect(() => {
    if (!play) return;
    // 循环场景（CLI 升级中）由外部结束：场景一撤，同样走「末帧淡出回到站立」。
    if (!scene) { setLeaving(play); setPlay(null); return; }
    const start = performance.now();
    let last = 0;
    let raf = 0;
    const tick = (now: number) => {
      const next = frameAt(now - start, play.fr, play.op, loop);
      if (next === null) { setLeaving(play); setPlay(null); endRef.current(); return; }
      if (next !== last) { last = next; setFrame(next); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [scene, play, loop]);

  return (
    <span className="provider-page-brand__logo provider-page-brand__logo-wrap">
      <ClawdSvg data={play ?? STAND} frame={play ? frame : 0} />
      {leaving ? <ClawdSvg data={leaving} frame={leaving.op - 1} leaving /> : null}
    </span>
  );
}
