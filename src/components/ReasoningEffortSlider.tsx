import { Infinity as InfinityIcon, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

export const claudeEffortLevels = ["low", "medium", "high", "xhigh", "max"] as const;
export const codexEffortLevels = [...claudeEffortLevels, "ultra"] as const;

export function effortAccent(value: string) {
  if (value === "persistent") return "var(--reasoning-persistent)";
  if (value === "ultra") return "var(--reasoning-ultra)";
  if (value === "max") return "var(--reasoning-purple)";
}

const sliderEffortColor = (value: string) => effortAccent(value) ?? (value ? "var(--accent)" : "var(--text-secondary)");

/** 粒子参数取自录屏实测：x/y 是轨道宽高的百分比，dur 是环绕轨道一圈的秒数，
 *  r 是实心圆点半径占轨道高度的比例（由实测光量换算，边缘只留 0.5px 抗锯齿）。 */
const effortParticles: (CSSProperties & Record<`--p-${string}`, string>)[] = [
  { "--p-x": "10.2%", "--p-y": "16.7%", "--p-dur": "2.01s", "--p-a": "0.33", "--p-r": "0.0398" },
  { "--p-x": "89.8%", "--p-y": "27.3%", "--p-dur": "1.96s", "--p-a": "0.29", "--p-r": "0.0392" },
  { "--p-x": "68.3%", "--p-y": "32.8%", "--p-dur": "1.92s", "--p-a": "0.38", "--p-r": "0.0433" },
  { "--p-x": "68.8%", "--p-y": "37.5%", "--p-dur": "1.92s", "--p-a": "0.46", "--p-r": "0.0572" },
  { "--p-x": "74.9%", "--p-y": "43.7%", "--p-dur": "1.83s", "--p-a": "0.44", "--p-r": "0.0445" },
  { "--p-x": "4.4%", "--p-y": "46.7%", "--p-dur": "1.73s", "--p-a": "0.33", "--p-r": "0.0387" },
  { "--p-x": "19.6%", "--p-y": "55.4%", "--p-dur": "2.3s", "--p-a": "0.28", "--p-r": "0.0491" },
  { "--p-x": "68.3%", "--p-y": "62.7%", "--p-dur": "1.84s", "--p-a": "0.43", "--p-r": "0.0433" },
  { "--p-x": "10%", "--p-y": "62.7%", "--p-dur": "1.84s", "--p-a": "0.43", "--p-r": "0.0433" },
  { "--p-x": "39.5%", "--p-y": "70.3%", "--p-dur": "1.73s", "--p-a": "0.31", "--p-r": "0.0479" },
  { "--p-x": "50.3%", "--p-y": "70.3%", "--p-dur": "1.73s", "--p-a": "0.31", "--p-r": "0.0479" },
  { "--p-x": "18.4%", "--p-y": "77.4%", "--p-dur": "1.84s", "--p-a": "0.34", "--p-r": "0.0549" },
  { "--p-x": "79.2%", "--p-y": "79.9%", "--p-dur": "1.62s", "--p-a": "0.34", "--p-r": "0.041" },
  { "--p-x": "64.6%", "--p-y": "84.7%", "--p-dur": "2.28s", "--p-a": "0.5", "--p-r": "0.0635" },
  { "--p-x": "30.3%", "--p-y": "85.1%", "--p-dur": "1.99s", "--p-a": "0.39", "--p-r": "0.0508" },
];

export function effortDrag(stop: number, anchor: number, position: number, lastStop: number) {
  const next = Math.round(position);
  const stretch = Math.max(stop === 0 ? 0 : -0.5, Math.min(stop === lastStop ? 0 : 0.5, position - anchor));
  return { stop: next, pull: next === stop ? stretch * (0.55 - 0.3 * Math.abs(stretch)) : 0 };
}

export function ReasoningEffortSlider({ value, levels, onChange, onCommit, onReset, children, leading, fast = false, disabled = false }: {
  value: string;
  levels: readonly string[];
  onChange: (value: string) => void;
  onCommit?: (value: string) => void;
  onReset?: () => void;
  children?: ReactNode;
  leading?: ReactNode;
  fast?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation("profiles");
  const labelId = useId();
  const mergeId = `${labelId}-merge`;
  const hasPersistent = levels.includes("persistent");
  const stops = hasPersistent ? levels.filter((level) => level !== "persistent") : levels;
  const lastRegular = Math.max(0, stops.length - 1);
  const lastStop = hasPersistent ? stops.length : lastRegular;
  const drag = useRef<{
    pointerId: number; downX: number; start: number; span: number; anchor: number; stop: number; direct: boolean;
  } | null>(null);
  // 持续档先在滑轨内预览，松手才把选中的档位交给浮卡。丢失捕获或关闭浮卡会丢弃预览。
  const [preview, setPreview] = useState<string | null>(null);
  const [phase, setPhase] = useState<"holding" | "enabled" | "quota" | null>(null);
  const current = phase === "enabled" ? "persistent" : phase === "holding" ? stops[lastRegular] ?? value : preview ?? value;
  const persistent = current === "persistent" && hasPersistent;
  const index = persistent ? lastStop : stops.indexOf(current);
  const ultra = current === "ultra";
  const showParticles = fast || ultra || persistent;
  const progress = Math.max(0, index) / Math.max(1, lastStop);
  const title = phase === "holding" ? "persistent" : current;
  const caption = phase === "holding" ? t("modelSelection.holdPersistent")
    : phase === "quota" && persistent ? t("modelSelection.persistentQuota") : "";
  const label = (level: string) => {
    const fallback = level ? level[0].toUpperCase() + level.slice(1) : "Default";
    return hasPersistent && level ? t(`modelSelection.levels.${level}`, { defaultValue: fallback }) : fallback;
  };
  useEffect(() => {
    if (disabled || !hasPersistent) {
      setPhase(null);
      setPreview(null);
      return;
    }
    if (phase !== "holding" && phase !== "quota") return;
    const timer = setTimeout(() => setPhase(phase === "holding" ? "enabled" : null), phase === "holding" ? 1000 : 2000);
    return () => clearTimeout(timer);
  }, [disabled, hasPersistent, phase]);

  const finishHold = () => {
    setPreview(null);
    if (!disabled && phase === "enabled") {
      onChange("persistent");
      onCommit?.("persistent");
      setPhase("quota");
    } else setPhase(null);
  };
  const [shownLabel, setShownLabel] = useState(value);
  const [blurring, setBlurring] = useState(false);
  useEffect(() => {
    if (title === shownLabel) { setBlurring(false); return; }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setShownLabel(title); return; }
    // 旧词先模糊到峰值（40ms，与 style.css 的模糊时长一致），在峰值处换成新词再变清晰；期间再变档只更新目标。
    setBlurring(true);
    const timer = setTimeout(() => { setShownLabel(title); setBlurring(false); }, 40);
    return () => clearTimeout(timer);
  }, [title, shownLabel]);

  return (
    <div className="reasoning-effort-slider" data-selected={index >= 0}
      data-extended={hasPersistent || undefined} data-persistent={persistent || undefined}
      data-phase={phase ?? undefined} data-ultra={ultra || undefined} style={{
      "--effort-color": sliderEffortColor(current),
      "--effort-steps": Math.max(1, lastStop),
      "--effort-progress": progress,
      "--effort-energy": index < 0 ? 0 : 0.3 + progress * 0.7,
    } as CSSProperties}>
      <div className="reasoning-effort-slider__header">
        <div className="reasoning-effort-slider__leading">{leading}</div>
        <div className="reasoning-effort-slider__heading">
          <strong id={labelId} className="field-label">
            <span className="sr-only">{t("modelSelection.effort")}: {label(current)}</span>
            <span className="reasoning-effort-slider__label" aria-hidden="true">
              <span className="reasoning-effort-slider__label-step" data-blurring={blurring || undefined} style={{ color: hasPersistent && stops.includes(shownLabel) && shownLabel !== "ultra"
                ? "var(--reasoning-standard)" : sliderEffortColor(shownLabel) }}>
                {label(shownLabel)}
              </span>
            </span>
          </strong>
          {children}
          {hasPersistent && <span role="status" className="reasoning-effort-slider__caption">{caption}</span>}
          {!hasPersistent && fast && ultra && <span className="reasoning-effort-slider__quota-hint" aria-hidden="true">{t("modelSelection.ultraQuotaHint")}</span>}
        </div>
        <button type="button" className="apple-icon-button" disabled={disabled || (!value && !onReset)}
          title={t("modelSelection.resetEffort")} aria-label={t("modelSelection.resetEffort")}
          onClick={() => { setPhase(null); if (onReset) onReset(); else { onChange(""); onCommit?.(""); } }}><RotateCcw size={16} aria-hidden="true" /></button>
      </div>
      <div className="reasoning-effort-slider__track"
        onPointerDown={(event) => {
          const track = event.currentTarget;
          const thumb = track.querySelector(".reasoning-effort-slider__thumb")!;
          const input = track.querySelector("input")!;
          const direct = hasPersistent && event.target === track.querySelector(".reasoning-effort-slider__infinity");
          if (event.button !== 0 || (!direct && event.target !== thumb && event.target !== input)) return;
          event.preventDefault();
          if (disabled || input.disabled || drag.current) return;

          input.focus({ preventScroll: true });
          const rect = input.getBoundingClientRect();
          const thumbWidth = thumb.parentElement!.getBoundingClientRect().width;
          // 保留按下时的抓取点，按住滑钮边缘也不会在第一帧跳到指针中心。
          const span = rect.width - thumbWidth;
          if (span <= 0) return;
          const start = hasPersistent && event.target === thumb
            ? event.clientX - progress * span : rect.left + thumbWidth / 2;
          const anchor = Math.min(1, Math.max(0, (event.clientX - start) / span)) * lastStop;
          const stop = direct || event.target === thumb ? Math.max(0, index) : Math.min(lastRegular, Math.round(anchor));
          drag.current = { pointerId: event.pointerId, downX: event.clientX, start, span, anchor, stop, direct };
          track.setPointerCapture(event.pointerId);
          track.setAttribute("data-dragging", "");
          if (hasPersistent) {
            setPhase(direct ? "holding" : null);
            if (event.target === input && stops.length) setPreview(stops[stop]);
          } else if (event.target === input && stop !== index) onChange(levels[stop]);
        }}
        onPointerMove={(event) => {
          const active = drag.current;
          if (disabled || active?.pointerId !== event.pointerId) return;
          const track = event.currentTarget;
          if (track.dataset.dragging === "") {
            if (event.clientX === active.downX) return;
            track.dataset.dragging = "true";
          }

          const raw = Math.max(0, (event.clientX - active.start) / active.span) * lastStop;
          if (hasPersistent) {
            // 从普通档向右拖出约一格开始计时，回拉则取消。按住独立的 ∞ 也能启用。
            if (!stops.length || ((phase === "enabled" || active.stop === lastStop || active.direct) && raw >= lastStop - 0.5)) return;
            active.direct = false;
            const stop = Math.min(lastRegular, Math.round(raw));
            // 普通段跟手。越过 Ultra 后，在两格指针行程内只再移动约 0.4 格。
            const over = Math.max(0, raw - lastRegular);
            const pull = Math.min(0.4, over * 0.18 + Math.min(0.04, over * 0.1));
            track.toggleAttribute("data-pulling", true);
            track.toggleAttribute("data-contact", over >= 0.28);
            track.style.setProperty("--effort-drag-progress", String((Math.min(raw, lastRegular) + pull) / lastStop));
            setPhase(over >= 2 ? "holding" : null);
            if (stop !== active.stop) {
              active.stop = stop;
              setPreview(stops[stop]);
            }
            return;
          }
          const position = Math.min(lastStop, raw);
          const { stop, pull } = effortDrag(active.stop, active.anchor, position, lastStop);
          track.toggleAttribute("data-pulling", pull !== 0);
          track.style.setProperty("--effort-pull", String(pull / Math.max(1, lastStop)));
          if (stop === active.stop) return;
          active.stop = stop;
          active.anchor = position;
          onChange(levels[stop]);
        }}
        onPointerUp={(event) => {
          const active = drag.current;
          if (disabled || active?.pointerId !== event.pointerId) return;
          if (hasPersistent) {
            if (phase === "enabled" || active.direct) finishHold();
            else if (preview != null) {
              onChange(preview);
              onCommit?.(preview);
            }
          } else onCommit?.(levels[active.stop]);
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointerId !== event.pointerId) return;
          drag.current = null;
          setPreview(null);
          setPhase((state) => state === "quota" ? state : null);
          const track = event.currentTarget;
          track.removeAttribute("data-dragging");
          track.removeAttribute("data-pulling");
          track.removeAttribute("data-contact");
          track.style.removeProperty("--effort-pull");
          track.style.removeProperty("--effort-drag-progress");
        }}>
        <span className="reasoning-effort-slider__fill-clip" aria-hidden="true">
          <span className="reasoning-effort-slider__fill">
            {levels.includes("ultra") && <span className="reasoning-effort-slider__gradient" data-visible={ultra} />}
            {hasPersistent && <span className="reasoning-effort-slider__persistent-gradient" />}
            {showParticles && <span className="reasoning-effort-slider__particles" data-floating={!fast}>
              {effortParticles.map((particle, index) => <i key={index} style={particle} />)}
              {hasPersistent && (persistent || ultra) && effortParticles.map((particle, index) =>
                <i key={`extra-${index}`} style={{ ...particle, animationDelay: "-0.83s" }} />)}
            </span>}
          </span>
        </span>
        <div className="reasoning-effort-slider__stops">
          {stops.map((level, stop) => (!showParticles || stop > index) && (
            <button key={level} type="button" className="reasoning-effort-slider__stop" tabIndex={-1} disabled={disabled}
              aria-label={`${t("modelSelection.effort")}: ${hasPersistent ? label(level) : level}`} title={hasPersistent ? label(level) : level} aria-pressed={current === level}
              data-filled={stop <= index}
              style={{ "--effort-progress": stop / Math.max(1, lastStop) } as CSSProperties}
              onClick={() => { setPhase(null); onChange(level); onCommit?.(level); }}><span aria-hidden="true" /></button>
          ))}
        </div>
        {hasPersistent && <svg width="0" height="0" className="absolute" aria-hidden="true">
          <defs>
            <filter id={mergeId} x="-10%" y="-60%" width="120%" height="220%" colorInterpolationFilters="sRGB">
              <feGaussianBlur stdDeviation="1.8" />
              <feComponentTransfer><feFuncA type="linear" slope="5" intercept="-1.9" /></feComponentTransfer>
            </filter>
          </defs>
        </svg>}
        <span className="reasoning-effort-slider__droplets" aria-hidden="true"
          style={hasPersistent ? { "--effort-merge": `url("#${mergeId}")` } as CSSProperties : undefined}>
          <span className="reasoning-effort-slider__thumb-rail"><span className="reasoning-effort-slider__thumb" /></span>
        </span>
        <input type="range" min={0} max={persistent ? lastStop : lastRegular} step={1}
        value={Math.max(0, index)} disabled={levels.length === 0} aria-disabled={disabled || levels.length === 0}
        aria-labelledby={labelId} aria-valuetext={hasPersistent ? label(current) : value || "Default"}
        onKeyDown={(event) => { if (disabled && event.key !== "Tab") event.preventDefault(); }}
        onChange={(event) => {
          if (disabled || !levels.length || drag.current) return;
          const next = stops[Number(event.target.value)];
          if (next) { setPhase(null); onChange(next); }
        }}
        onKeyUp={(event) => {
          if (!disabled && !drag.current && levels.length && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
            const next = stops[Number(event.currentTarget.value)];
            if (!next) return;
            onChange(next);
            onCommit?.(next);
          }
        }} onBlur={() => { if (!disabled && index >= 0) onCommit?.(value); }} />
        {hasPersistent && <button type="button" className="reasoning-effort-slider__infinity" disabled={disabled}
          aria-pressed={persistent} aria-label={`${label("persistent")} · ${t("modelSelection.holdPersistent")}`}
          onKeyDown={(event) => {
            if (event.key !== " " && event.key !== "Enter") return;
            event.preventDefault();
            if (!event.repeat && !disabled && !persistent && !drag.current) setPhase("holding");
          }}
          onKeyUp={(event) => {
            if ((event.key === " " || event.key === "Enter") && !drag.current) finishHold();
          }}
          onBlur={() => { if (!drag.current && phase !== "quota") setPhase(null); }}>
          <InfinityIcon size={17} aria-hidden="true" />
        </button>}
      </div>
    </div>
  );
}
