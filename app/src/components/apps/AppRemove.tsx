import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { toast } from "@ui-sdk/react/toast";
import type { InstalledApp, RemoveReport } from "@/api";
import { useRemoveApp } from "@/lib/daemon/apps";

/** A confirmação de remover um app, que lista o que ele criou; o resumo do que ficou vai a `onRemoved`. */
export function useRemoveAppDialog(onRemoved?: (report: RemoveReport) => void) {
  const { t } = useTranslation();
  const remove = useRemoveApp();
  const [confirming, setConfirming] = useState<InstalledApp>();
  const dialog = confirming && (
    <AlertDialog open onOpenChange={(open) => { if (!open) setConfirming(undefined); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg font-semibold">{t("apps.removeTitle", { name: confirming.name })}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">{t("apps.removeDescription")}</AlertDialogDescription>
          {confirming.created.length > 0 && (
            <ul aria-label={t("apps.removeWhat")} className="text-muted-fg list-disc pl-5 text-xs">
              {confirming.created.map((c) => <li key={`${c.kind}:${c.target}`}>{t(`apps.kind.${c.kind}`)}: {c.label}</li>)}
            </ul>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("apps.cancel")}</AlertDialogClose>
          <AlertDialogClose value="confirm" className="text-failed" onClick={() => {
            const app = confirming;
            remove.mutate(app.id, {
              onSuccess: (result) => {
                onRemoved?.(result);
                toast.success(t("apps.removed", { name: app.name }));
              },
            });
          }}>
            {t("apps.removeConfirm")}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { ask: setConfirming, dialog, remove };
}

/** O que a remoção fez: o que ficou porque a pessoa editou, e as conexões desligadas. */
export function RemoveSummary({ report }: { report: RemoveReport }) {
  const { t } = useTranslation();
  if (report.kept.length === 0 && report.disabled.length === 0) return null;
  return (
    <div role="status" className="border-line flex flex-col gap-1 rounded-lg border p-3 text-sm">
      <p>{t("apps.kept.title", { app: report.app })}</p>
      <ul className="text-muted-fg list-disc pl-5">
        {report.kept.map((kept) => (
          <li key={`${kept.item.kind}:${kept.item.target}`}>{t(`apps.kept.${kept.reason}`, { name: kept.item.label, defaultValue: kept.item.label })}</li>
        ))}
        {report.disabled.map((name) => <li key={`off:${name}`}>{t("apps.kept.disabled", { name })}</li>)}
      </ul>
    </div>
  );
}
