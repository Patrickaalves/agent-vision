import { useTranslation } from "react-i18next";
import type { TokenUsage } from "@/api";
import { cx } from "@/lib/cx";
import { compactCount, count } from "@/lib/format";

export function TokenBreakdown({ tokens, showCache = false, vertical = false }: { tokens: TokenUsage; showCache?: boolean; vertical?: boolean }) {
  const { t } = useTranslation();
  const metrics = [
    { key: "input", value: tokens.input, color: "text-primary" },
    { key: "output", value: tokens.output, color: "text-muted-fg" },
  ];
  if (showCache && tokens.cached) metrics.push({ key: "cacheRead", value: tokens.cached, color: "text-fg" });
  if (showCache && tokens.cache_write) metrics.push({ key: "cacheWrite", value: tokens.cache_write, color: "text-fg" });
  if (vertical) return (
    <span className="flex flex-col gap-1 text-xs tabular-nums">
      {metrics.map(({ key, value }) => (
        <span key={key} className="flex justify-between gap-2" title={t("task.tokenCount." + key, { value: count(value) })}>
          <span className="text-muted-fg">{t("details." + key)}</span>
          <span className="font-medium">{count(value)}</span>
        </span>
      ))}
    </span>
  );
  return (
    <span className="flex items-baseline gap-1.5 overflow-x-auto text-xs tabular-nums">
      {metrics.map(({ key, value, color }) => {
        const label = t(`task.tokenShort.${key}`, { value: compactCount(value) });
        const exact = t(`task.tokenCount.${key}`, { value: count(value) });
        return (
          <span key={key} title={exact} className={cx("border-line shrink-0 whitespace-nowrap not-first:border-s not-first:ps-1.5", color)}>
            {label === exact ? label : <><span aria-hidden>{label}</span><span className="sr-only">{exact}</span></>}
          </span>
        );
      })}
    </span>
  );
}
