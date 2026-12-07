// @ts-expect-error 测试运行于 Node，但应用的浏览器 tsconfig 不加载 Node 类型。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("../style.css", import.meta.url), "utf8");
const switchSource = readFileSync(new URL("./ClientTargetSwitch.tsx", import.meta.url), "utf8");

describe("分段控件与全局按钮悬停", () => {
  it("页签按钮带 apple-action-button：全局悬停规则必须保持原特异性，盖不过分段控件的透明悬停", () => {
    expect(switchSource).toContain('className="apple-action-button"');
    expect(styles).toContain(".app-segmented-control > button:hover { background: transparent;");
    expect(styles).toContain(".apple-action-button:hover:where(:not(:disabled)) {");
  });
});
