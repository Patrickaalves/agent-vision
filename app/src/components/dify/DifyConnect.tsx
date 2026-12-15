import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2Icon, KeyRoundIcon, PlusIcon, Trash2Icon, XCircleIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { toast } from "@ui-sdk/react/toast";
import type { DifyConnection, DifyStatus, DifyTestReport } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { SecretDialog } from "@/components/settings/VaultPanel";
import { cx } from "@/lib/cx";
import { useDifyStatus, useSaveDifyConnection, useTestDifyConnection } from "@/lib/daemon/dify";
import { useVault } from "@/lib/daemon/vault";

const CONSOLE_EMAIL = "dify/console/email";
const CONSOLE_PASSWORD = "dify/console/password";
/** O nome que o daemon dá à chave de um app quando a tela não diz outro. */
const defaultKey = (app: string) => `dify/app-${app}/api-key`;

type AppRow = { uid: number; app: string; key: string };
type Draft = { enabled: boolean; base_url: string; apps: AppRow[]; console: boolean; email: string; password: string };

function draftOf(status: DifyStatus, nextUid: () => number): Draft {
  return {
    enabled: status.enabled,
    base_url: status.base_url,
    apps: status.apps.map((a) => ({ uid: nextUid(), app: a.app, key: a.key })),
    console: status.console !== null,
    email: status.console?.email ?? CONSOLE_EMAIL,
    password: status.console?.password ?? CONSOLE_PASSWORD,
  };
}

/** O corpo de salvar e de testar: linhas sem id saem, chave vazia vira o nome padrão. */
function connectionOf(draft: Draft): DifyConnection {
  return {
    enabled: draft.enabled,
    base_url: draft.base_url.trim(),
    apps: draft.apps
      .filter((row) => row.app.trim() !== "")
      .map((row) => ({ app: row.app.trim(), key: row.key.trim() || defaultKey(row.app.trim()) })),
    console: draft.console ? { email: draft.email.trim() || CONSOLE_EMAIL, password: draft.password.trim() || CONSOLE_PASSWORD } : null,
  };
}

/** O bloco Conectar: endereço, ligado, apps com chave e login do console, todos por nome do cofre. */
export function DifyConnect() {
  const { t } = useTranslation();
  const status = useDifyStatus();
  return (
    <section aria-labelledby="dify-connect" className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h2 id="dify-connect" className="text-sm font-semibold">{t("dify.connect.title")}</h2>
        <p className="text-muted-fg text-sm">{t("dify.connect.description")}</p>
      </div>
      {status.isError ? (
        <p role="alert" className="text-failed text-sm">{status.error.message}</p>
      ) : status.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("dify.loading")}</p>
      ) : (
        <ConnectForm status={status.data} />
      )}
    </section>
  );
}

function ConnectForm({ status }: { status: DifyStatus }) {
  const { t } = useTranslation();
  const uid = useRef(0);
  const nextUid = () => ++uid.current;
  const [draft, setDraft] = useState(() => draftOf(status, nextUid));
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DifyTestReport | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  // O nome do cofre cujo valor está sendo definido (o diálogo do cofre).
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const save = useSaveDifyConnection();
  const test = useTestDifyConnection();
  const vault = useVault();

  const patch = (next: Partial<Draft>) => setDraft((d) => ({ ...d, ...next }));
  const patchApp = (uidOf: number, next: Partial<AppRow>) =>
    setDraft((d) => ({ ...d, apps: d.apps.map((row) => (row.uid === uidOf ? { ...row, ...next } : row)) }));

  // O cofre é relido depois de definir um valor; a ligação gravada diz o que valia quando foi lida.
  const defined = (name: string) =>
    vault.data?.secrets.find((s) => s.name === name)?.defined ?? status.secrets.find((s) => s.name === name)?.defined ?? false;

  const submit = async () => {
    setError(null);
    try {
      const saved = await save.mutateAsync(connectionOf(draft));
      setDraft(draftOf(saved, nextUid));
      toast.success(t("dify.connect.saved"));
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : t("dify.connect.error"));
    }
  };
  const runTest = async () => {
    setTestError(null);
    setReport(null);
    try {
      setReport(await test.mutateAsync(connectionOf(draft)));
    } catch (e) {
      setTestError(e instanceof Error && e.message ? e.message : t("dify.test.error"));
    }
  };

  return (
    <>
    <form
      aria-label={t("dify.connect.title")}
      className="border-line flex flex-col gap-4 rounded-lg border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className={cx("flex items-center gap-2 text-sm", status.ready ? "text-completed" : "text-muted-fg")}>
        <span aria-hidden className={cx("size-2 shrink-0 rounded-pill", status.ready ? "bg-completed" : "bg-queued")} />
        {t(status.ready ? "dify.connect.ready" : "dify.connect.notReady")}
      </p>

      <Field>
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <FieldLabel>{t("dify.connect.enabled")}</FieldLabel>
            <FieldDescription>{t("dify.connect.enabledHint")}</FieldDescription>
          </div>
          <Switch checked={draft.enabled} onCheckedChange={(enabled) => patch({ enabled })}>
            <SwitchThumb />
          </Switch>
        </div>
      </Field>

      <Field>
        <FieldLabel>{t("dify.connect.url")}</FieldLabel>
        <Input value={draft.base_url} onChange={(e) => patch({ base_url: e.currentTarget.value })} placeholder="http://127.0.0.1"
          autoComplete="off" spellCheck={false} className="font-mono" />
        <FieldDescription>{t("dify.connect.urlHint")}</FieldDescription>
      </Field>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t("dify.connect.apps")}</legend>
        <p className="text-muted-fg text-xs">{t("dify.connect.appsHint")}</p>
        {draft.apps.length === 0 ? (
          <p className="text-muted-fg text-sm">{t("dify.connect.appsEmpty")}</p>
        ) : (
          <ul aria-label={t("dify.connect.apps")} className="flex flex-col gap-2">
            {draft.apps.map((row, index) => {
              const n = index + 1;
              const name = row.key.trim() || (row.app.trim() ? defaultKey(row.app.trim()) : "");
              return (
                <li key={row.uid} className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input aria-label={t("dify.connect.appIdLabel", { n })} value={row.app} placeholder="app-id"
                      onChange={(e) => patchApp(row.uid, { app: e.currentTarget.value })}
                      autoComplete="off" spellCheck={false} className="w-48 font-mono" />
                    <Input aria-label={t("dify.connect.appKeyLabel", { n })} value={row.key}
                      placeholder={row.app.trim() ? defaultKey(row.app.trim()) : "dify/app-<id>/api-key"}
                      onChange={(e) => patchApp(row.uid, { key: e.currentTarget.value })}
                      autoComplete="off" spellCheck={false} className="min-w-0 flex-1 font-mono" />
                    <Button type="button" aria-label={t("dify.connect.removeApp", { n })} title={t("dify.connect.removeApp", { n })}
                      onClick={() => setDraft((d) => ({ ...d, apps: d.apps.filter((r) => r.uid !== row.uid) }))} className="text-failed">
                      <Trash2Icon aria-hidden className="size-4" />
                    </Button>
                  </div>
                  {name && <SecretLine name={name} defined={defined(name)} onSet={() => setSecret(name)} />}
                </li>
              );
            })}
          </ul>
        )}
        <div>
          <Button type="button" onClick={() => setDraft((d) => ({ ...d, apps: [...d.apps, { uid: nextUid(), app: "", key: "" }] }))}>
            <PlusIcon aria-hidden className="size-4" /> {t("dify.connect.addApp")}
          </Button>
        </div>
      </fieldset>

      <Field>
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <FieldLabel>{t("dify.connect.console")}</FieldLabel>
            <FieldDescription>{t("dify.connect.consoleHint")}</FieldDescription>
          </div>
          <Switch checked={draft.console} onCheckedChange={(console) => patch({ console })}>
            <SwitchThumb />
          </Switch>
        </div>
      </Field>
      {draft.console && (
        <div className="grid gap-3 sm:grid-cols-2">
          {(["email", "password"] as const).map((part) => {
            const value = draft[part];
            const name = value.trim() || (part === "email" ? CONSOLE_EMAIL : CONSOLE_PASSWORD);
            return (
              <div key={part} className="flex flex-col gap-1.5">
                <Field>
                  <FieldLabel>{t(part === "email" ? "dify.connect.consoleEmail" : "dify.connect.consolePassword")}</FieldLabel>
                  <Input value={value} onChange={(e) => {
                      const next = e.currentTarget.value;
                      patch(part === "email" ? { email: next } : { password: next });
                    }}
                    autoComplete="off" spellCheck={false} className="font-mono" />
                </Field>
                <SecretLine name={name} defined={defined(name)} onSet={() => setSecret(name)} />
              </div>
            );
          })}
        </div>
      )}
      <p className="text-muted-fg text-xs">{t("dify.secret.hint")}</p>

      {error && <p role="alert" className="text-failed text-sm break-words">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" onClick={() => void runTest()} disabled={test.isPending || draft.base_url.trim() === ""}>
          {t("dify.connect.test")}
        </Button>
        <Button type="submit" disabled={save.isPending} className={PRIMARY}>{t("dify.connect.save")}</Button>
      </div>
      {testError && <p role="alert" className="text-failed text-sm break-words">{testError}</p>}
      {report && <TestReport report={report} />}
    </form>
    {/* Fora do formulário: o envio do diálogo do cofre subiria pela árvore do React e salvaria a ligação. */}
    <SecretDialog name={secret} onClose={() => setSecret(undefined)} />
    </>
  );
}

/** Se o nome do cofre tem valor e o atalho para definir pelo diálogo do cofre (o valor nunca passa por aqui). */
function SecretLine({ name, defined, onSet }: { name: string; defined: boolean; onSet: () => void }) {
  const { t } = useTranslation();
  const label = t(defined ? "dify.secret.changeLabel" : "dify.secret.setLabel", { name });
  return (
    <div aria-label={name} role="group" className="text-muted-fg flex flex-wrap items-center gap-2 text-xs">
      <KeyRoundIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="font-mono break-all">{name}</span>
      <span className={cx("rounded-pill px-2 py-0.5", defined ? "bg-muted" : "bg-failed/10 text-failed")}>
        {t(defined ? "dify.secret.defined" : "dify.secret.missing")}
      </span>
      <Button type="button" aria-label={label} title={label} onClick={onSet}
        className="h-auto border-transparent bg-transparent px-1 py-0.5 text-xs shadow-none">
        <span>{t(defined ? "dify.secret.change" : "dify.secret.set")}</span>
      </Button>
    </div>
  );
}

function TestReport({ report }: { report: DifyTestReport }) {
  const { t } = useTranslation();
  const line = (ok: boolean, text: string, key: string) => (
    <li key={key} className={cx("flex items-start gap-2", ok ? "text-completed" : "text-failed")}>
      {ok ? <CheckCircle2Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <XCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
      <span className="break-words">{text}</span>
    </li>
  );
  const login = report.console;
  return (
    <section aria-label={t("dify.test.title")} role="status" className="border-line flex flex-col gap-1 rounded-lg border p-3 text-sm">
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
        {login === null ? (
          <li className="text-muted-fg">{t("dify.test.noConsole")}</li>
        ) : (
          line(
            login.ok,
            login.ok
              ? login.apps != null ? t("dify.test.consoleOk", { count: login.apps }) : t("dify.test.consoleOkNoCount")
              : t("dify.test.consoleFailed", { error: login.error ?? "" }),
            "console",
          )
        )}
      </ul>
    </section>
  );
}
