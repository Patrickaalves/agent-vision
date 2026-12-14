import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { api, type AiJailStatus, type Isolation } from "@/api";
import { PanelBlock } from "@/components/settings/PanelBlock";
import { cx } from "@/lib/cx";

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

/** O cartão «Isolamento» das Configurações: o estado do ai-jail, o motivo e o que fazer. */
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
