import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import type { TriggerEvent, TriggerWorkflow } from "@/api";
import { InputField, initialValues, missingInputs } from "@/components/workflows/WorkflowRunForm";
import { shortHash } from "@/components/workflows/WorkflowScheduleDialog";
import { workflowVariables } from "@/lib/bots";
import { useProjects } from "@/lib/daemon";
import { useWorkflowLibrary } from "@/lib/daemon/workflows";

const EMPTY: TriggerWorkflow = { project_id: "", workflow: "", inputs: {}, approved_hash: "" };

/**
 * O workflow que um gatilho de bot roda: projeto, workflow e entradas, que aceitam os dados curtos do evento. Como no
 * agendamento, o que roda é a versão confirmada aqui: se o arquivo mudar, a pessoa confirma de novo.
 */
export function WorkflowTriggerFields({ event, value, home, onChange }: {
  event: TriggerEvent;
  value: TriggerWorkflow | undefined;
  /** A casa do bot: o projeto em que a escolha começa. */
  home: string | null;
  onChange: (workflow: TriggerWorkflow) => void;
}) {
  const { t } = useTranslation();
  const target = value ?? { ...EMPTY, project_id: home ?? "" };
  const projects = useProjects();
  const library = useWorkflowLibrary(target.project_id || null);
  const entries = target.project_id ? library.data ?? [] : [];
  const workflow = entries.find((w) => w.name === target.workflow);
  const inputs = workflow ? { ...initialValues(workflow.inputs), ...target.inputs } : target.inputs;
  const missing = workflow ? missingInputs(workflow.inputs, inputs) : [];
  const changed = Boolean(workflow && workflow.scope === "project" && target.approved_hash !== workflow.approval.hash);
  const projectItems = (projects.data ?? []).map((p) => ({ value: p.id, label: p.name }));
  const workflowItems = entries.map((w) => ({ value: w.name, label: w.title || w.name }));
  // A casa do bot vale como escolha sem um clique a mais.
  const starts = !value && Boolean(home);
  useEffect(() => {
    if (starts && home) onChange({ ...EMPTY, project_id: home });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starts, home]);

  const pick = (name: string) => {
    const next = entries.find((w) => w.name === name);
    if (next) onChange({ project_id: target.project_id, workflow: name, approved_hash: next.approval.hash, inputs: filled(initialValues(next.inputs)) });
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel>{t("bots.trigger.workflow.project")}</FieldLabel>
          <Select value={target.project_id || null} items={projectItems} placeholder={t("bots.trigger.workflow.pickProject")}
            onValueChange={(v) => typeof v === "string" && v !== target.project_id && onChange({ ...EMPTY, project_id: v })}>
            <SelectTrigger aria-label={t("bots.trigger.workflow.project")} className="w-full justify-between"><SelectValue /></SelectTrigger>
            <SelectContent>{projectItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel>{t("bots.trigger.workflow.name")}</FieldLabel>
          <Select value={workflow ? target.workflow : null} items={workflowItems} placeholder={t("bots.trigger.workflow.pick")} disabled={!target.project_id}
            onValueChange={(v) => typeof v === "string" && pick(v)}>
            <SelectTrigger aria-label={t("bots.trigger.workflow.name")} className="w-full justify-between"><SelectValue /></SelectTrigger>
            <SelectContent>{workflowItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
          {library.isError && target.project_id && <FieldDescription className="text-failed">{library.error.message}</FieldDescription>}
          {library.isSuccess && target.workflow && !workflow && (
            <FieldDescription className="text-failed">{t("bots.trigger.workflow.gone", { name: target.workflow })}</FieldDescription>
          )}
        </Field>
      </div>
      {workflow && workflow.inputs.length > 0 && (
        <div role="group" aria-label={t("bots.trigger.workflow.inputs")} className="flex flex-col gap-3">
          {workflow.inputs.map((input) => (
            <InputField key={input.id} input={input} value={inputs[input.id] ?? ""}
              onChange={(text) => onChange({ ...target, inputs: filled({ ...inputs, [input.id]: text }) })} />
          ))}
          <p className="text-muted-fg text-xs">{t("bots.trigger.workflow.vars", { vars: workflowVariables(event).join(" ") })}</p>
          {missing.length > 0 && <p className="text-waiting text-sm">{t("workflows.run.missing", { count: missing.length })}</p>}
        </div>
      )}
      {workflow && (
        <div role="note" className="bg-muted flex flex-col items-start gap-1 rounded-lg p-3 text-sm">
          {workflow.errors.length > 0 ? <p className="text-failed">{t("bots.trigger.workflow.broken")}</p> : changed ? (
            <>
              <p className="text-waiting">{t("bots.trigger.workflow.changed")}</p>
              <Button onClick={() => onChange({ ...target, approved_hash: workflow.approval.hash })}>
                <RefreshCwIcon aria-hidden className="size-4" /> <span>{t("bots.trigger.workflow.reconfirm")}</span>
              </Button>
            </>
          ) : (
            <p>{workflow.scope === "project" ? t("bots.trigger.workflow.confirm", { hash: shortHash(workflow.approval.hash) }) : t("bots.trigger.workflow.confirmGlobal")}</p>
          )}
          <p className="text-muted-fg text-xs">{t("bots.trigger.workflow.ceiling")}</p>
        </div>
      )}
    </div>
  );
}

/** Só as entradas preenchidas: a vazia fica com o padrão do workflow. */
const filled = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ""));
