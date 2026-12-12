import { MonitorIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ClaudeDesktop } from "@/bindings/core";

export function DesktopBadge({ desktop }: { desktop: ClaudeDesktop }) {
  const { t } = useTranslation();
  const title = [t("session.desktop"), desktop.model, desktop.effort, desktop.archived && t("session.archived")].filter(Boolean).join(" · ");
  return (
    <span title={title} className="border-line text-muted-fg inline-flex shrink-0 items-center gap-1 rounded-pill border px-2 py-px text-xs">
      <MonitorIcon aria-hidden className="size-3" />{t("session.desktop")}
    </span>
  );
}
