import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../../api";
import { useFeedback } from "../../../app/Feedback";

const windowLine = /^[ \t]*model_context_window[ \t]*=[ \t]*1_?000_?000[ \t]*(?:#.*)?$/m;
const limitLine = /^([ \t]*model_auto_compact_token_limit[ \t]*=[ \t]*)(\d(?:_?\d)*)[ \t]*(?:#.*)?(?:\r?\n|$)/m;
const beforeTable = (text: string) => text.slice(0, /^[ \t]*\[/m.exec(text)?.index);
const validLimit = (n: number) => Number.isInteger(n) && n >= 1 && n <= 1_000_000;

function readSettings(text: string) {
  const root = beforeTable(text);
  const header = /^[ \t]*\[features\][ \t]*(?:#.*)?$/m.exec(text);
  const flags = header ? beforeTable(text.slice(header.index + header[0].length)) : "";
  return {
    longContextEnabled: windowLine.test(root),
    compactTokenLimit: limitLine.exec(root)?.[2].replace(/_/g, "") ?? "",
    systemProxyEnabled: /^[ \t]*respect_system_proxy[ \t]*=[ \t]*true[ \t]*(?:#.*)?$/m.test(flags),
  };
}

// 同步到草稿，直接保存也能拿到最新值。只改顶层，保留行尾注释和换行格式。
function replaceCompactTokenLimitText(text: string, limit: string) {
  const root = beforeTable(text);
  const match = limitLine.exec(root);
  if (match) {
    if (!limit) return text.slice(0, match.index) + text.slice(match.index + match[0].length);
    const start = match.index + match[1].length;
    return text.slice(0, start) + limit + text.slice(start + match[2].length);
  }
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  return limit ? root.replace(windowLine, `$&${newline}model_auto_compact_token_limit = ${limit}`) + text.slice(root.length) : text;
}

export type ProfileAdvancedPatches = ReturnType<typeof useProfileAdvancedPatches>;

export function useProfileAdvancedPatches({ configText, setConfigText, showLongContextOverride, onPatched }: {
  configText: string;
  setConfigText: Dispatch<SetStateAction<string>>;
  showLongContextOverride: boolean;
  onPatched?: (text: string, field: string) => void;
}) {
  const feedback = useFeedback();
  const { t } = useTranslation("profiles");
  const settings = useMemo(() => readSettings(configText), [configText]);
  const [draft, setDraft] = useState<string | null>(null);
  const [patchingLongContext, setPatchingLongContext] = useState(false);
  const [patchingSystemProxy, setPatchingSystemProxy] = useState(false);
  const longContextEnabled = showLongContextOverride && settings.longContextEnabled;

  async function patch(run: () => Promise<string>, setBusy: (busy: boolean) => void,
    errorKey: "edit.errorLongContext" | "edit.errorCompactLimit" | "edit.errorSystemProxy", field?: string) {
    setBusy(true);
    try {
      const next = await run();
      if (field) onPatched?.(next, field);
      setConfigText(next);
    } catch (error) { feedback.error(t(errorKey, { error: String(error) })); }
    finally { setBusy(false); }
  }

  return {
    showLongContextOverride, longContextEnabled, compactTokenLimit: draft ?? settings.compactTokenLimit, patchingLongContext,
    systemProxyEnabled: settings.systemProxyEnabled, patchingSystemProxy,
    async toggleLongContext(enabled: boolean) {
      if (patchingLongContext) return;
      await patch(() => api.codexPatchChatgptContextConfig(configText, enabled, settings.compactTokenLimit ? Number(settings.compactTokenLimit) : null),
        setPatchingLongContext, "edit.errorLongContext", enabled ? "model_context_window" : undefined);
    },
    updateCompactTokenLimitInput(value: string) {
      if (!longContextEnabled || patchingLongContext) return;
      setDraft(value);
      const limit = Number(value);
      if (!value || validLimit(limit)) setConfigText((text) => replaceCompactTokenLimitText(text, value ? String(limit) : ""));
    },
    async updateCompactTokenLimit() {
      setDraft(null);
      if (!draft || patchingLongContext) return;
      if (!validLimit(Number(draft))) return feedback.error(t("edit.compactLimitRange"));
      await patch(() => api.codexPatchChatgptContextConfig(configText, true, Number(draft)),
        setPatchingLongContext, "edit.errorCompactLimit", "model_auto_compact_token_limit");
    },
    async toggleSystemProxy(enabled: boolean) {
      if (patchingSystemProxy) return;
      await patch(() => api.codexPatchSystemProxyConfig(configText, enabled),
        setPatchingSystemProxy, "edit.errorSystemProxy", enabled ? "respect_system_proxy" : undefined);
    },
  };
}
