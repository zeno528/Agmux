import { Blocks } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getCachedPluginIcon, loadPluginIcon } from "../../../app/managementDataCache";
import SourceLink from "./SourceLink";

function usePluginIcon(iconPath?: string | null): string | null {
  const [loaded, setLoaded] = useState(() => ({ path: iconPath, src: getCachedPluginIcon(iconPath) }));
  useEffect(() => {
    if (!iconPath || getCachedPluginIcon(iconPath)) return;
    let alive = true;
    void loadPluginIcon(iconPath).catch(() => null).then((src) => {
      if (alive) setLoaded({ path: iconPath, src });
    });
    return () => {
      alive = false;
    };
  }, [iconPath]);
  return getCachedPluginIcon(iconPath) ?? (loaded.path === iconPath ? loaded.src : null);
}

/** 看板卡片：图标 + 名称/来源 + 右上主操作，描述两行截断，底部元信息与次要操作分区。 */
export function PluginCard({ name, source, sourceUrl, description, iconPath, thirdParty, action, meta, foot, onOpen }: {
  name: string;
  source?: string;
  sourceUrl?: string | null;
  description?: ReactNode;
  /** 插件目录内的本地图标路径；缺省、读取失败或解码失败显示默认插件图标。 */
  iconPath?: string | null;
  thirdParty?: boolean;
  action?: ReactNode;
  meta?: ReactNode;
  foot?: ReactNode;
  onOpen?: () => void;
}) {
  const { t } = useTranslation("plugins");
  const iconSrc = usePluginIcon(iconPath);
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const effectiveSrc = iconSrc && failedPath !== iconPath ? iconSrc : null;
  return (
    <div className="plugin-card">
      <div className="plugin-card-head">
        <span className="plugin-card-icon" aria-hidden="true">
          {effectiveSrc ? (
            <img className="plugin-card-icon-img" src={effectiveSrc} alt=""
              onError={() => setFailedPath(iconPath ?? null)}
            />
          ) : <Blocks size={18} strokeWidth={2} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {onOpen ? (
              <button type="button" className="plugin-card-name plugin-card-name--link truncate" title={name} onClick={onOpen}>{name}</button>
            ) : (
              <span className="plugin-card-name block truncate" title={name}>{name}</span>
            )}
            {thirdParty ? <span className="apple-chip shrink-0">{t("origin.thirdParty")}</span> : null}
          </div>
          {source ? <div className="muted meta-xs truncate">
            {thirdParty && sourceUrl ? <SourceLink source={sourceUrl} label={source} /> : source}
          </div> : null}
        </div>
        {action}
      </div>
      {description ? <p className="plugin-card-desc muted">{description}</p> : null}
      {meta || foot ? (
        <div className="plugin-card-foot">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">{meta}</div>
          <div className="flex shrink-0 items-center gap-1">{foot}</div>
        </div>
      ) : null}
    </div>
  );
}
