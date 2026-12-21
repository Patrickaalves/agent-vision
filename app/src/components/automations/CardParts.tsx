// As peças que os cartões de bot, workflow e app do Dify têm em comum, para os três lerem igual.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MessageSquarePlusIcon, type LucideIcon } from "lucide-react";

/** A lista em cartões. */
export const CARD_GRID = "grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,22rem),1fr))]";
export const CARD = "border-line flex flex-col gap-3 rounded-lg border p-4";

/** O que o cartão é, sempre no mesmo canto. */
export function KindBadge({ kind }: { kind: "bot" | "workflow" | "dify" }) {
  const { t } = useTranslation();
  return <span className="border-line text-muted-fg shrink-0 rounded-pill border px-2 text-xs leading-5">{t(`automations.kind.${kind}`)}</span>;
}

/** O ícone no lugar do rosto, para quem não tem um. */
export function KindIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <span aria-hidden className="bg-muted text-muted-fg grid size-12 shrink-0 place-items-center rounded-lg"><Icon className="size-6" /></span>;
}

export type Chip = { key: string; icon: LucideIcon; text: string; hint?: string };

/** Quando age, em pílulas; sem nenhuma, `empty` diz o que vale. */
export function WhenList({ name, chips, empty }: { name: string; chips: readonly Chip[]; empty: string }) {
  const { t } = useTranslation();
  return (
    <ul aria-label={t("automations.when", { name })} className="flex flex-wrap gap-1.5">
      {chips.length === 0 ? (
        <li className="text-muted-fg inline-flex items-center gap-1.5 text-xs">
          <MessageSquarePlusIcon aria-hidden className="size-3.5" /> {empty}
        </li>
      ) : chips.map(({ key, icon: Icon, text, hint }) => (
        <li key={key} title={hint} className="border-line bg-muted/40 inline-flex max-w-full items-center gap-1.5 rounded-pill border px-2 py-0.5 text-xs">
          <Icon aria-hidden className="text-muted-fg size-3.5 shrink-0" />
          <span className="truncate">{text}</span>
        </li>
      ))}
    </ul>
  );
}

/** Os dados curtos do pé do cartão. */
export const Facts = ({ children }: { children: ReactNode }) =>
  <dl className="text-muted-fg grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">{children}</dl>;
