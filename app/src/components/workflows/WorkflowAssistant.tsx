import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LoaderIcon, SparklesIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Textarea } from "@ui-sdk/react/textarea";
import { AGENT_LABEL, api, type Job, type ModelLevel, type WorkflowProposal } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { MODEL_LEVELS, useModelLevels } from "@/lib/daemon/model-levels";
import { cost } from "@/lib/format";
import { isRunning, useCancelJob, useJobs, useStartJob } from "@/lib/jobs";
import { readWorkflowDoc } from "@/lib/workflow-yaml";

const proposalOf = (result: unknown): WorkflowProposal | null => {
  const found = result as Partial<WorkflowProposal> | null | undefined;
  return found && typeof found.source === "string" && Array.isArray(found.notes) ? found as WorkflowProposal : null;
};

/** O texto com os trechos entre crases como código; o resto sai como veio, porque é de um modelo. */
const inlineCode = (text: string) => text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

/**
 * "Pedir para a IA" (ADR 0061): um job do daemon entrega ao modelo o que existe nesta máquina e devolve o YAML já
 * conferido (`crates/daemon/src/workflow_assist.rs`). Nada é gravado aqui: quem usa o rascunho é `onUse`. O job segue
 * no daemon com a tela fechada; `mine` diz qual dos já feitos é desta tela, para reencontrá-lo ao voltar.
 */
export function WorkflowAssistant({ project, nameFor, current, caseStage, mine, useLabel, onUse }: {
  project: string | null;
  /** O nome do workflow para o pedido; `null` impede de pedir (nome inválido). */
  nameFor: (request: string) => string | null;
  current?: string;
  caseStage?: string;
  mine: (job: Job) => boolean;
  useLabel: string;
  onUse: (proposal: WorkflowProposal, name: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [request, setRequest] = useState("");
  const [level, setLevel] = useState<ModelLevel>("strong");
  const levels = useModelLevels().data;
  const start = useStartJob(api.assistWorkflow);
  const cancel = useCancelJob();
  const job = useJobs().data?.find((j) => j.kind === "workflows.assist" && j.target === (project ?? "global") && mine(j));
  const running = start.isPending || (!!job && isRunning(job));
  const proposal = job?.status === "done" ? proposalOf(job.result) : null;
  const name = nameFor(request);
  const items = MODEL_LEVELS.map((value) => {
    const target = levels?.[value];
    const who = target && `${AGENT_LABEL[target.agent]}${target.model ? `, ${target.model}` : ""}`;
    return { value, label: who ? `${t(`levels.${value}`)} (${who})` : t(`levels.${value}`) };
  });
  const ask = () => {
    if (!request.trim() || !name || running) return;
    start.mutate({ request: request.trim(), name, project, level, current: current ?? null, case_stage: caseStage ?? null, language: i18n.resolvedLanguage ?? "en" });
  };
  const steps = proposal ? readWorkflowDoc(proposal.source).steps : [];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-muted-fg text-sm">{t(current ? "workflows.ask.introEdit" : "workflows.ask.intro")}</p>
      <Field>
        <FieldLabel>{t(current ? "workflows.ask.change" : "workflows.ask.request")}</FieldLabel>
        <Textarea rows={4} value={request} disabled={running} placeholder={t(current ? "workflows.ask.changePlaceholder" : "workflows.ask.placeholder")}
          onChange={(e) => setRequest(e.currentTarget.value)} />
      </Field>
      <Field>
        <FieldLabel>{t("workflows.ask.level")}</FieldLabel>
        <Select value={level} items={items} disabled={running} onValueChange={(v) => v && setLevel(v as ModelLevel)}>
          <SelectTrigger aria-label={t("workflows.ask.level")} className="w-full justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <FieldDescription>{t("workflows.ask.levelHint")}</FieldDescription>
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {running ? (
          <>
            <p role="status" className="text-muted-fg flex items-center gap-1.5 text-sm">
              <LoaderIcon aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> {t(`workflows.ask.step.${job?.progress?.label ?? "read"}`, { defaultValue: t("workflows.ask.step.model") })}
            </p>
            <Button className="ms-auto" disabled={!job || job.cancel_requested || cancel.isPending} onClick={() => job && cancel.mutate(job.id)}>{t("workflows.ask.cancel")}</Button>
          </>
        ) : (
          <Button className={proposal ? "ms-auto" : `${PRIMARY} ms-auto`} disabled={!request.trim() || !name} onClick={ask}>
            <SparklesIcon aria-hidden className="size-4" /> {t(proposal ? "workflows.ask.again" : "workflows.ask.submit")}
          </Button>
        )}
      </div>
      {start.isError && <p role="alert" className="text-failed text-sm">{start.error.message}</p>}
      {job?.status === "failed" && <p role="alert" className="text-failed text-sm break-words">{t("workflows.ask.failed", { error: job.error ?? "" })}</p>}
      {job && proposal && (
        <section aria-label={t("workflows.ask.result")} className="border-line flex min-w-0 flex-col gap-3 rounded-lg border p-3">
          <h3 className="font-medium">{readWorkflowDoc(proposal.source).title || job.subject}</h3>
          <ol className="flex flex-col gap-1 text-sm">
            {steps.map((step, i) => {
              const by = step.fields.level?.text ?? step.fields.agent?.text ?? step.fields.preset?.text;
              return (
                <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-muted-fg tabular-nums">{i + 1}.</span> <span className="min-w-0">{step.name || step.id}</span>
                  <span className="text-muted-fg text-xs">
                    {step.type !== "agent" ? t(`workflows.editor.type.${step.type}`) : by?.includes("{{") ? t("workflows.ask.levelByItem") : t(`levels.${by}`, { defaultValue: by ?? "" })}
                  </span>
                </li>
              );
            })}
          </ol>
          {proposal.notes.length > 0 && <ul className="text-muted-fg list-disc ps-4 text-xs">{proposal.notes.map((note) => <li key={note}>{inlineCode(note)}</li>)}</ul>}
          <div className="flex flex-wrap items-center gap-2">
            {job.cost_usd != null && <span className="text-muted-fg text-xs tabular-nums">{t("workflows.ask.cost", { cost: cost(job.cost_usd) })}</span>}
            <Button className={`${PRIMARY} ms-auto`} onClick={() => onUse(proposal, job.subject ?? name ?? "")}>{useLabel}</Button>
          </div>
        </section>
      )}
    </div>
  );
}
