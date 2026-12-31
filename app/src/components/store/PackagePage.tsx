import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSystem } from "@/lib/daemon";
import { bytes, dateTime } from "@/lib/format";
import { localized, packageClass, packageType, pluginItem, type PackageView } from "@/lib/packages";
import type { CollectionView } from "@/lib/store-page";
import { PlainButton } from "@/components/PlainButton";
import { cx } from "@/lib/cx";
import { CollectionLine } from "./CollectionCard";
import { PackageActions, PackageNotice, PackageState } from "./PackageCard";
import { PackageChanges } from "./PackageChanges";
import { Facts, PackageContents, useTypeLine } from "./PackageContents";
import { PackageCover, Shot } from "./PackageCover";
import { PageTitle } from "./PageTitle";
import { PluginAsks } from "./PluginAsks";

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="max-w-2xl"><h2 className="mb-2 font-semibold">{title}</h2>{children}</section>
);
const Side = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="border-line rounded-lg border p-3"><h2 className="mb-2 text-sm font-medium">{title}</h2>{children}</section>
);

/** A capa e os prints. Com mais de um, a pessoa escolhe qual ver grande. */
function Gallery({ pkg }: { pkg: PackageView }) {
  const { t, i18n } = useTranslation();
  const [at, setAt] = useState(0);
  const shots = pkg.page?.shots ?? [];
  const shown = shots[at - 1];
  const frame = "border-line overflow-hidden border";
  return (
    <div className="flex flex-col gap-2">
      <div className={cx(frame, "bg-muted aspect-video rounded-md")}>{shown ? <Shot shot={shown} whole alt={localized(shown.alt, i18n.language)} /> : <PackageCover pkg={pkg} size="page" />}</div>
      {shots.length > 0 && (
        <div role="group" aria-label={t("store.page.shots")} className="flex flex-wrap gap-2">
          {[null, ...shots].map((shot, i) => {
            const label = shot ? localized(shot.alt, i18n.language) : t("store.page.cover");
            return (
              <PlainButton key={i} aria-label={label} title={label} aria-pressed={at === i} onClick={() => setAt(i)}
                className={cx(frame, "h-16 w-28 cursor-pointer rounded-sm", at === i ? "outline-fg outline-2" : "bg-muted")}>
                {shot ? <Shot shot={shot} whole /> : <PackageCover pkg={pkg} size="thumb" />}
              </PlainButton>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Um pacote de perto: o que a loja conta dele, o que ele pede e onde ele se encaixa. */
export function PackagePage({ pkg, collections, onCollection }: { pkg: PackageView; collections: readonly CollectionView[]; onCollection: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const plugin = pluginItem(pkg);
  const windows = useSystem(!!plugin).data?.windows_plugin_trust === true;
  const type = packageType(pkg);
  const typeLine = useTypeLine();
  const { page } = pkg;
  const facts: [string, ReactNode][] = [
    [t("store.fact.version"), pkg.update && pkg.installed ? t("store.versionUpdate", { from: pkg.installed.version, to: pkg.version }) : pkg.version],
    [t("store.fact.license"), pkg.license],
    ...(pkg.size == null ? [] : [[t("store.fact.size"), bytes(pkg.size)] as [string, ReactNode]]),
    ...(pkg.installed ? [[t("store.fact.installedAt"), dateTime(pkg.installed.installed_at)] as [string, ReactNode]] : []),
  ];
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-[1_1_26rem]">
          <div className="flex items-center gap-2"><PageTitle>{localized(pkg.name, i18n.language)}</PageTitle><PackageState pkg={pkg} /></div>
          <p className="text-muted-fg text-sm">{typeLine(pkg)} · {pkg.author}</p>
          <p className="mt-2 max-w-2xl text-sm">{localized(pkg.summary, i18n.language)}</p>
        </div>
        <PackageActions pkg={pkg} main />
      </div>
      <PackageNotice pkg={pkg} />
      <div className="flex flex-wrap gap-6">
        <div className="flex min-w-0 flex-[999_1_32rem] flex-col gap-6">
          <Gallery pkg={pkg} />
          {page && (
            <Part title={t("store.page.about")}>
              <p className="text-sm leading-relaxed">{localized(page.about, i18n.language)}</p>
              {page.uses.length > 0 && <ul className="ms-4 mt-2 flex list-disc flex-col gap-1 text-sm leading-relaxed">{page.uses.map((use, i) => <li key={i}>{localized(use, i18n.language)}</li>)}</ul>}
            </Part>
          )}
          {page?.example && (
            <Part title={t("store.page.example")}>
              <dl className="border-line divide-line divide-y rounded-lg border text-sm">
                <div className="p-3"><dt className="text-muted-fg text-xs">{t("store.page.ask")}</dt><dd>{localized(page.example.ask, i18n.language)}</dd></div>
                <div className="p-3"><dt className="text-muted-fg text-xs">{t("store.page.answer")}</dt><dd className="whitespace-pre-line">{localized(page.example.answer, i18n.language)}</dd></div>
              </dl>
            </Part>
          )}
          {page && page.changes.length > 0 && <Part title={t("store.page.changes")}><PackageChanges changes={page.changes} /></Part>}
        </div>
        <aside className="flex min-w-0 flex-[1_1_17rem] flex-col gap-4">
          {plugin && <Side title={t("store.asks.title")}><PluginAsks item={plugin} stacked /></Side>}
          {packageClass(pkg) === "owned" && <PackageContents pkg={pkg} />}
          <Side title={t("store.page.install")}><p className="text-sm">{t(plugin && windows ? "store.does.pluginWindows" : `store.does.${type}`)}</p></Side>
          <Side title={t("store.page.facts")}><Facts rows={facts} /></Side>
          {collections.length > 0 && (
            <section aria-label={t("store.page.partOf")}>
              <h2 className="mb-2 text-sm font-medium">{t("store.page.partOf")}</h2>
              <ul className="flex flex-col gap-2">{collections.map((one) => <CollectionLine key={one.id} collection={one} onOpen={() => onCollection(one.id)} />)}</ul>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
