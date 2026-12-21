import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { BotMessageSquareIcon, LinkIcon, UserCogIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { BotsGuide } from "@/components/bots/BotsGuide";
import { validateRootSearch } from "@/router-search";

const SUB_LINK =
  "text-muted-fg hover:text-fg hover:bg-[var(--av-hover-surface)] no-underline aria-[current=page]:bg-[var(--av-surface,var(--ui-muted))] aria-[current=page]:text-fg aria-[current=page]:font-medium aria-[current=page]:shadow-[inset_0_-2px_0_var(--ui-primary)] border-transparent bg-transparent shadow-none";

/**
 * O esqueleto de uma tela de área (Bots, Agenda): a navegação da área, o título, a ação principal, a ajuda e o
 * conteúdo, com o mesmo espaçamento. Com `fill`, o conteúdo ocupa a altura restante; quando ela fica pequena (a janela de
 * baixo subiu), ele para numa altura mínima e a tela rola, em vez de esmagar o conteúdo.
 */
export function AreaPage({ nav, guide, title, subtitle, actions, fill = false, children }: {
  nav?: ReactNode;
  guide?: ReactNode;
  title: string;
  subtitle: string;
  actions?: ReactNode;
  fill?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-6 md:px-8 [&>*]:shrink-0">
      {nav}
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">{title}</h1>
          <p className="text-muted-fg max-w-3xl text-sm">{subtitle}</p>
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </header>
      {guide}
      {fill ? <div className="flex min-h-[28rem] flex-1 flex-col">{children}</div> : children}
    </section>
  );
}

/** As três telas da área de bots (Bots, Agents, Vínculos), com a mesma navegação e a ajuda. */
export function BotsArea({ title, subtitle, actions, fill, children }: {
  title: string;
  subtitle: string;
  actions?: ReactNode;
  fill?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const nav = (
    <nav aria-label={t("bots.area.nav")} className="-mx-1 flex shrink-0 flex-wrap items-center gap-0.5">
      <Button render={<Link to="/bots" search={(s) => validateRootSearch(s)} activeOptions={{ exact: true, includeSearch: false }} />} className={SUB_LINK}>
        <BotMessageSquareIcon aria-hidden /> {t("bots.area.bots")}
      </Button>
      <Button render={<Link to="/agents" search={(s) => validateRootSearch(s)} activeOptions={{ includeSearch: false }} />} className={SUB_LINK}>
        <UserCogIcon aria-hidden /> {t("bots.area.agents")}
      </Button>
      <Button render={<Link to="/links" search={(s) => validateRootSearch(s)} />} className={SUB_LINK}>
        <LinkIcon aria-hidden /> {t("bots.area.links")}
      </Button>
    </nav>
  );
  return (
    <AreaPage nav={nav} guide={<BotsGuide />} title={title} subtitle={subtitle} actions={actions} fill={fill}>
      {children}
    </AreaPage>
  );
}

/** Ação principal de uma tela (um por área, na cor de destaque). */
export const PRIMARY = "bg-primary text-primary-fg border-primary";
