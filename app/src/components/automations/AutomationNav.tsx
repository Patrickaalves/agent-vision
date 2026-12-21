import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { BlocksIcon, CalendarClockIcon, ListChecksIcon, LinkIcon, PlugZapIcon, StoreIcon, UserCogIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { validateRootSearch } from "@/router-search";

const SUB_LINK =
  "text-muted-fg hover:text-fg hover:bg-[var(--av-hover-surface)] no-underline aria-[current=page]:bg-[var(--av-surface,var(--ui-muted))] aria-[current=page]:text-fg aria-[current=page]:font-medium aria-[current=page]:shadow-[inset_0_-2px_0_var(--ui-primary)] border-transparent bg-transparent shadow-none";

const SCREENS = [
  ["/automations", "automations.nav.list", BlocksIcon],
  ["/automations/runs", "automations.nav.runs", ListChecksIcon],
  ["/schedules", "nav.agenda", CalendarClockIcon],
  ["/agents", "bots.area.agents", UserCogIcon],
  ["/links", "bots.area.links", LinkIcon],
  ["/dify", "nav.dify", PlugZapIcon],
  ["/apps", "automations.nav.store", StoreIcon],
] as const;

/** A navegação comum das telas de Automações (ADR 0058): a mesma em todas, para ninguém procurar no menu. */
export function AutomationNav() {
  const { t } = useTranslation();
  return (
    <nav aria-label={t("automations.nav")} className="-mx-1 flex flex-wrap items-center gap-0.5">
      {SCREENS.map(([to, label, Icon]) => (
        <Button key={to} className={SUB_LINK}
          render={<Link to={to} search={(s) => validateRootSearch(s)} activeOptions={{ exact: to === "/automations", includeSearch: false }} />}>
          <Icon aria-hidden /> {t(label)}
        </Button>
      ))}
    </nav>
  );
}
