// Os pedidos de workflow de uma conversa (ADR 0066): quando o agent pede um workflow acima da autonomia da conversa, o
// daemon guarda o pedido como pendência e nada roda até a pessoa escolher aqui (ou em Decisões). «Rodar» usa as entradas
// do pedido; «Ajustar entradas» abre o formulário com elas, com anexos (colar, arrastar ou o clipe); «Não rodar» avisa o
// agent. A regra (teto, conteúdo que mudou, anexos) é do daemon: a tela só mostra e pede.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PlayIcon, SlidersHorizontalIcon, TriangleAlertIcon, WorkflowIcon, XIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import type { Pending, WorkflowRequestRef } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { useAnswerPending, usePendingList, useRunWorkflowRequest } from "@/lib/daemon/pending";
import { invalidateWorkflows, useWorkflowLibrary } from "@/lib/daemon/workflows";
import { openRequestsOf, RUN_OPTION, SKIP_OPTION } from "@/lib/workflow-requests";
import { WorkflowRunForm } from "./WorkflowRunForm";
import { WorkflowSteps } from "./WorkflowSteps";

const SMALL = "h-auto px-2 py-1 text-xs";

/** Os pedidos abertos da tarefa `task`; nada quando não há nenhum. */
export function WorkflowRequests({ task }: { task: string }) {
  const { t } = useTranslation();
  const list = usePendingList();
  const open = openRequestsOf(list.data ?? [], task);
  if (open.length === 0) return null;
  return (
    <section aria-label={t("workflows.request.list")} className="flex flex-col gap-2">
      {open.map(({ pending, request }) => <RequestCard key={pending.id} pending={pending} request={request} />)}
    </section>
  );
}

function RequestCard({ pending, request }: { pending: Pending; request: WorkflowRequestRef }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const answer = useAnswerPending();
  const adjust = useRunWorkflowRequest();
  const library = useWorkflowLibrary(request.project);
  const [adjusting, setAdjusting] = useState(false);
  const workflow = library.data?.find((entry) => entry.name === request.name);
  const name = workflow?.title || request.name;
  const busy = answer.isPending || adjust.isPending;
  const inputs = Object.entries(request.inputs).filter(([, value]) => value.trim() !== "");

  /** O resultado da ação vem na pendência respondida: começou, ou o motivo de não ter começado. */
  const report = (answered: Pending) => {
    void invalidateWorkflows(qc);
    const result = answered.action?.result;
    if (!result) return;
    if (result.done) toast.success(t("workflows.request.started", { name }));
    else toast.error(t("workflows.request.notStarted"), { description: result.text });
  };
  const choose = (option: string) => answer.mutate(
    { id: pending.id, input: { form: "option", option, text: null } },
    { onSuccess: report, onError: (e) => toast.error(t("workflows.request.error"), { description: e.message }) },
  );

  return (
    <article aria-label={t("workflows.request.label", { name })} className="border-waiting bg-waiting/5 flex flex-col gap-2 rounded-lg border p-3">
      <header className="flex flex-wrap items-center gap-2">
        <WorkflowIcon aria-hidden className="text-waiting size-4" />
        <h4 className="min-w-0 flex-1 truncate text-sm font-semibold">{t("workflows.request.title", { name })}</h4>
        <span className="text-muted-fg text-xs">#{pending.seq}</span>
      </header>
      <p className="flex flex-wrap items-center gap-1 text-xs">
        <TriangleAlertIcon aria-hidden className="text-cancelled size-3.5" />
        {t("workflows.request.above", {
          ceiling: t(`task.autonomy.${request.ceiling}`),
          wanted: t(`task.autonomy.${request.wanted}`),
        })}
      </p>
      <WorkflowSteps summary={request.summary} label={t("workflows.request.steps", { name })} />
      {inputs.length > 0 && (
        <dl aria-label={t("workflows.request.inputs")} className="grid gap-x-3 gap-y-0.5 text-xs sm:grid-cols-[max-content_1fr]">
          {inputs.map(([id, value]) => (
            <div key={id} className="contents">
              <dt className="text-muted-fg">{id}</dt>
              <dd className="line-clamp-2 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {request.attachments.length > 0 && (
        <p className="text-muted-fg text-xs">{t("workflows.request.attachments", { count: request.attachments.length })}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button className={`${PRIMARY} ${SMALL}`} disabled={busy} onClick={() => choose(RUN_OPTION)}>
          <PlayIcon aria-hidden className="size-3.5" /> <span>{t("workflows.request.run")}</span>
        </Button>
        {workflow && (
          <Button className={SMALL} disabled={busy} aria-expanded={adjusting} onClick={() => setAdjusting(!adjusting)}>
            <SlidersHorizontalIcon aria-hidden className="size-3.5" /> <span>{t("workflows.request.adjust")}</span>
          </Button>
        )}
        <Button className={SMALL} disabled={busy} onClick={() => choose(SKIP_OPTION)}>
          <XIcon aria-hidden className="size-3.5" /> <span>{t("workflows.request.skip")}</span>
        </Button>
      </div>
      {adjusting && workflow && (
        <WorkflowRunForm workflow={workflow} project={request.project} initial={request.inputs} submitLabel={t("workflows.request.run")}
          start={async (inputs, attachments) => {
            const answered = await adjust.mutateAsync({ id: pending.id, inputs, attachments });
            const result = answered.action?.result;
            if (result && !result.done) throw new Error(result.text);
            void invalidateWorkflows(qc);
            return answered.id;
          }}
          onStarted={() => setAdjusting(false)} />
      )}
    </article>
  );
}
