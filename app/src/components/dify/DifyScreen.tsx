import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BlocksIcon, ChevronDownIcon, PlugZapIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import type { TFunction } from "i18next";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import type { DifyAppSummary, DifyStatus } from "@/api";
import { AutomationNav } from "@/components/automations/AutomationNav";
import { DifyAppDetail } from "@/components/dify/DifyAppDetail";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { DifyConnect } from "@/components/dify/DifyConnect";
import { DifyTriggers } from "@/components/dify/DifyTriggers";
import { cx } from "@/lib/cx";
import { useDifyApps, useDifyStatus, useUseDifyApp } from "@/lib/daemon/dify";
import { BridgeNotice } from "@/components/BridgeNotice";

/**
 * `#/dify`: a ligação com o Dify (só nomes do cofre), os apps que os agents podem rodar e os gatilhos que o Dify chama.
 * Nenhum valor de segredo passa por aqui, a não ser o token de um gatilho, mostrado uma vez ao ligar ou trocar.
 */
/** `app`: o app que já abre com os detalhes (vindo da lista das Automações). */
export function DifyScreen({ app }: { app?: string }) {
  const { t } = useTranslation();
  return (
    <AreaPage nav={<AutomationNav />} title={t("dify.screen.title")} subtitle={t("dify.screen.subtitle")}>
      <BridgeNotice ids={["dify"]} />
      <DifyConnect />
      <DifyApps opened={app} />
      <DifyTriggers />
    </AreaPage>
  );
}

function DifyApps({ opened }: { opened?: string }) {
  const { t } = useTranslation();
  const status = useDifyStatus().data;
  const ready = status?.ready ?? false;
  const apps = useDifyApps(ready);
  const use = useUseDifyApp();
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const [confirming, setConfirming] = useState<DifyAppSummary | null>(null);

  const adopt = (app: DifyAppSummary) => {
    setConfirming(null);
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
          <p className="text-sm">{appsSummary(apps.data.apps, t)}</p>
          <p className="text-muted-fg text-xs">{t(apps.data.from_console ? "dify.apps.fromConsole" : "dify.apps.fromKeys")}</p>
          {apps.data.apps.length === 0 ? (
            <p className="text-muted-fg text-sm">{t("dify.apps.empty")}</p>
          ) : (
            <ul aria-label={t("dify.apps.title")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
              {apps.data.apps.map((app) => (
                <AppRow key={app.id} app={app} initialOpen={app.id === opened} busy={use.isPending} status={status}
                  failure={failure?.id === app.id ? failure.message : undefined} onUse={() => setConfirming(app)} />
              ))}
            </ul>
          )}
          <Notes notes={apps.data.notes} />
        </>
      )}
      {confirming && <UseConfirm app={confirming} onConfirm={() => adopt(confirming)} onClose={() => setConfirming(null)} />}
    </section>
  );
}

/** «N apps · N prontos para rodar · usados em N passos de workflow». */
function appsSummary(apps: readonly DifyAppSummary[], t: TFunction) {
  const ready = apps.filter((a) => a.has_key).length;
  const steps = apps.reduce((n, a) => n + (a.used_by?.length ?? 0), 0);
  return [t("dify.apps.summary.apps", { count: apps.length }), t("dify.apps.summary.ready", { count: ready }), t("dify.apps.summary.steps", { count: steps })].join(" · ");
}

/** A confirmação de «Usar no agent-vision», com o que muda. */
function UseConfirm({ app, onConfirm, onClose }: { app: DifyAppSummary; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const title = t("dify.use.title", { name: app.name });
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
        <AlertDialogDescription className="text-muted-fg text-sm">{t("dify.use.intro")}</AlertDialogDescription>
        <h4 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("dify.summary.changes")}</h4>
        <ul className="flex list-disc flex-col gap-1 ps-4 text-sm">
          <li>{t("dify.use.create")}</li>
          <li>{t("dify.use.vault", { key: `dify/app-${app.id}/api-key` })}</li>
          <li>{t("dify.use.after")}</li>
        </ul>
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("dify.trigger.cancel")}</AlertDialogClose>
          <AlertDialogClose value="confirm" className={PRIMARY} data-agent-confirm={title} onClick={onConfirm}>{t("dify.apps.use")}</AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AppRow({ app, initialOpen, busy, status, failure, onUse }: {
  app: DifyAppSummary;
  initialOpen: boolean;
  busy: boolean;
  status: DifyStatus | undefined;
  failure?: string;
  onUse: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(initialOpen);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (initialOpen) row.current?.scrollIntoView?.({ block: "center" }); }, [initialOpen]);
  const details = t("dify.apps.detailsLabel", { name: app.name });
  return (
    <li ref={row} aria-label={app.name} className="flex flex-col gap-2 p-3">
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
          <span className="text-muted-fg text-xs">
            {app.used_by && app.used_by.length > 0 ? t("dify.apps.usedIn", { count: app.used_by.length }) : t("dify.apps.notUsed")}
          </span>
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
      {open && <DifyAppDetail id={app.id} status={status} />}
      {failure && <p role="alert" className="text-failed text-sm break-words">{failure}</p>}
    </li>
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
