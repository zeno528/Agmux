import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api";
import { useFeedback } from "../../app/Feedback";
import { LoadingSpinner } from "../../components/LoadingSpinner";
import { TrashIcon } from "../../components/TrashIcon";
import PluginMarketplaceSources, { PluginMarketplaceRow } from "./components/PluginMarketplaceSources";
import { isClaudeOfficialMarketplace } from "./claudePluginMeta";
import type { ClaudeMarketplace } from "../../types";

/** 市场源管理弹层的内容：增删改 Claude Code 的插件市场来源。 */
export default function ClaudePluginMarketplaceView({ marketplaces, loadError, onChanged }: {
  marketplaces: ClaudeMarketplace[] | null;
  loadError: string;
  onChanged: () => Promise<void>;
}) {
  const feedback = useFeedback();
  const { t } = useTranslation("plugins");
  const [busyMarket, setBusyMarket] = useState<string | null>(null);
  const thirdPartyMarketplaces = marketplaces?.filter((marketplace) => !isClaudeOfficialMarketplace(marketplace.name)) ?? [];

  const add = async (source: string) => {
    const marketplace = await api.claudeAddPluginMarketplace(source);
    await onChanged();
    return marketplace;
  };

  const remove = async (marketplace: ClaudeMarketplace) => {
    if (busyMarket) return;
    const confirmed = await feedback.confirm({
      title: t("claudePlugin.confirm.removeMarketTitle"),
      description: t("claudePlugin.confirm.removeMarketBody", { name: marketplace.name }),
      confirmText: t("claudePlugin.action.removeMarket"),
      destructive: true,
    });
    if (!confirmed) return;
    setBusyMarket(marketplace.name);
    try {
      await api.claudeRemovePluginMarketplace(marketplace.name);
      feedback.success(t("claudePlugin.toast.marketRemoved", { name: marketplace.name }));
      await onChanged();
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setBusyMarket(null);
    }
  };

  const update = async (marketplace: ClaudeMarketplace) => {
    if (busyMarket) return;
    setBusyMarket(marketplace.name);
    try {
      await api.claudeUpdatePluginMarketplace(marketplace.name);
      await onChanged();
      feedback.success(t("claudePlugin.toast.marketsRefreshed", { count: 1 }));
    } catch (error) {
      feedback.error(String(error));
    } finally {
      setBusyMarket(null);
    }
  };

  return (
    <div className="space-y-4">
      {loadError ? <p className="muted text-sm">{loadError}</p> : null}
      <PluginMarketplaceSources marketplaces={thirdPartyMarketplaces} loaded={marketplaces !== null || Boolean(loadError)} busy={busyMarket !== null} onAdd={add}>
        {thirdPartyMarketplaces.map((marketplace) => (
          <PluginMarketplaceRow key={marketplace.name} name={marketplace.name} source={marketplace.repo ?? marketplace.path ?? marketplace.installLocation ?? ""}>
            <button type="button" className="apple-icon-button" disabled={busyMarket !== null} title={t("claudePlugin.action.refreshMarkets")} aria-label={t("claudePlugin.refreshMarketAria", { name: marketplace.name })} onClick={() => void update(marketplace)}>
              {busyMarket === marketplace.name ? <LoadingSpinner /> : <RefreshCw size={16} strokeWidth={2} />}
            </button>
            <button type="button" className="apple-icon-button text-[var(--danger)]/70 hover:bg-(--danger)/10 hover:text-[var(--danger)]" disabled={busyMarket !== null} title={t("claudePlugin.action.removeMarket")} aria-label={t("claudePlugin.action.removeMarketAria", { name: marketplace.name })} onClick={() => void remove(marketplace)}>
              <TrashIcon />
            </button>
          </PluginMarketplaceRow>
        ))}
      </PluginMarketplaceSources>
    </div>
  );
}
