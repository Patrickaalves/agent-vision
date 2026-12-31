import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { localized, type PluginItem } from "@/lib/packages";
import { scopeLabel, useApiScopes } from "@/lib/plugins";
import { Facts } from "./PackageContents";

/** Os lugares do app em que o plugin aparece. O que esta versão ainda não sabe nomear fica de fora. */
export function usePluginPlaces(item: PluginItem | undefined): string[] {
  const { t, i18n } = useTranslation();
  if (!item) return [];
  const places = [...(item.offers.screens.length > 0 ? ["screen"] : []), ...(item.offers.places ?? [])];
  return places.map((place) => `plugins.approve.where.${place}`).filter((key) => i18n.exists(key)).map((key) => t(key));
}

/** O que o plugin vai pedir, antes de baixar. A aprovação de verdade vem depois de instalar, com o manifesto dele. */
export function PluginAsks({ item, stacked }: { item: PluginItem; stacked?: boolean }) {
  const { t, i18n } = useTranslation();
  const { asks, offers, needs } = item;
  const scopes = useApiScopes().data;
  const places = usePluginPlaces(item);
  const gives = [offers.tools && t("plugins.approve.offersTools"), offers.events && t("plugins.approve.offersEvents")].filter(Boolean).join("; ");
  const rows: [string, ReactNode][] = [
    ...(needs ? [[t("store.needs"), localized(needs, i18n.language)] as [string, ReactNode]] : []),
    [t("plugins.approve.network"), t(asks.network ? "plugins.approve.networkOn" : "plugins.approve.networkOff")],
    [t("plugins.approve.scopes"), asks.scopes.length === 0 ? t("plugins.approve.noScopes")
      : <ul className="flex flex-col gap-1">{asks.scopes.map((scope) => <li key={scope}>{scopeLabel(t, scope, scopes)}</li>)}</ul>],
    ...(asks.max_autonomy ? [[t("plugins.approve.maxAutonomy"), t(`task.autonomy.${asks.max_autonomy}`)] as [string, ReactNode]] : []),
    ...(places.length > 0 ? [[t("store.places"), <ul className="flex flex-col gap-1">{places.map((place) => <li key={place}>{place}</li>)}</ul>] as [string, ReactNode]] : []),
    [t("plugins.approve.offers"), gives || t("plugins.approve.offersNothing")],
    [t("plugins.approve.command"), <code className="bg-muted block rounded-sm px-2 py-1 font-mono text-xs break-all">{asks.command.join(" ")}</code>],
  ];
  return <Facts rows={rows} stacked={stacked} />;
}
