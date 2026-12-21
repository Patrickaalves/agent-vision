import type { ReactNode } from "react";
import { AutomationNav } from "@/components/automations/AutomationNav";
import { BotsGuide } from "@/components/bots/BotsGuide";

/**
 * O esqueleto de uma tela de área (Automações, Aprovações): a navegação da área, o título, a ação principal, a ajuda e o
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

/** As telas do cadastro dos bots (Agents, Vínculos), com a navegação das Automações e a ajuda. */
export function BotsArea({ title, subtitle, actions, fill, children }: {
  title: string;
  subtitle: string;
  actions?: ReactNode;
  fill?: boolean;
  children: ReactNode;
}) {
  return (
    <AreaPage nav={<AutomationNav />} guide={<BotsGuide />} title={title} subtitle={subtitle} actions={actions} fill={fill}>
      {children}
    </AreaPage>
  );
}

/** Ação principal de uma tela (um por área, na cor de destaque). */
export const PRIMARY = "bg-primary text-primary-fg border-primary";
