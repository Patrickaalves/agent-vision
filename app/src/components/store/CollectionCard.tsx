import { useTranslation } from "react-i18next";
import { PlainButton } from "@/components/PlainButton";
import { cx } from "@/lib/cx";
import { localized } from "@/lib/packages";
import type { CollectionView } from "@/lib/store-page";
import { PackageCover } from "./PackageCover";

function useCount({ packages }: CollectionView): string {
  const { t } = useTranslation();
  const here = packages.filter(({ pkg }) => pkg.installed).length;
  return [t("store.collection.count", { count: packages.length }),
    here === packages.length ? t("store.collection.allHere") : here > 0 && t("store.collection.here", { count: here })].filter(Boolean).join(" · ");
}

/** As capas juntas, até quatro. Com três, a primeira ocupa a altura toda. */
function Mosaic({ collection: { packages } }: { collection: CollectionView }) {
  const shown = packages.slice(0, 4);
  return (
    <span className="bg-line grid size-full auto-rows-fr grid-cols-2 gap-px">
      {shown.map(({ pkg }, i) => <span key={pkg.id} className={cx("block min-h-0 min-w-0 overflow-hidden", shown.length === 3 && i === 0 && "row-span-2")}><PackageCover pkg={pkg} size="cell" /></span>)}
    </span>
  );
}

export function CollectionCard({ collection, onOpen }: { collection: CollectionView; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const name = localized(collection.name, i18n.language);
  const open = t("store.collection.open", { name });
  return (
    <li aria-label={name} className="border-line flex flex-col overflow-hidden rounded-lg border bg-[var(--av-surface)]">
      <PlainButton aria-label={open} title={open} onClick={onOpen} className="border-line block h-40 cursor-pointer border-b"><Mosaic collection={collection} /></PlainButton>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <h3 className="text-sm font-semibold">{name}</h3>
        <p className="text-muted-fg text-sm">{localized(collection.summary, i18n.language)}</p>
        <p className="text-muted-fg mt-auto text-xs">{useCount(collection)}</p>
      </div>
    </li>
  );
}

/** A coleção numa linha, na página de um pacote dela. */
export function CollectionLine({ collection, onOpen }: { collection: CollectionView; onOpen: () => void }) {
  const { i18n } = useTranslation();
  return (
    <li>
      <PlainButton onClick={onOpen} className="border-line hover:bg-muted flex w-full cursor-pointer flex-col rounded-lg border p-3 text-start text-sm">
        <span className="font-medium">{localized(collection.name, i18n.language)}</span>
        <span className="text-muted-fg text-xs">{useCount(collection)}</span>
      </PlainButton>
    </li>
  );
}
