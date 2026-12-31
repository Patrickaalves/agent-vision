import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { bytes, dateTime } from "@/lib/format";
import { useSystem } from "@/lib/daemon";
import { localized, packageType, pluginItem, type PackageView, type PluginItem } from "@/lib/packages";
import { scopeLabel, useApiScopes } from "@/lib/plugins";
import { PackageActions, PackageNotice, PluginState } from "./PackageCard";
import { PackagePreview } from "./PackagePreview";

/** Um pacote de perto: a prévia grande, quem fez, com que licença e o que ele muda. */
export function PackageDetail({ pkg, onClose }: { pkg: PackageView; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const plugin = pluginItem(pkg);
  const windows = useSystem(!!plugin).data?.windows_plugin_trust === true;
  const facts: [string, string][] = [
    [t("store.fact.type"), t(`store.type.${packageType(pkg)}`)],
    [t("store.fact.version"), pkg.update && pkg.installed ? t("store.versionUpdate", { from: pkg.installed.version, to: pkg.version }) : pkg.version],
    [t("store.fact.author"), pkg.author],
    [t("store.fact.license"), pkg.license],
    ...(pkg.size == null ? [] : [[t("store.fact.size"), bytes(pkg.size)] as [string, string]]),
    ...(pkg.installed ? [[t("store.fact.installedAt"), dateTime(pkg.installed.installed_at)] as [string, string]] : []),
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-md gap-4">
        <div className="flex items-center gap-2">
          <DialogTitle className="text-lg font-semibold">{localized(pkg.name, i18n.language)}</DialogTitle>
          {plugin && pkg.installed && <PluginState id={plugin.id} />}
        </div>
        <DialogDescription className="text-muted-fg text-sm">{localized(pkg.summary, i18n.language)}</DialogDescription>
        <div className="border-line overflow-hidden rounded-md border"><PackagePreview pkg={pkg} large /></div>
        <p className="text-sm">{t(plugin && windows ? "store.does.pluginWindows" : `store.does.${packageType(pkg)}`)}</p>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          {facts.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-muted-fg text-xs">{label}</dt><dd className="break-words">{value}</dd></div>)}
        </dl>
        {plugin && <PluginAsks item={plugin} />}
        <PackageNotice pkg={pkg} />
        <div className="flex items-center justify-between gap-2">
          <PackageActions pkg={pkg} />
          <DialogClose>{t("store.close")}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** O que o plugin vai pedir, antes de baixar. A aprovação de verdade vem depois de instalar, com o manifesto dele. */
function PluginAsks({ item: { asks, offers, needs } }: { item: PluginItem }) {
  const { t, i18n } = useTranslation();
  const scopes = useApiScopes().data;
  const gives = [
    offers.screens.length > 0 && t("store.offers.screens", { list: [...new Set(offers.screens)].join(", ") }),
    offers.tools && t("plugins.approve.offersTools"),
    offers.events && t("plugins.approve.offersEvents"),
  ].filter(Boolean).join("; ");
  const rows: [string, ReactNode][] = [
    ...(needs ? [[t("store.needs"), localized(needs, i18n.language)] as [string, ReactNode]] : []),
    [t("plugins.approve.network"), t(asks.network ? "plugins.approve.networkOn" : "plugins.approve.networkOff")],
    [t("plugins.approve.scopes"), asks.scopes.length === 0 ? t("plugins.approve.noScopes")
      : <ul className="flex flex-col gap-1">{asks.scopes.map((scope) => <li key={scope}>{scopeLabel(t, scope, scopes)}</li>)}</ul>],
    ...(asks.max_autonomy ? [[t("plugins.approve.maxAutonomy"), t(`task.autonomy.${asks.max_autonomy}`)] as [string, ReactNode]] : []),
    [t("plugins.approve.offers"), gives || t("plugins.approve.offersNothing")],
    [t("plugins.approve.command"), <code className="bg-muted block rounded-sm px-2 py-1 font-mono text-xs break-all">{asks.command.join(" ")}</code>],
  ];
  return (
    <section aria-label={t("store.asks.title")} className="border-line rounded-lg border p-3">
      <h3 className="mb-2 text-sm font-medium">{t("store.asks.title")}</h3>
      <dl className="grid grid-cols-[fit-content(10rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        {rows.map(([label, value]) => <Fragment key={label}><dt className="text-muted-fg">{label}</dt><dd>{value}</dd></Fragment>)}
      </dl>
    </section>
  );
}
