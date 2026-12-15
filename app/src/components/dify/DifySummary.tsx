// A ligação pronta, em resumo: o endereço, o login do console, os apps com chave e o que os agents ganham. Daqui se
// testa a ligação gravada, troca a ligação (abre o passo a passo com o formulário preenchido) e desliga, com a
// confirmação dizendo o que muda e o que fica.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PencilIcon, PlugZapIcon, PowerIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import type { DifyStatus, DifyTestReport } from "@/api";
import { TestReport } from "@/components/dify/DifyTestReport";
import { cx } from "@/lib/cx";
import { useDifyApps, useSaveDifyConnection, useTestSavedDify } from "@/lib/daemon/dify";

export function DifySummary({ status, onEdit }: { status: DifyStatus; onEdit: () => void }) {
  const { t } = useTranslation();
  const test = useTestSavedDify();
  const save = useSaveDifyConnection();
  const apps = useDifyApps(status.ready);
  const [report, setReport] = useState<DifyTestReport | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const defined = (name: string) => status.secrets.find((s) => s.name === name)?.defined ?? false;
  const missing = status.secrets.filter((s) => !s.defined).length;
  const steps = apps.data?.apps.reduce((n, app) => n + (app.used_by?.length ?? 0), 0);

  const runTest = async () => {
    setTestError(null);
    setReport(null);
    try {
      setReport(await test.mutateAsync());
    } catch (e) {
      setTestError(e instanceof Error && e.message ? e.message : t("dify.test.error"));
    }
  };
  const disconnect = () => {
    save.mutate(
      { enabled: false, base_url: status.base_url, apps: status.apps, console: status.console },
      {
        onSuccess: () => toast.success(t("dify.summary.disconnected")),
        onError: (e) => toast.error(e.message || t("dify.connect.error")),
      },
    );
  };

  return (
    <div aria-label={t("dify.summary.title")} role="group" className="border-line flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{t("dify.summary.title")}</h3>
        <span className="bg-completed/10 text-completed rounded-pill px-2 py-0.5 text-xs">{t("dify.summary.on")}</span>
        <span className="text-muted-fg text-xs">{t("dify.connect.ready")}</span>
      </div>
      <dl className="grid grid-cols-[fit-content(12rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-fg">{t("dify.summary.address")}</dt>
        <dd className="font-mono break-all">{status.base_url}</dd>
        <dt className="text-muted-fg">{t("dify.summary.console")}</dt>
        <dd className="flex flex-col">
          {status.console ? (
            <>
              <span className="font-mono text-xs break-all">{status.console.email}</span>
              <span className={cx("text-xs", defined(status.console.email) && defined(status.console.password) ? "text-muted-fg" : "text-failed")}>
                {t(defined(status.console.email) && defined(status.console.password) ? "dify.summary.consoleOk" : "dify.summary.consoleMissing")}
              </span>
            </>
          ) : (
            <>
              <span>{t("dify.summary.consoleNone")}</span>
              <span className="text-muted-fg text-xs">{t("dify.summary.consoleNoneHint")}</span>
            </>
          )}
        </dd>
        <dt className="text-muted-fg">{t("dify.summary.apps")}</dt>
        <dd>{t("dify.summary.appsCount", { count: status.apps.length })}</dd>
        {missing > 0 && (
          <>
            <dt className="text-muted-fg">{t("dify.summary.vault")}</dt>
            <dd className="text-failed">{t("dify.summary.vaultMissing", { count: missing })}</dd>
          </>
        )}
        <dt className="text-muted-fg">{t("dify.summary.agents")}</dt>
        <dd className="text-muted-fg text-xs">{t("dify.summary.agentsText")}</dd>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void runTest()} disabled={test.isPending}>
          <PlugZapIcon aria-hidden className="size-4" /> {t(test.isPending ? "dify.summary.testing" : "dify.summary.test")}
        </Button>
        <Button onClick={onEdit}><PencilIcon aria-hidden className="size-4" /> {t("dify.summary.edit")}</Button>
        <Button className="text-failed" disabled={save.isPending} onClick={() => setConfirming(true)}>
          <PowerIcon aria-hidden className="size-4" /> {t("dify.summary.disconnect")}
        </Button>
      </div>
      <p className="text-muted-fg text-xs">{t("dify.summary.hint")}</p>
      {testError && <p role="alert" className="text-failed text-sm break-words">{testError}</p>}
      {report && <TestReport report={report} />}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogBackdrop />
        <AlertDialogContent className="modal-confirm">
          <AlertDialogTitle className="text-lg font-semibold">{t("dify.summary.disconnectTitle")}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">{t("dify.summary.disconnectIntro")}</AlertDialogDescription>
          <h4 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("dify.summary.changes")}</h4>
          <ul className="flex list-disc flex-col gap-1 ps-4 text-sm">
            <li>{t("dify.summary.changeTools")}</li>
            <li>{steps === undefined ? t("dify.summary.changeStepsUnknown") : t("dify.summary.changeSteps", { count: steps })}</li>
            <li>{t("dify.summary.changeVault")}</li>
            <li>{t("dify.summary.changeTriggers")}</li>
          </ul>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>{t("dify.trigger.cancel")}</AlertDialogClose>
            <AlertDialogClose value="confirm" className="text-failed" data-agent-confirm={t("dify.summary.disconnectTitle")} onClick={disconnect}>
              {t("dify.summary.disconnectConfirm")}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
