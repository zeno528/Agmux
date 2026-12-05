import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, isTauri } from "../../../api";
import { useFeedback } from "../../../app/Feedback";

function sourceUrl(source: string): string | null {
  const value = source.trim();
  if (/^https?:\/\//i.test(value)) return value.replace(/\.git$/i, "");
  const githubSsh = value.match(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/)(.+?)(?:\.git)?$/i);
  if (githubSsh) return `https://github.com/${githubSsh[1]}`;
  if (/^[^/\s]+\/[^/\s]+(?:@[^/\s]+)?$/.test(value)) {
    const [repository, reference] = value.split("@", 2);
    return `https://github.com/${repository}${reference ? `/tree/${reference}` : ""}`;
  }
  return null;
}

export default function SourceLink({ source, label }: { source: string; label?: string }) {
  const feedback = useFeedback();
  const { t } = useTranslation("plugins");
  const [hoverSuppressed, setHoverSuppressed] = useState(false);
  const url = sourceUrl(source);
  const text = label ?? source.replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "");
  if (!url) return <span className={label === undefined ? "mono muted meta-xs break-all" : undefined}>{label ?? source}</span>;
  const isGithub = /github\.com/i.test(url);
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex max-w-full min-w-0 items-center gap-1 no-underline ${label === undefined ? "text-accent" : "transition-colors focus-visible:text-accent"} ${hoverSuppressed ? "" : "hover:text-accent"}`}
      data-hover-suppressed={hoverSuppressed || undefined}
      title={t("source.openTitle", { url })}
      aria-label={label === undefined ? (isGithub ? t("source.openGithub") : t("source.openSource")) : undefined}
      onPointerEnter={() => setHoverSuppressed(false)}
      onClick={(event) => {
        event.stopPropagation();
        // 打开外部页面时，原窗口可能仍保留鼠标离开前的 :hover。
        if (label !== undefined && event.detail > 0) {
          setHoverSuppressed(true);
          event.currentTarget.blur();
        }
        if (!isTauri) return;
        event.preventDefault();
        void api.openUrl(url).catch((error) => feedback.error(String(error)));
      }}
    >
      <span className={label === undefined ? "mono meta-xs break-all" : "truncate"}>{text}</span>
    </a>
  );
}
