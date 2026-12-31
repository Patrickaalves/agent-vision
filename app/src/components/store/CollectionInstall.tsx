import { useState, type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import type { InstalledPackage } from "@/api";
import { ActionButton } from "@/components/ActionButton";
import { Disclosure } from "@/components/Disclosure";
import { localized, packageClass, packagePlanQuery, packageType, pluginItem, serverItem, storeLanguage, useInstallPackage, type PackageView, type PluginItem } from "@/lib/packages";
import { scopeLabel, useApiScopes, usePlugins } from "@/lib/plugins";
import { mainItem, PackageState, ServerActions, usePackageStatus } from "./PackageCard";
import { itemAccess, ServerFacts, useOpenGuide, useTypeLine, type GuideType } from "./PackageContents";
import { Files, itemNotes } from "./PackageReview";

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-2">
    <h3 className="text-sm font-medium">{title}</h3>
    <ul className="border-line divide-line divide-y rounded-lg border">{children}</ul>
  </section>
);
const Entry = ({ name, note, children }: { name: string; note?: string; children?: ReactNode }) => (
  <li aria-label={name} className="flex flex-col gap-2 p-3 text-sm">
    <p className="flex flex-wrap items-baseline justify-between gap-x-3"><span className="font-medium">{name}</span>{note && <span className="text-muted-fg text-xs">{note}</span>}</p>
    {children}
  </li>
);

/** O comando e as permissões de um plugin, em duas linhas. */
function PluginLine({ item: { asks } }: { item: PluginItem }) {
  const { t } = useTranslation();
  const scopes = useApiScopes().data;
  return <>
    <p className="text-muted-fg">{[t(asks.network ? "store.asks.network" : "store.asks.offline"), ...(asks.scopes.length === 0 ? [t("store.asks.scopes", { count: 0 })] : asks.scopes.map((scope) => scopeLabel(t, scope, scopes)))].join(" · ")}</p>
    <code className="bg-muted block rounded-sm px-2 py-1 font-mono text-xs break-all">{asks.command.join(" ")}</code>
  </>;
}

/** O que falta para o pacote começar a valer, e o botão que leva até lá. */
function Next({ pkg, close }: { pkg: PackageView; close: () => void }) {
  const { t, i18n } = useTranslation();
  const openGuide = useOpenGuide();
  const item = mainItem(pkg.items);
  const status = usePackageStatus(pkg);
  const plugin = usePlugins().data?.find((other) => other.id === pluginItem(pkg)?.id);
  const target = pkg.installed?.placed?.find((placed) => placed.item === item.id)?.target;
  return (
    <li aria-label={localized(pkg.name, i18n.language)} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
      <div className="min-w-0 flex-[1_1_16rem]">
        <p className="flex items-center gap-2 font-medium">{localized(pkg.name, i18n.language)}<PackageState pkg={pkg} /></p>
        <p className="text-muted-fg">{t(status === "enabled" ? "store.next.on" : `store.next.${item.type}`)}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {plugin && <ActionButton id="plugins.approve" target={{ kind: "plugin", plugin }} />}
        {item.type === "connection" && <ServerActions pkg={pkg} />}
        {packageClass(pkg) === "look" && <ActionButton id="packages.use" target={{ kind: "package", pkg }} />}
        {target && item.type !== "connection" && <Button onClick={() => { close(); openGuide(item.type as GuideType, target); }}>{t(`store.openItem.${item.type}`)}</Button>}
      </div>
    </li>
  );
}

/** Instalar vários pacotes: uma leitura só antes, e uma lista do que falta depois. Cada um entra do mesmo jeito que entraria sozinho. */
export function CollectionInstall({ packages, onClose }: { packages: readonly PackageView[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const language = storeLanguage(i18n.language);
  const say = (pkg: PackageView) => localized(pkg.name, i18n.language);
  const install = useInstallPackage();
  const typeLine = useTypeLine();
  const [records, setRecords] = useState<Readonly<Record<string, InstalledPackage>>>({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const guides = packages.filter((pkg) => packageClass(pkg) === "owned" && packageType(pkg) !== "connection");
  const plans = useQueries({ queries: guides.map((pkg) => packagePlanQuery({ id: pkg.id, sha256: pkg.sha256, language })) });
  const left = packages.filter((pkg) => !records[pkg.id]);
  const plugins = packages.flatMap((pkg) => { const item = pluginItem(pkg); return item ? [{ pkg, item }] : []; });
  const servers = packages.flatMap((pkg) => { const item = serverItem(pkg); return item ? [{ pkg, item }] : []; });
  const looks = packages.filter((pkg) => packageClass(pkg) === "look");
  const problem = error ?? plans.find((plan) => plan.error)?.error?.message;

  const confirm = async () => {
    setError(undefined);
    setWorking(true);
    for (const pkg of left) {
      try {
        const record = await install.mutateAsync({ id: pkg.id, sha256: pkg.sha256, language, replace: [] });
        setRecords((prev) => ({ ...prev, [pkg.id]: record }));
      } catch (e) {
        // Os que já entraram ficam: tentar de novo pega só os que faltam.
        setError(t("store.collection.failed", { name: say(pkg), reason: e instanceof Error ? e.message : String(e) }));
        break;
      }
    }
    setWorking(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !working && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-md max-h-[calc(100dvh-2rem)] gap-4 overflow-hidden">
        <div className="space-y-1">
          <DialogTitle className="text-lg font-semibold">{t(left.length === 0 ? "store.collection.doneTitle" : "store.collection.reviewTitle", { count: packages.length })}</DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t(left.length === 0 ? "store.collection.done" : "store.collection.review")}</DialogDescription>
        </div>
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
          {left.length === 0 ? (
            <ul aria-label={t("store.collection.doneTitle", { count: packages.length })} className="border-line divide-line divide-y rounded-lg border">{packages.map((pkg) => <Next key={pkg.id} pkg={{ ...pkg, installed: records[pkg.id]! }} close={onClose} />)}</ul>
          ) : <>
            {guides.length > 0 && (
              <Group title={t("store.collection.groupTexts")}>
                {guides.map((pkg, at) => {
                  const plan = plans[at]?.data?.items ?? [];
                  const access = pkg.items.map(itemAccess).filter((one) => one !== null);
                  const notes = plan.flatMap((one) => { const item = pkg.items.find((other) => other.id === one.id); return item ? itemNotes(t, i18n.language, item, one) : []; });
                  return (
                    <Entry key={pkg.id} name={say(pkg)} note={[typeLine(pkg), access.length > 0 && t(access.includes("full") ? "store.access.full" : "store.access.read_only")].filter(Boolean).join(" · ")}>
                      {notes.map((note) => <p key={note} className="text-muted-fg">{note}</p>)}
                      {plans[at]?.isPending ? <p role="status" className="av-shimmer text-muted-fg">{t("store.loading")}</p> : plan.length > 0 && (
                        <Disclosure summary={<span className="text-muted-fg text-sm">{t("store.collection.read")}</span>}>
                          <div className="mt-2 flex flex-col gap-3">
                            {plan.map((one) => <div key={one.id} className="flex flex-col gap-1">{plan.length > 1 && <h4 className="text-xs font-medium">{one.target}</h4>}<Files files={one.files} change={one.change} /></div>)}
                          </div>
                        </Disclosure>
                      )}
                    </Entry>
                  );
                })}
              </Group>
            )}
            {plugins.length > 0 && <Group title={t("store.collection.groupPlugins")}>{plugins.map(({ pkg, item }) => <Entry key={pkg.id} name={say(pkg)} note={item.needs ? localized(item.needs, i18n.language) : undefined}><PluginLine item={item} /></Entry>)}</Group>}
            {servers.length > 0 && <Group title={t("store.collection.groupServers")}>{servers.map(({ pkg, item }) => <Entry key={pkg.id} name={say(pkg)}><ServerFacts item={item} /></Entry>)}</Group>}
            {looks.length > 0 && <Group title={t("store.collection.groupLooks")}>{looks.map((pkg) => <Entry key={pkg.id} name={say(pkg)} note={typeLine(pkg)} />)}</Group>}
          </>}
        </div>
        {problem && <p role="alert" className="text-failed text-sm break-words">{problem}</p>}
        <div className="flex justify-end gap-2">
          {left.length === 0 ? <DialogClose>{t("store.close")}</DialogClose> : <>
            <DialogClose disabled={working}>{t(Object.keys(records).length > 0 ? "store.close" : "store.cancel")}</DialogClose>
            <Button className="bg-primary text-primary-fg border-primary" disabled={working || plans.some((plan) => !plan.data)} onClick={() => void confirm()}>
              {working ? t("store.collection.installing", { done: packages.length - left.length + 1, count: packages.length }) : t("store.collection.install", { count: left.length })}
            </Button>
          </>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
