import { createInstance } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { expect, it } from "vitest";
import { codexEffortLevels, effortDrag, ReasoningEffortSlider } from "./ReasoningEffortSlider";

it("档距正中之前逐步拉伸，跨过正中则吸到相邻档位", () => {
  expect(effortDrag(0, 0, 0, 2)).toEqual({ stop: 0, pull: 0 });
  expect(effortDrag(0, 0, 0.1, 2).pull).toBeCloseTo(0.052);
  expect(effortDrag(0, 0, 0.49, 2)).toMatchObject({ stop: 0 });
  expect(effortDrag(0, 0, 0.49, 2).pull).toBeCloseTo(0.197);
  expect(effortDrag(0, 0, 0.51, 2)).toEqual({ stop: 1, pull: 0 });
  expect(effortDrag(1, 1, 0.51, 2).pull).toBeCloseTo(-0.197);
  expect(effortDrag(1, 1, 0.49, 2)).toEqual({ stop: 0, pull: 0 });
  expect(effortDrag(1, 0.51, 0.51, 2)).toEqual({ stop: 1, pull: 0 });
});

it("两档或三档滑轨在吸到端点后继续拖动也不会越界", () => {
  expect(effortDrag(0, 0.49, 0, 1)).toEqual({ stop: 0, pull: 0 });
  expect(effortDrag(1, 0.51, 1, 1)).toEqual({ stop: 1, pull: 0 });
  expect(effortDrag(2, 1.51, 2, 2)).toEqual({ stop: 2, pull: 0 });
  expect(effortDrag(2, 2, 1.75, 2).pull).toBeLessThan(0);
});

it("只渲染一个档位词且首帧不带模糊，读屏与原生值保留当前等级", () => {
  const i18n = createInstance();
  void i18n.init({ lng: "en", resources: { en: { profiles: { modelSelection: { effort: "Effort" } } } }, initAsync: false });
  for (const value of ["low", "high", "", "future"]) {
    const markup = renderToStaticMarkup(<I18nextProvider i18n={i18n}>
      <ReasoningEffortSlider value={value} levels={["low", "high"]} onChange={() => {}} />
    </I18nextProvider>);
    const label = value ? value[0].toUpperCase() + value.slice(1) : "Default";
    expect(markup).toContain(`<span class="sr-only">Effort: ${label}</span>`);
    expect(markup).toContain('class="reasoning-effort-slider__label" aria-hidden="true"');
    expect(markup.match(/reasoning-effort-slider__label-step/g)).toHaveLength(1);
    expect(markup).toContain(`>${label}</span>`);
    expect(markup).not.toContain("data-blurring");
    expect(markup).toContain(`aria-valuetext="${value || "Default"}"`);
  }
});

it("有粒子时只隐藏已滑过的等级圆点，未滑到的圆点与原生滑块保留", () => {
  const i18n = createInstance();
  void i18n.init({ lng: "en", resources: { en: { profiles: {} } }, initAsync: false });
  const render = (fast: boolean, value = "high", disabled = false,
    levels: readonly string[] = ["low", "high", "max"]) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ReasoningEffortSlider value={value} levels={levels} fast={fast} disabled={disabled} onChange={() => {}} />
    </I18nextProvider>,
  );
  const normal = render(false);
  expect(normal).not.toContain('class="reasoning-effort-slider__particles"');
  const fast = render(true);
  expect(fast.match(/class="reasoning-effort-slider__particles"/g)).toHaveLength(1);
  expect(fast.match(/<i /g)).toHaveLength(15); // 录屏实测的粒子数量
  expect(normal).not.toContain("<i ");
  expect(fast).toContain('data-floating="false"');
  const floating = render(false, "ultra", false, ["low", "ultra", "max"]);
  expect(floating).toContain('class="reasoning-effort-slider__particles" data-floating="true"');
  expect(floating).toContain('class="reasoning-effort-slider__gradient" data-visible="true"');
  expect(floating).not.toContain('title="ultra"');
  expect(fast).not.toContain('class="reasoning-effort-slider__gradient"');
  expect(fast).not.toContain('class="reasoning-effort-slider__quota-hint"');
  expect(fast.match(/class="reasoning-effort-slider__stop"/g)).toHaveLength(1);
  expect(fast).toContain('title="max" aria-pressed="false" data-filled="false"');
  expect(fast).not.toContain('title="low"');
  expect(fast).not.toContain('title="high"');
  expect(render(true, "low").match(/class="reasoning-effort-slider__stop"/g)).toHaveLength(2);
  expect(render(true, "max")).not.toContain('class="reasoning-effort-slider__stop"');
  expect(fast).toMatch(/<input[^>]*type="range"[^>]*max="2"[^>]*value="1"/);
  expect(normal.match(/class="reasoning-effort-slider__stop"/g)).toHaveLength(3);
  expect(normal).toContain('title="high" aria-pressed="true"');
  expect(normal).toContain('title="low" aria-pressed="false" data-filled="true"');
  expect(normal).toContain('title="max" aria-pressed="false" data-filled="false"');
  expect(normal).toMatch(/<input[^>]*type="range"[^>]*max="2"[^>]*value="1"/);
  for (const value of codexEffortLevels) {
    const markup = render(false, value);
    expect(markup).toContain(`--effort-color:var(${value === "ultra" ? "--reasoning-ultra" : value === "max" ? "--reasoning-purple" : "--accent"})`);
  }
  expect(render(true, "ultra")).toContain('class="reasoning-effort-slider__quota-hint"');
  expect(render(true, "ultra", false, codexEffortLevels)).toContain('class="reasoning-effort-slider__gradient" data-visible="true"');
  expect(render(false, "max", false, codexEffortLevels)).toContain('class="reasoning-effort-slider__gradient" data-visible="false"');
  expect(render(false, "")).toContain("--effort-color:var(--text-secondary)");
  const pendingInput = render(false, "high", true).match(/<input[^>]*>/)?.[0];
  expect(pendingInput).toContain('aria-disabled="true"');
  expect(pendingInput).not.toContain(' disabled=""');
});
