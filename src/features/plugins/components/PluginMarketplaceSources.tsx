import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { saveShortcut } from "../../../app/saveShortcut";
import { useFeedback } from "../../../app/Feedback";
import { LoadingSpinner } from "../../../components/LoadingSpinner";
import SourceLink from "./SourceLink";

/** 市场名称、来源链接和右侧操作共用一套行布局。 */
export function PluginMarketplaceRow({ name, source, children }: {
  name: string;
  source: string;
  children?: ReactNode;
}) {
  return (
    <div className="apple-list-row">
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold">{name}</div>
        <div className="flex items-center gap-1">
          <SourceLink source={source} />
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{children}</div>
    </div>
  );
}

/** 两端共用市场源表单，市场行和 CLI 操作由各客户端提供。 */
export default function PluginMarketplaceSources({ marketplaces, loaded, busy, onAdd, children }: {
  marketplaces: { name: string }[];
  loaded: boolean;
  busy: boolean;
  onAdd: (source: string) => Promise<{ name: string }>;
  children: ReactNode;
}) {
  const { t } = useTranslation("plugins");
  const feedback = useFeedback();
  const [source, setSource] = useState("");
  const [adding, setAdding] = useState("");
  const add = async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || adding || busy) return;
    setAdding(trimmed);
    try {
      const marketplace = await onAdd(trimmed);
      if (trimmed === source.trim()) setSource("");
      feedback.success(t("sources.addedToast", { name: marketplace.name }));
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setAdding("");
    }
  };
  return (
    <fieldset className="min-w-0 space-y-4" disabled={busy || Boolean(adding)}>
      <form data-save-scope className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); return add(source); }}>
        <input className="app-input min-w-0 flex-1" aria-label={t("add.marketSourceTitle")} placeholder={t("add.marketPlaceholder")} value={source} onChange={(event) => setSource(event.target.value)} />
        <button aria-keyshortcuts={saveShortcut} type="submit" className="apple-action-button apple-action-button--small app-button--primary" disabled={!source.trim()}>
          {adding && adding === source.trim() ? <LoadingSpinner /> : <Plus size={16} strokeWidth={2} />}
          {t("sources.add")}
        </button>
      </form>
      <div className="flex items-center gap-2">
        <div className="field-label">{t("marketplace")}</div>
        {loaded ? <span className="apple-chip">{marketplaces.length}</span> : <LoadingSpinner />}
      </div>
      {marketplaces.length ? <div className="apple-group apple-list-card">{children}</div> : loaded ? <p className="muted text-sm">{t("claudePlugin.noMarkets")}</p> : null}
    </fieldset>
  );
}
