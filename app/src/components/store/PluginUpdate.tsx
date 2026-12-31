import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { localized, pluginItem, type PackageView } from "@/lib/packages";
import { changesSince, newAsks } from "@/lib/store-page";
import { PackageChanges } from "./PackageChanges";
import { PackageCover } from "./PackageCover";
import { PluginAsks } from "./PluginAsks";

/** Antes de atualizar um plugin: o que mudou e se ele passa a pedir algo a mais. Quem aprova o pedido novo é a tela de aprovação, depois. */
export function PluginUpdate({ pkg, onClose, onConfirm }: { pkg: PackageView; onClose: () => void; onConfirm: () => void }) {
  const { t, i18n } = useTranslation();
  const from = pkg.installed?.version ?? "";
  const changes = changesSince(pkg.page, from);
  const more = newAsks(pkg);
  const item = pluginItem(pkg);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-md max-h-[calc(100dvh-2rem)] gap-4 overflow-hidden">
        <div className="space-y-1">
          <DialogTitle className="text-lg font-semibold">{t("store.updateReview.title", { name: localized(pkg.name, i18n.language), version: pkg.version })}</DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t("store.updateReview.have", { version: from })}</DialogDescription>
        </div>
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
          <section aria-label={t("store.page.changes")} className="border-line overflow-hidden rounded-lg border">
            <div className="border-line h-44 border-b"><PackageCover pkg={pkg} /></div>
            <div className="p-3">
              <h3 className="mb-2 text-sm font-medium">{t("store.page.changes")}</h3>
              {changes.length > 0 ? <PackageChanges changes={changes} /> : <p className="text-muted-fg text-sm">{t("store.updateReview.untold")}</p>}
            </div>
          </section>
          <p className="text-sm">{t(more ? "store.updateReview.more" : "store.updateReview.same")}</p>
          {more && item && <section aria-label={t("store.asks.title")} className="border-line rounded-lg border p-3"><PluginAsks item={item} /></section>}
        </div>
        <div className="flex justify-end gap-2">
          <DialogClose>{t("store.cancel")}</DialogClose>
          <Button className="bg-primary text-primary-fg border-primary" onClick={onConfirm}>{t("store.update")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
