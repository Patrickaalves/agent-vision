import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { ArrowRightIcon, PlugZapIcon, WorkflowIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import type { DifyAppSummary } from "@/api";
import { CARD, KindBadge, KindIcon, WhenList } from "@/components/automations/CardParts";
import { cx } from "@/lib/cx";
import { validateRootSearch } from "@/router-search";

/** Um app do Dify: se já dá para rodar e em quais workflows é um passo. O resto (testar, usar) é na tela do Dify. */
export function DifyCard({ app }: { app: DifyAppSummary }) {
  const { t } = useTranslation();
  const uses = app.used_by ?? [];
  return (
    <li aria-label={app.name} className={CARD}>
      <div className="flex items-start gap-3">
        <KindIcon icon={PlugZapIcon} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-start justify-between gap-2">
            <span className="truncate text-base font-semibold" title={app.name}>{app.name}</span>
            <KindBadge kind="dify" />
          </span>
          <span className="flex flex-wrap items-center gap-x-2 text-xs">
            {app.mode && <span className="text-muted-fg">{app.mode}</span>}
            <span className={cx("font-medium", app.has_key ? "text-completed" : "text-waiting")}>{t(app.has_key ? "dify.apps.hasKey" : "dify.apps.noKey")}</span>
          </span>
          {app.description && <p className="text-muted-fg line-clamp-3 text-sm">{app.description}</p>}
        </div>
      </div>
      <WhenList name={app.name} empty={t("dify.apps.notUsed")}
        chips={uses.length > 0 ? [{ key: "steps", icon: WorkflowIcon, text: t("dify.apps.usedIn", { count: uses.length }), hint: t("automations.when.steps") }] : []} />
      <div className="mt-auto flex flex-wrap gap-2">
        <Button render={<Link to="/dify" search={(s) => ({ ...validateRootSearch(s), app: app.id })} aria-label={t("automations.openDify", { name: app.name })} />}>
          <ArrowRightIcon aria-hidden className="size-4" /> <span>{t("automations.details")}</span>
        </Button>
      </div>
    </li>
  );
}
