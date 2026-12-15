import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangleIcon, KeyRoundIcon, PowerIcon, RefreshCwIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { toast } from "@ui-sdk/react/toast";
import type { DifyTrigger, DifyTriggerFire, DifyTriggerToken, DifyTriggers as TriggersData } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { CopyButton } from "@/components/CopyButton";
import { cx } from "@/lib/cx";
import { useDifyTriggers, useDisableDifyTrigger, useEnableDifyTrigger, useRotateDifyTrigger } from "@/lib/daemon/dify";
import { dateTime } from "@/lib/format";

/** O exemplo de chamada que o Dify faz; fora do diálogo do token, `token` é só o marcador `<token>`. */
function curlExample(url: string, token: string, body: string) {
  return `curl -X POST ${url} -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '${body}'`;
}

type Confirming = { trigger: DifyTrigger; action: "rotate" | "disable" };

/**
 * O bloco Gatilhos: o listener do daemon, os gatilhos declarados nos workflows (ligar, trocar o token, desligar) e os
 * disparos recentes. O token vem só na resposta de ligar e de trocar, vive no estado deste bloco enquanto o diálogo
 * está aberto e some ao fechar.
 */
export function DifyTriggers() {
  const { t } = useTranslation();
  const triggers = useDifyTriggers();
  const enable = useEnableDifyTrigger();
  const rotate = useRotateDifyTrigger();
  const disable = useDisableDifyTrigger();
  const [revealed, setRevealed] = useState<DifyTriggerToken | null>(null);
  const [confirming, setConfirming] = useState<Confirming>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const busy = enable.isPending || rotate.isPending || disable.isPending;

  const fail = (id: string, e: unknown) => setFailure({ id, message: e instanceof Error ? e.message : String(e) });
  const turnOn = async (trigger: DifyTrigger) => {
    setFailure(undefined);
    try {
      const token = await enable.mutateAsync({ id: trigger.id, project: trigger.project });
      setRevealed(token);
    } catch (e) {
      fail(trigger.id, e);
    } finally {
      enable.reset();
    }
  };
  const decide = async ({ trigger, action }: Confirming) => {
    setFailure(undefined);
    try {
      if (action === "rotate") {
        setRevealed(await rotate.mutateAsync(trigger.id));
      } else {
        await disable.mutateAsync(trigger.id);
        toast.success(t("dify.trigger.disabledToast", { id: trigger.id }));
      }
    } catch (e) {
      fail(trigger.id, e);
    } finally {
      rotate.reset();
      disable.reset();
    }
  };

  return (
    <section aria-labelledby="dify-triggers" className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h2 id="dify-triggers" className="text-sm font-semibold">{t("dify.triggers.title")}</h2>
        <p className="text-muted-fg text-sm">{t("dify.triggers.description")}</p>
      </div>
      {triggers.isError ? (
        <p role="alert" className="text-failed text-sm">{triggers.error.message}</p>
      ) : triggers.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("dify.triggers.loading")}</p>
      ) : (
        <>
          <Listener listener={triggers.data.listener} />
          {triggers.data.triggers.length === 0 ? (
            <p className="text-muted-fg text-sm">{t("dify.triggers.empty")}</p>
          ) : (
            <ul aria-label={t("dify.triggers.list")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
              {triggers.data.triggers.map((trigger) => (
                <TriggerRow key={`${trigger.project}:${trigger.id}`} trigger={trigger} busy={busy}
                  last={lastFire(triggers.data.fires, trigger.id)}
                  failure={failure?.id === trigger.id ? failure.message : undefined}
                  onEnable={() => void turnOn(trigger)}
                  onConfirm={(action) => setConfirming({ trigger, action })} />
              ))}
            </ul>
          )}
          <Fires fires={triggers.data.fires} refused={triggers.data.refused} />
        </>
      )}
      {confirming && (
        <ConfirmDialog confirming={confirming} onConfirm={() => void decide(confirming)} onClose={() => setConfirming(undefined)} />
      )}
      <TokenDialog revealed={revealed} onClose={() => setRevealed(null)} />
    </section>
  );
}

function Listener({ listener }: { listener: TriggersData["listener"] }) {
  const { t } = useTranslation();
  return (
    <dl aria-label={t("dify.listener.title")}
      className="border-line grid grid-cols-[fit-content(14rem)_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg border p-3 text-sm">
      <dt className="text-muted-fg">{t("dify.listener.state")}</dt>
      <dd className={cx("flex items-center gap-1.5", listener.running ? "text-completed" : "text-failed")}>
        <span aria-hidden className={cx("size-2 rounded-pill", listener.running ? "bg-completed" : "bg-failed")} />
        {t(listener.running ? "dify.listener.running" : "dify.listener.stopped")}
      </dd>
      <dt className="text-muted-fg">{t("dify.listener.addr")}</dt>
      <dd className="font-mono break-all">{listener.addr}</dd>
      <dt className="text-muted-fg">{t("dify.listener.bound")}</dt>
      <dd className={cx("break-all", listener.bound ? "font-mono" : "text-muted-fg")}>{listener.bound ?? t("dify.listener.notBound")}</dd>
      {listener.error && (
        <>
          <dt className="text-muted-fg">{t("dify.listener.error")}</dt>
          <dd role="alert" className="text-failed break-words">{listener.error}</dd>
        </>
      )}
      {(listener.docker_host || listener.docker_hint) && (
        <>
          <dt className="text-muted-fg">{t("dify.listener.docker")}</dt>
          <dd className="flex flex-col gap-0.5">
            {listener.docker_host && <span className="font-mono break-all">{listener.docker_host}</span>}
            {listener.docker_hint && <span className="text-muted-fg text-xs">{listener.docker_hint}</span>}
          </dd>
        </>
      )}
    </dl>
  );
}

/** O disparo mais recente de um gatilho, ou `undefined`. */
export function lastFire(fires: readonly DifyTriggerFire[], id: string): DifyTriggerFire | undefined {
  return fires.filter((f) => f.trigger === id).reduce<DifyTriggerFire | undefined>((a, b) => (!a || Date.parse(b.at) > Date.parse(a.at) ? b : a), undefined);
}

function TriggerRow({ trigger, busy, last, failure, onEnable, onConfirm }: {
  trigger: DifyTrigger;
  last: DifyTriggerFire | undefined;
  busy: boolean;
  failure?: string;
  onEnable: () => void;
  onConfirm: (action: Confirming["action"]) => void;
}) {
  const { t } = useTranslation();
  const { id } = trigger;
  const state = trigger.orphan ? "orphan" : trigger.enabled ? "enabled" : "disabled";
  const example = trigger.enabled && trigger.url ? curlExample(trigger.url, "<token>", t("dify.trigger.exampleBody")) : null;
  return (
    <li aria-label={id} className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-medium break-all">{id}</span>
            <span className={cx(
              "rounded-pill px-2 py-0.5 text-xs",
              state === "enabled" ? "bg-completed/10 text-completed" : state === "orphan" ? "bg-failed/10 text-failed" : "bg-muted text-muted-fg",
            )}>
              {t(`dify.trigger.${state}`)}
            </span>
          </span>
          <span className="text-muted-fg text-xs break-all">
            {t("dify.trigger.where", { project: trigger.project_name, workflow: trigger.workflow })}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {trigger.enabled ? (
            <>
              {!trigger.orphan && (
                <Button aria-label={t("dify.trigger.rotateLabel", { id })} disabled={busy} onClick={() => onConfirm("rotate")}>
                  <RefreshCwIcon aria-hidden className="size-4" /> <span>{t("dify.trigger.rotate")}</span>
                </Button>
              )}
              <Button aria-label={t("dify.trigger.disableLabel", { id })} disabled={busy} className="text-failed" onClick={() => onConfirm("disable")}>
                <PowerIcon aria-hidden className="size-4" /> <span>{t("dify.trigger.disable")}</span>
              </Button>
            </>
          ) : (
            <Button aria-label={t("dify.trigger.enableLabel", { id })} disabled={busy || trigger.problem !== null} className={PRIMARY} onClick={onEnable}>
              <KeyRoundIcon aria-hidden className="size-4" /> <span>{t("dify.trigger.enable")}</span>
            </Button>
          )}
        </div>
      </div>

      <div className="text-muted-fg flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
        {trigger.inputs.length > 0 && (
          <span>{t("dify.trigger.inputs", { list: trigger.inputs.map((i) => t("dify.trigger.input", { input: i.input, event: i.event })).join(", ") })}</span>
        )}
        <span>{t("dify.trigger.permission", { permission: t(`dify.permission.${trigger.max_permission}`) })}</span>
        {trigger.wait_secs != null && <span>{t("dify.trigger.wait", { time: t("timeout.seconds", { count: trigger.wait_secs }) })}</span>}
        {trigger.enabled_at && <span className="tabular-nums">{t("dify.trigger.enabledAt", { date: dateTime(trigger.enabled_at) })}</span>}
      </div>
      <p className="text-xs">
        {last ? (
          <span className={cx(last.status >= 200 && last.status < 300 ? "text-completed" : "text-failed")}>
            {t("dify.trigger.lastFire", { date: dateTime(last.at), status: last.status })}
            {last.run && ` · ${t("dify.fires.run", { run: last.run })}`}
            {last.reason && ` · ${last.reason}`}
          </span>
        ) : (
          <span className="text-muted-fg">{t("dify.trigger.neverFired")}</span>
        )}
      </p>

      {trigger.orphan && (
        <p role="note" className="text-failed flex items-start gap-2 text-xs">
          <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> <span>{t("dify.trigger.orphanHint")}</span>
        </p>
      )}
      {trigger.problem && (
        <p role="note" className="text-failed flex items-start gap-2 text-xs">
          <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> <span className="break-words">{trigger.problem}</span>
        </p>
      )}

      {trigger.enabled && (trigger.url || trigger.docker_url) && (
        <dl className="grid grid-cols-[fit-content(14rem)_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
          {trigger.url && (
            <>
              <dt className="text-muted-fg">{t("dify.trigger.url")}</dt>
              <dd className="flex min-w-0 items-center gap-1">
                <code className="font-mono break-all">{trigger.url}</code>
                <CopyButton text={trigger.url} label={t("dify.trigger.copyUrl", { id })} />
              </dd>
            </>
          )}
          {trigger.docker_url && (
            <>
              <dt className="text-muted-fg">{t("dify.trigger.dockerUrl")}</dt>
              <dd className="flex min-w-0 items-center gap-1">
                <code className="font-mono break-all">{trigger.docker_url}</code>
                <CopyButton text={trigger.docker_url} label={t("dify.trigger.copyDockerUrl", { id })} />
              </dd>
            </>
          )}
        </dl>
      )}
      {example && (
        <div className="flex flex-col gap-1">
          <span className="text-muted-fg flex items-center gap-1 text-xs">
            {t("dify.trigger.example")}
            <CopyButton text={example} label={t("dify.trigger.copyExample", { id })} />
          </span>
          <pre className="bg-muted overflow-x-auto rounded-md p-2 text-xs"><code>{example}</code></pre>
          <span className="text-muted-fg text-xs">{t("dify.trigger.exampleHint")}</span>
        </div>
      )}
      {failure && <p role="alert" className="text-failed text-sm break-words">{failure}</p>}
    </li>
  );
}

function Fires({ fires, refused }: { fires: DifyTriggerFire[]; refused: number }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="dify-fires" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="dify-fires" className="text-sm font-medium">{t("dify.fires.title")}</h3>
        {refused > 0 && <span className="text-failed text-xs tabular-nums">{t("dify.fires.refused", { count: refused })}</span>}
      </div>
      {fires.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("dify.fires.empty")}</p>
      ) : (
        <ul aria-label={t("dify.fires.list")} className="border-line divide-line flex flex-col divide-y rounded-lg border text-xs">
          {fires.map((fire) => {
            const ok = fire.status >= 200 && fire.status < 300;
            return (
              <li key={`${fire.at}:${fire.trigger}:${fire.ip}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
                <span className="text-muted-fg tabular-nums">{dateTime(fire.at)}</span>
                <span className="font-mono">{fire.trigger}</span>
                <span className="text-muted-fg font-mono">{fire.ip}</span>
                <span className={cx("tabular-nums", ok ? "text-completed" : "text-failed")}>{t("dify.fires.status", { status: fire.status })}</span>
                {fire.run && <span className="text-muted-fg font-mono">{t("dify.fires.run", { run: fire.run })}</span>}
                {fire.reason && <span className="text-muted-fg break-words">{fire.reason}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ConfirmDialog({ confirming, onConfirm, onClose }: { confirming: Confirming; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const { trigger, action } = confirming;
  const title = t(action === "rotate" ? "dify.trigger.rotateTitle" : "dify.trigger.disableTitle", { id: trigger.id });
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">
            {t(action === "rotate" ? "dify.trigger.rotateDescription" : "dify.trigger.disableDescription")}
          </AlertDialogDescription>
        </div>
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("dify.trigger.cancel")}</AlertDialogClose>
          <AlertDialogClose value="confirm" className={action === "rotate" ? PRIMARY : "text-failed"} data-agent-confirm={title} onClick={onConfirm}>
            {t(action === "rotate" ? "dify.trigger.rotate" : "dify.trigger.disable")}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** O token que acabou de nascer, uma vez só: ao fechar, quem chama o tira do estado e ele não volta. */
function TokenDialog({ revealed, onClose }: { revealed: DifyTriggerToken | null; onClose: () => void }) {
  const { t } = useTranslation();
  const example = revealed?.url ? curlExample(revealed.url, revealed.token, t("dify.trigger.exampleBody")) : null;
  return (
    <Dialog open={revealed !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-sm">
        {revealed && (
          <div className="flex flex-col gap-4">
            <div className="space-y-1">
              <DialogTitle className="text-lg font-semibold">{t("dify.token.title", { id: revealed.id })}</DialogTitle>
              <DialogDescription className="text-muted-fg text-sm">{t("dify.token.description")}</DialogDescription>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-muted-fg text-xs">{t("dify.token.label")}</span>
              <div className="bg-muted flex items-center gap-2 rounded-md p-2">
                <code aria-label={t("dify.token.label")} className="min-w-0 flex-1 font-mono text-sm break-all">{revealed.token}</code>
                <CopyButton text={revealed.token} label={t("dify.token.copy")} />
              </div>
            </div>
            {(revealed.url || revealed.docker_url) && (
              <dl className="grid grid-cols-[fit-content(14rem)_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
                {revealed.url && (
                  <>
                    <dt className="text-muted-fg">{t("dify.trigger.url")}</dt>
                    <dd className="font-mono break-all">{revealed.url}</dd>
                  </>
                )}
                {revealed.docker_url && (
                  <>
                    <dt className="text-muted-fg">{t("dify.trigger.dockerUrl")}</dt>
                    <dd className="font-mono break-all">{revealed.docker_url}</dd>
                  </>
                )}
              </dl>
            )}
            {example && (
              <div className="flex flex-col gap-1">
                <span className="text-muted-fg flex items-center gap-1 text-xs">
                  {t("dify.trigger.example")}
                  <CopyButton text={example} label={t("dify.token.copyExample")} />
                </span>
                <pre className="bg-muted overflow-x-auto rounded-md p-2 text-xs"><code>{example}</code></pre>
              </div>
            )}
            <div className="flex justify-end">
              <DialogClose className={PRIMARY}>{t("dify.token.close")}</DialogClose>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
