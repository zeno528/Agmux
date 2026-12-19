import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../../api";
import { webInvoke } from "../../../api/web-mock";
import { setupI18n } from "../../../i18n";
import { codexCustomConfigTemplate } from "../../../presets";
import { useProfileAdvancedPatches, type ProfileAdvancedPatches } from "./useProfileAdvancedPatches";

vi.mock("../../../app/Feedback", () => ({ useFeedback: () => ({ error: vi.fn() }) }));
setupI18n("zh-CN");
afterEach(() => vi.restoreAllMocks());

function captureControls(configText = 'model = "example"\n') {
  let controls!: ProfileAdvancedPatches;
  const onPatched = vi.fn();
  const setConfigText = vi.fn();
  function Capture() {
    controls = useProfileAdvancedPatches({
      configText, setConfigText,
      showLongContextOverride: true, onPatched,
    });
    return null;
  }
  renderToStaticMarkup(<Capture />);
  return { controls, onPatched, setConfigText };
}

it.each(["chatgpt", "deepseek", "custom"])("新建 Codex 供应商 %s 默认勾选使用系统代理", async (kind) => {
  const text = kind === "custom" ? codexCustomConfigTemplate : await webInvoke<string>("codex_get_builtin_config", { kind });
  expect(captureControls(text).controls.systemProxyEnabled).toBe(true);
});

it.each([
  ["", false],
  ["[features]\nrespect_system_proxy = true\n", true],
  ["[features]\nrespect_system_proxy = false\n", false],
  ["[features] # flags\r\n  respect_system_proxy = true # enabled\r\n", true],
  ["[features]\n# respect_system_proxy = true\n", false],
  ['[features]\nrespect_system_proxy = "true"\n', false],
  ["respect_system_proxy = true\n[features]\n", false],
  ["[features]\n[other]\nrespect_system_proxy = true\n", false],
  ["[features.example]\nrespect_system_proxy = true\n", false],
])("系统代理仅在 [features] 普通赋值为 true 时开启：%s", (text, enabled) => {
  expect(captureControls(text).controls.systemProxyEnabled).toBe(enabled);
});

describe("长上下文压缩阈值", () => {
  const auto = "model_context_window = 1000000\n";

  it("开启时默认不指定阈值，重读后开关仍然开启", async () => {
    const patch = vi.spyOn(api, "codexPatchChatgptContextConfig").mockResolvedValue(auto);
    const { controls, setConfigText } = captureControls("");
    await controls.toggleLongContext(true);
    expect(patch).toHaveBeenCalledExactlyOnceWith("", true, null);
    expect(setConfigText).toHaveBeenCalledWith(auto);
    const restored = captureControls(auto).controls;
    expect(restored.longContextEnabled).toBe(true);
    expect(restored.compactTokenLimit).toBe("");
    await restored.updateCompactTokenLimit();
    expect(patch).toHaveBeenCalledOnce();
  });

  it("首次填写与清空立即同步到草稿，保留子表的同名键", () => {
    const nested = "[profiles.work]\r\nmodel_auto_compact_token_limit = 40000\r\n";
    const source = "model_context_window = 1_000_000 # keep\r\n" + nested;
    const { controls, setConfigText } = captureControls(source);
    expect(controls.compactTokenLimit).toBe("");
    controls.updateCompactTokenLimitInput("750000");
    const custom = setConfigText.mock.calls[0][0](source);
    expect(custom).toBe("model_context_window = 1_000_000 # keep\r\nmodel_auto_compact_token_limit = 750000\r\n" + nested);
    const restored = captureControls(custom);
    expect(restored.controls.compactTokenLimit).toBe("750000");
    restored.controls.updateCompactTokenLimitInput("");
    expect(restored.setConfigText.mock.calls[0][0](custom)).toBe(source);
  });

  it("已有阈值未编辑时失焦不发补丁，修改草稿只替换顶层数字", async () => {
    const source = auto + "model_auto_compact_token_limit = 750_000 # keep\n[features]\nrespect_system_proxy = true\n";
    const patch = vi.spyOn(api, "codexPatchChatgptContextConfig");
    const { controls, setConfigText } = captureControls(source);
    expect(controls.compactTokenLimit).toBe("750000");
    await controls.updateCompactTokenLimit();
    expect(patch).not.toHaveBeenCalled();
    expect(setConfigText).not.toHaveBeenCalled();
    controls.updateCompactTokenLimitInput("1000000");
    expect(setConfigText.mock.calls[0][0](source)).toBe(source.replace("750_000", "1000000"));
  });

  it("保留旧版明确写入的 900000，非法值不会清除阈值", () => {
    const { controls, setConfigText } = captureControls(auto + "model_auto_compact_token_limit = 900000\n");
    expect(controls.compactTokenLimit).toBe("900000");
    controls.updateCompactTokenLimitInput("0");
    controls.updateCompactTokenLimitInput("1000001");
    expect(setConfigText).not.toHaveBeenCalled();
  });
});

describe("工具栏配置写入后的定位请求", () => {
  it.each([
    ["toggleLongContext", "codexPatchChatgptContextConfig", "model_context_window"],
    ["toggleSystemProxy", "codexPatchSystemProxyConfig", "respect_system_proxy"],
  ] as const)("%s 成功后才传递返回文本和目标字段，取消时不定位", async (action, method, field) => {
    const next = `${field} = true\n`;
    vi.spyOn(api, method).mockResolvedValue(next);
    const { controls, onPatched, setConfigText } = captureControls();
    await controls[action](true);
    expect(setConfigText).toHaveBeenCalledWith(next);
    expect(onPatched).toHaveBeenCalledExactlyOnceWith(next, field);
    onPatched.mockClear();
    await controls[action](false);
    expect(onPatched).not.toHaveBeenCalled();
  });

  it("补丁失败时不修改文本，也不请求定位", async () => {
    vi.spyOn(api, "codexPatchSystemProxyConfig").mockRejectedValue(new Error("patch failed"));
    const { controls, onPatched, setConfigText } = captureControls();
    await controls.toggleSystemProxy(true);
    expect(setConfigText).not.toHaveBeenCalled();
    expect(onPatched).not.toHaveBeenCalled();
  });
});
