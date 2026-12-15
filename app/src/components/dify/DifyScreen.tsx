import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BlocksIcon, ChevronDownIcon, PlugZapIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import type { DifyAppSummary } from "@/api";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { DifyConnect } from "@/components/dify/DifyConnect";
import { DifyTriggers } from "@/components/dify/DifyTriggers";
import { cx } from "@/lib/cx";
import { useDifyApp, useDifyApps, useDifyStatus, useUseDifyApp } from "@/lib/daemon/dify";

/**
 * `#/dify`: a ligação com o Dify (só nomes do cofre), os apps que os agents podem rodar e os gatilhos que o Dify chama.
 * Nenhum valor de segredo passa por aqui, a não ser o token de um gatilho, mostrado uma vez ao ligar ou trocar.
 */
export function DifyScreen() {
  const { t } = useTranslation();
  return (
    <AreaPage title={t("dify.screen.title")} subtitle={t("dify.screen.subtitle")}>
      <DifyConnect />
      <DifyApps />
      <DifyTriggers />
    </AreaPage>
  );
}

function DifyApps() {
  const { t } = useTranslation();
  const ready = useDifyStatus().data?.ready ?? false;
  const apps = useDifyApps(ready);
  const use = useUseDifyApp();
  const [failure, setFailure] = useState<{ id: string; message: string }>();

  const adopt = (app: DifyAppSummary) => {
    setFailure(undefined);
    use.mutate(app.id, {
      onSuccess: (result) => void toast.success(t("dify.apps.used", { name: app.name, key: result.key })),
      onError: (error) => setFailure({ id: app.id, message: error.message }),
    });
  };

  return (
    <section aria-labelledby="dify-apps" className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h2 id="dify-apps" className="text-sm font-semibold">{t("dify.apps.title")}</h2>
        <p className="text-muted-fg text-sm">{t("dify.apps.description")}</p>
      </div>
      {!ready ? (
        <p className="text-muted-fg text-sm">{t("dify.apps.notReady")}</p>
      ) : apps.isError ? (
        <p role="alert" className="text-failed text-sm">{apps.error.message}</p>
      ) : apps.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("dify.apps.loading")}</p>
      ) : (
        <>
          <p className="text-muted-fg text-xs">{t(apps.data.from_console ? "dify.apps.fromConsole" : "dify.apps.fromKeys")}</p>
          {apps.data.apps.length === 0 ? (
            <p className="text-muted-fg text-sm">{t("dify.apps.empty")}</p>
          ) : (
            <ul aria-label={t("dify.apps.title")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
              {apps.data.apps.map((app) => (
                <AppRow key={app.id} app={app} busy={use.isPending}
                  failure={failure?.id === app.id ? failure.message : undefined} onUse={() => adopt(app)} />
              ))}
            </ul>
          )}
          <Notes notes={apps.data.notes} />
        </>
      )}
    </section>
  );
}

function AppRow({ app, busy, failure, onUse }: { app: DifyAppSummary; busy: boolean; failure?: string; onUse: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const details = t("dify.apps.detailsLabel", { name: app.name });
  return (
    <li aria-label={app.name} className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <BlocksIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
            <span className="truncate font-medium" title={app.name}>{app.name}</span>
            {app.mode && <span className="border-line text-muted-fg rounded-pill border px-2 text-xs leading-5">{app.mode}</span>}
            <span className={cx("rounded-pill px-2 py-0.5 text-xs", app.has_key ? "bg-completed/10 text-completed" : "bg-muted text-muted-fg")}>
              {t(app.has_key ? "dify.apps.hasKey" : "dify.apps.noKey")}
            </span>
          </span>
          {app.description && <span className="text-muted-fg text-xs">{app.description}</span>}
          <span className="text-muted-fg font-mono text-xs break-all">{app.id}</span>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button aria-label={details} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <ChevronDownIcon aria-hidden className={cx("size-4 transition-transform", open && "rotate-180")} /> <span>{t("dify.apps.details")}</span>
          </Button>
          {!app.has_key && (
            <Button aria-label={t("dify.apps.useLabel", { name: app.name })} className={PRIMARY} disabled={busy} onClick={onUse}>
              <PlugZapIcon aria-hidden className="size-4" /> <span>{t("dify.apps.use")}</span>
            </Button>
          )}
        </div>
      </div>
      {open && <AppDetail id={app.id} />}
      {failure && <p role="alert" className="text-failed text-sm break-words">{failure}</p>}
    </li>
  );
}

function AppDetail({ id }: { id: string }) {
  const { t } = useTranslation();
  const detail = useDifyApp(id);
  if (detail.isError) return <p role="alert" className="text-failed text-sm">{detail.error.message}</p>;
  if (detail.isPending) return <p role="status" className="av-shimmer text-muted-fg text-sm">{t("dify.app.loading")}</p>;
  const { info, inputs, outputs, version, notes } = detail.data;
  return (
    <div className="bg-muted/40 flex flex-col gap-2 rounded-md p-3 text-sm">
      <dl className="grid grid-cols-[fit-content(14rem)_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted-fg">{t("dify.app.version")}</dt>
        <dd className={cx("break-all", version ? "font-mono" : "text-muted-fg")}>{version ?? t("dify.app.noVersion")}</dd>
      </dl>
      {info && (info.author || info.tags.length > 0) && (
        <p className="text-muted-fg flex flex-wrap gap-x-3 text-xs">
          {info.author && <span>{t("dify.app.author", { author: info.author })}</span>}
          {info.tags.length > 0 && <span>{t("dify.app.tags", { tags: info.tags.join(", ") })}</span>}
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-semibold">{t("dify.app.inputs")}</h4>
          {inputs.length === 0 ? (
            <p className="text-muted-fg text-xs">{t("dify.app.noInputs")}</p>
          ) : (
            <ul aria-label={t("dify.app.inputs")} className="flex flex-col gap-0.5 text-xs">
              {inputs.map((input) => (
                <li key={input.variable} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono">{input.variable}</span>
                  {input.label && input.label !== input.variable && <span>{input.label}</span>}
                  <span className="text-muted-fg">{input.kind}</span>
                  {input.required && <span className="text-muted-fg">· {t("dify.app.required")}</span>}
                  {input.options && input.options.length > 0 && <span className="text-muted-fg break-all">· {input.options.join(" | ")}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-semibold">{t("dify.app.outputs")}</h4>
          {outputs.length === 0 ? (
            <p className="text-muted-fg text-xs">{t("dify.app.noOutputs")}</p>
          ) : (
            <ul aria-label={t("dify.app.outputs")} className="flex flex-col gap-0.5 text-xs">
              {outputs.map((output) => (
                <li key={output.variable} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono">{output.variable}</span>
                  {output.kind && <span className="text-muted-fg">{output.kind}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <Notes notes={notes} />
    </div>
  );
}

function Notes({ notes }: { notes: string[] }) {
  const { t } = useTranslation();
  if (notes.length === 0) return null;
  return (
    <ul aria-label={t("dify.apps.notes")} className="text-muted-fg flex flex-col gap-0.5 text-xs">
      {notes.map((note) => <li key={note} className="break-words">{note}</li>)}
    </ul>
  );
}
