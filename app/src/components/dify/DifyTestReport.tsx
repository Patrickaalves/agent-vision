// O resultado de «Testar»: o endereço, cada chave de app e o login do console, cada linha com o que deu e, quando
// falha, o que conferir (com os comandos do Docker para copiar).
import { useTranslation } from "react-i18next";
import { CheckCircle2Icon, XCircleIcon } from "lucide-react";
import type { DifyTestReport } from "@/api";
import { CopyLine } from "@/components/dify/DifyGuide";
import { cx } from "@/lib/cx";

export function TestReport({ report }: { report: DifyTestReport }) {
  const { t } = useTranslation();
  const line = (ok: boolean, text: string, key: string) => (
    <li key={key} className={cx("flex items-start gap-2", ok ? "text-completed" : "text-failed")}>
      {ok ? <CheckCircle2Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <XCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
      <span className="break-words">{text}</span>
    </li>
  );
  const login = report.console;
  const appFailed = report.apps.some((app) => !app.ok);
  return (
    <section aria-label={t("dify.test.title")} role="status" className="border-line flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <h3 className="text-xs font-semibold">{t("dify.test.title")}</h3>
      <ul className="flex flex-col gap-1">
        {line(
          report.reachable,
          report.reachable ? t("dify.test.reachable") : report.error ? t("dify.test.unreachable", { error: report.error }) : t("dify.test.unreachableNoReason"),
          "reach",
        )}
        {report.apps.map((app) =>
          line(
            app.ok,
            app.ok
              ? app.name ? t("dify.test.appOkNamed", { app: app.app, name: app.name }) : t("dify.test.appOk", { app: app.app })
              : app.error ? t("dify.test.appFailed", { app: app.app, error: app.error }) : t("dify.test.appFailedNoReason", { app: app.app }),
            `app:${app.app}`,
          ))}
        {report.reachable && (login === null ? (
          <li className="text-muted-fg">{t("dify.test.noConsole")}</li>
        ) : (
          line(
            login.ok,
            login.ok
              ? login.apps != null ? t("dify.test.consoleOk", { count: login.apps }) : t("dify.test.consoleOkNoCount")
              : t("dify.test.consoleFailed", { error: login.error ?? "" }),
            "console",
          )
        ))}
      </ul>
      {!report.reachable && (
        <div aria-label={t("dify.fix.unreachableTitle")} role="group" className="bg-muted/40 flex flex-col gap-1.5 rounded-md p-2">
          <p className="text-xs font-medium">{t("dify.fix.unreachableTitle")}</p>
          <p className="text-muted-fg text-xs">{t("dify.fix.terminal")}</p>
          <CopyLine text="docker compose ps" label={t("dify.fix.copyCommand")} hint={t("dify.fix.psHint")} />
          <CopyLine text="docker compose up -d" label={t("dify.fix.copyCommand")} hint={t("dify.fix.upHint")} />
          <p className="text-muted-fg text-xs">{t("dify.fix.cloud")}</p>
        </div>
      )}
      {report.reachable && appFailed && (
        <p className="bg-muted/40 text-muted-fg rounded-md p-2 text-xs">{t("dify.fix.appKey")}</p>
      )}
      {report.reachable && login && !login.ok && (
        <div aria-label={t("dify.fix.loginTitle")} role="group" className="bg-muted/40 flex flex-col gap-1.5 rounded-md p-2">
          <p className="text-xs font-medium">{t("dify.fix.loginTitle")}</p>
          <p className="text-muted-fg text-xs">{t("dify.fix.loginText")}</p>
          <CopyLine text="docker compose exec api flask reset-password" label={t("dify.fix.copyCommand")} hint={t("dify.fix.resetHint")} />
        </div>
      )}
    </section>
  );
}
