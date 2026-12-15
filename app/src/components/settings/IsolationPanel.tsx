import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { AGENT_LABEL, api, type AiJailProfile, type AiJailStatus, type Isolation, type Preset } from "@/api";
import { PanelBlock } from "@/components/settings/PanelBlock";
import { runAction } from "@/lib/actions";
import { cx } from "@/lib/cx";
import { usePresets } from "@/lib/daemon/presets";

/** O estado do ai-jail no cache do Query: o cartão e o campo do preset leem a mesma resposta. */
const STATUS_KEY = ["ai-jail", "status"] as const;

/** A sonda do daemon (`GET /api/ai-jail/status`), sem o teste real. Só abre processos no daemon, sem custo. */
export function useAiJailStatus(enabled = true) {
  return useQuery({ queryKey: STATUS_KEY, queryFn: () => api.aiJailStatus(), enabled, staleTime: 30_000, retry: false });
}

/** O motivo de não dar para isolar, ou `null` quando está pronto (ou ainda não se sabe). */
function unavailableReason(status: AiJailStatus | undefined, t: TFunction): string | null {
  if (!status || status.state === "ready") return null;
  return status.problem ?? t(`isolation.state.${status.state}`);
}

/**
 * O cartão «Isolamento» das Configurações: o estado do ai-jail, o motivo e o que fazer, o que o perfil único do
 * isolamento garante (do daemon, com as mesmas listas do embrulho) e os presets que pedem isolamento, com o aviso de
 * que as tarefas deles não começam enquanto o ai-jail não estiver pronto.
 */
export function IsolationPanel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const status = useAiJailStatus();
  const smoke = useMutation({
    mutationFn: () => api.aiJailStatus(true),
    onSuccess: (next) => qc.setQueryData(STATUS_KEY, next),
  });
  const data = status.data;
  const ready = data?.state === "ready";
  return (
    <PanelBlock id="settings-isolation" title={t("isolation.title")} description={t("isolation.description")}>
      {status.isPending && <p className="text-muted-fg text-sm">{t("isolation.loading")}</p>}
      {status.error && (
        <p role="alert" className="text-failed text-sm">{t("isolation.loadError", { error: String(status.error) })}</p>
      )}
      {data && (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-fg">{t("isolation.stateLabel")}</dt>
            <dd data-testid="isolation-state" className={cx("font-medium", !ready && "text-failed")}>
              {t(`isolation.state.${data.state}`)}
            </dd>
            {data.version && (
              <>
                <dt className="text-muted-fg">{t("isolation.version")}</dt>
                <dd className="font-mono">{data.version}</dd>
              </>
            )}
            {data.path && (
              <>
                <dt className="text-muted-fg">{t("isolation.path")}</dt>
                <dd className="font-mono break-all">{data.path}</dd>
              </>
            )}
          </dl>
          {data.problem && <p className="text-sm">{data.problem}</p>}
          <p className="text-muted-fg text-sm">{t(`isolation.next.${data.state}`)}</p>
        </>
      )}
      {data?.profile && <ProfileDetails profile={data.profile} />}
      <IsolatedPresets ready={ready} known={!!data} />
      {smoke.error && <p role="alert" className="text-failed text-sm">{String(smoke.error)}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void status.refetch()} disabled={status.isFetching}>
          {t("isolation.check")}
        </Button>
        {ready && (
          <Button onClick={() => smoke.mutate()} disabled={smoke.isPending} title={t("isolation.smokeHint")}>
            {t("isolation.smoke")}
          </Button>
        )}
      </div>
    </PanelBlock>
  );
}

/**
 * O campo «Isolar com ai-jail» do formulário do preset. Indisponível, fica desabilitado com o motivo; um preset que já
 * isolava continua podendo desligar, e avisa que as tarefas dele não vão começar.
 */
export function IsolationField({ value, onChange, enabled }: {
  value: Isolation | undefined;
  onChange: (value: Isolation) => void;
  /** Liga a consulta (o editor está à vista). */
  enabled: boolean;
}) {
  const { t } = useTranslation();
  const status = useAiJailStatus(enabled);
  const on = value === "ai-jail";
  const reason = unavailableReason(status.data, t);
  return (
    <Field>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <FieldLabel>{t("isolation.field")}</FieldLabel>
          <FieldDescription>{t("isolation.fieldHint")}</FieldDescription>
          {reason && (
            <FieldDescription className={cx(on && "text-failed")}>
              {on ? t("isolation.fieldOnButUnavailable", { reason }) : t("isolation.fieldUnavailable", { reason })}
            </FieldDescription>
          )}
        </div>
        <Switch
          checked={on}
          onCheckedChange={(next) => onChange(next ? "ai-jail" : "none")}
          disabled={!on && (reason !== null || !status.data)}
          aria-label={t("isolation.field")}
        >
          <SwitchThumb />
        </Switch>
      </div>
    </Field>
  );
}

/** O que o isolamento garante: as proteções exigidas (com as que faltam), o que é desligado e o comando de exemplo. */
function ProfileDetails({ profile }: { profile: AiJailProfile }) {
  const { t } = useTranslation();
  const missing = profile.required.filter((p) => p.present === false);
  return (
    <section aria-labelledby="isolation-profile-title" className="border-line flex flex-col gap-2 rounded-lg border p-3">
      <h4 id="isolation-profile-title" className="text-sm font-medium">{t("isolation.profile.title")}</h4>
      <ul aria-label={t("isolation.profile.can")} className="flex list-disc flex-col gap-0.5 pl-5 text-sm">
        <li>{t("isolation.profile.canProject")}</li>
        <li>{t("isolation.profile.canNetwork")}</li>
      </ul>
      <ul aria-label={t("isolation.profile.cannot")} className="flex list-disc flex-col gap-0.5 pl-5 text-sm">
        <li>{t("isolation.profile.home")}</li>
        <li>{t("isolation.profile.masks", { list: profile.masks.join(", ") })}</li>
        <li>{t("isolation.profile.env")}</li>
        {profile.off.length > 0 && <li>{t("isolation.profile.off", { list: profile.off.join(" ") })}</li>}
      </ul>
      {missing.length > 0 && (
        <div role="alert" className="text-failed flex flex-col gap-0.5 text-sm">
          <p className="font-medium">{t("isolation.profile.missing")}</p>
          <ul className="list-disc pl-5">
            {missing.map((p) => <li key={p.flag}><code className="font-mono">{p.flag}</code>: {t("isolation.profile.without", { why: p.without })}</li>)}
          </ul>
        </div>
      )}
      {profile.example && (
        <div className="flex flex-col gap-1">
          <span className="text-muted-fg text-xs font-medium">{t("isolation.profile.example")}</span>
          <pre data-testid="isolation-example" className="bg-muted rounded-md p-2 font-mono text-xs break-words whitespace-pre-wrap">
            {profile.example.join(" ")}
          </pre>
        </div>
      )}
    </section>
  );
}

/** Os presets que pedem isolamento: sem o ai-jail pronto, as tarefas deles não começam. */
function IsolatedPresets({ ready, known }: { ready: boolean; known: boolean }) {
  const { t } = useTranslation();
  const presets = usePresets();
  const isolated: Preset[] = (presets.data ?? []).filter((p) => p.isolation === "ai-jail");
  if (!presets.data) return null;
  return (
    <section aria-labelledby="isolation-presets-title" className="flex flex-col gap-1.5">
      <h4 id="isolation-presets-title" className="text-sm font-medium">{t("isolation.presets.title")}</h4>
      {isolated.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("isolation.presets.none")}</p>
      ) : (
        <>
          {known && !ready && (
            <p role="alert" className="text-failed text-sm">{t("isolation.presets.blocked", { count: isolated.length })}</p>
          )}
          <ul aria-label={t("isolation.presets.title")} className="flex flex-wrap gap-1.5">
            {isolated.map((p) => (
              <li key={p.id} className="border-line rounded-pill border px-2 py-0.5 text-xs">
                {p.name} <span className="text-muted-fg">· {AGENT_LABEL[p.agent]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div>
        <Button onClick={() => runAction("tasks.presets")}>{t("isolation.presets.open")}</Button>
      </div>
    </section>
  );
}
