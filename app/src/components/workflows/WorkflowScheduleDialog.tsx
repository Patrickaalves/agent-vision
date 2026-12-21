import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { ShieldAlertIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import type { Recurrence, ScheduleInput, WorkflowEntry } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { RecurrenceEditor, SchedulePreview, SwitchRow } from "@/components/bots/ScheduleDialog";
import { InputField, initialValues, missingInputs } from "@/components/workflows/WorkflowRunForm";
import { useProjects, useSaveSchedule } from "@/lib/daemon";
import type { WorkflowSchedule } from "@/lib/daemon/workflow-schedules";
import { useWorkflowLibrary } from "@/lib/daemon/workflows";
import { MAX_MONTH_DAY, MAX_SCHEDULE_NAME, MIN_INTERVAL, defaultRecurrence, recurrenceProblem } from "@/lib/schedules";

/** Os 12 primeiros caracteres do hash, depois do `sha256:`, para a pessoa reconhecer a versão. */
export const shortHash = (hash: string) => hash.replace(/^sha256:/, "").slice(0, 12);

/**
 * Cria ou muda o agendamento de um workflow: o projeto, o workflow, quando roda (com as próximas datas) e as entradas
 * fixas. Salvar confirma a versão de agora do arquivo (o hash que a tela mostra): o do projeto que mudar depois para e
 * pede reconfirmação. Sem a aprovação por conteúdo, avisa: o agendamento salva, mas só roda depois de aprovado.
 */
export function WorkflowScheduleDialog({ editing, project, onClose }: {
  editing: WorkflowSchedule | null;
  /** O projeto escolhido na tela; o agendamento novo começa nele. */
  project: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const projects = useProjects();
  const save = useSaveSchedule();
  const [projectId, setProjectId] = useState<string>(editing?.target.project_id ?? project ?? "");
  const library = useWorkflowLibrary(projectId || null);
  const [workflowName, setWorkflowName] = useState(editing?.target.workflow ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [recurrence, setRecurrence] = useState<Recurrence>(editing?.recurrence ?? defaultRecurrence("daily"));
  const [values, setValues] = useState<Record<string, string>>(editing?.target.inputs ?? {});
  const [enabled, setEnabled] = useState(editing?.enabled ?? true);
  const [skip, setSkip] = useState(editing?.skip_if_running ?? true);
  const [catchUp, setCatchUp] = useState(editing?.catch_up ?? false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entries = projectId ? library.data ?? [] : [];
  const workflow: WorkflowEntry | undefined = entries.find((w) => w.name === workflowName);
  const inputs = workflow ? { ...initialValues(workflow.inputs), ...values } : values;
  const missing = workflow ? missingInputs(workflow.inputs, inputs) : [];
  const recurrenceIssue = recurrenceProblem(recurrence, Date.now(), !editing || editing.recurrence !== recurrence);
  const nameIssue = name.trim() === "" || [...name.trim()].length > MAX_SCHEDULE_NAME;
  const broken = Boolean(workflow && workflow.errors.length > 0);
  const blocked = !projectId || !workflow || broken || nameIssue || recurrenceIssue !== null || missing.length > 0;
  const needsApproval = workflow && workflow.scope === "project" && workflow.approval.state !== "approved";

  const projectItems = (projects.data ?? []).map((p) => ({ value: p.id, label: p.name }));
  const workflowItems = entries.map((w) => ({ value: w.name, label: w.title || w.name }));

  const submit = async () => {
    setTried(true);
    setError(null);
    if (blocked || !workflow) return;
    const input: ScheduleInput = {
      name: name.trim(),
      enabled,
      recurrence,
      catch_up: catchUp,
      skip_if_running: skip,
      target: {
        kind: "workflow",
        project_id: projectId,
        workflow: workflow.name,
        // Só as entradas que o workflow declara, com os padrões dele no que ficou em branco.
        inputs: Object.fromEntries(workflow.inputs.map((i) => [i.id, inputs[i.id] ?? ""]).filter(([, v]) => v !== "")),
        approved_hash: workflow.approval.hash,
      },
    };
    try {
      await save.mutateAsync({ id: editing?.id ?? null, input });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("schedules.saveError"));
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-lg gap-4">
        <div className="space-y-1">
          <DialogTitle className="text-lg font-semibold">
            {editing ? t("workflowRuns.schedules.editTitle", { name: editing.name }) : t("workflowRuns.schedules.newTitle")}
          </DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t("workflowRuns.schedules.dialogHint")}</DialogDescription>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel>{t("workflowRuns.schedules.project")}</FieldLabel>
            <Select value={projectId || null} items={projectItems} placeholder={t("workflowRuns.schedules.pickProject")}
              disabled={Boolean(editing)}
              onValueChange={(v) => {
                if (typeof v !== "string") return;
                setProjectId(v);
                setWorkflowName("");
                setValues({});
              }}>
              <SelectTrigger aria-label={t("workflowRuns.schedules.project")} className="w-full justify-between"><SelectValue /></SelectTrigger>
              <SelectContent>{projectItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
            {tried && !projectId && <FieldDescription className="text-failed">{t("workflowRuns.schedules.needProject")}</FieldDescription>}
          </Field>
          <Field>
            <FieldLabel>{t("workflowRuns.schedules.workflow")}</FieldLabel>
            <Select value={workflowName || null} items={workflowItems} placeholder={t("workflowRuns.schedules.pickWorkflow")}
              disabled={!projectId || Boolean(editing)}
              onValueChange={(v) => {
                if (typeof v !== "string") return;
                setWorkflowName(v);
                setValues({});
                if (!name.trim()) setName((entries.find((w) => w.name === v)?.title || v).slice(0, MAX_SCHEDULE_NAME));
              }}>
              <SelectTrigger aria-label={t("workflowRuns.schedules.workflow")} className="w-full justify-between"><SelectValue /></SelectTrigger>
              <SelectContent>{workflowItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
            {tried && !workflow && <FieldDescription className="text-failed">{t("workflowRuns.schedules.needWorkflow")}</FieldDescription>}
          </Field>
        </div>

        <Field invalid={tried && nameIssue ? true : undefined}>
          <FieldLabel>{t("schedules.field.name")}</FieldLabel>
          <Input value={name} onChange={(e) => setName(e.currentTarget.value)} autoComplete="off" />
          {tried && nameIssue && <FieldDescription className="text-failed">{t("schedules.problem.name", { max: MAX_SCHEDULE_NAME })}</FieldDescription>}
        </Field>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <section aria-labelledby="wf-schedule-when" className="flex min-w-0 flex-col gap-3">
            <h3 id="wf-schedule-when" className="text-sm font-semibold">{t("schedules.when.title")}</h3>
            <RecurrenceEditor value={recurrence} onChange={setRecurrence} />
            {(tried || recurrence.every !== "once") && recurrenceIssue && (
              <p role="alert" className="text-failed text-sm">{t(`schedules.problem.recurrence.${recurrenceIssue}`, { min: MIN_INTERVAL, max: MAX_MONTH_DAY })}</p>
            )}
          </section>
          <SchedulePreview recurrence={recurrenceIssue ? null : recurrence} />
        </div>

        {workflow && (
          <section aria-labelledby="wf-schedule-inputs" className="flex flex-col gap-3">
            <h3 id="wf-schedule-inputs" className="text-sm font-semibold">{t("workflowRuns.schedules.inputs")}</h3>
            {workflow.inputs.length === 0 && <p className="text-muted-fg text-sm">{t("workflows.run.noInputs")}</p>}
            {workflow.inputs.map((input) => (
              <InputField key={input.id} input={input} value={inputs[input.id] ?? ""}
                onChange={(value) => setValues((current) => ({ ...current, [input.id]: value }))} />
            ))}
            {tried && missing.length > 0 && <p className="text-failed text-sm">{t("workflows.run.missing", { count: missing.length })}</p>}
          </section>
        )}

        <section aria-labelledby="wf-schedule-options" className="flex flex-col gap-2">
          <h3 id="wf-schedule-options" className="text-sm font-semibold">{t("schedules.options.title")}</h3>
          <SwitchRow label={t("schedules.field.enabled")} hint={t("schedules.field.enabledHint")} checked={enabled} onChange={setEnabled} />
          <SwitchRow label={t("schedules.field.skipIfRunning")} hint={t("workflowRuns.schedules.skipHint")} checked={skip} onChange={setSkip} />
          <SwitchRow label={t("schedules.field.catchUp")} hint={t("schedules.field.catchUpHint")} checked={catchUp} onChange={setCatchUp} />
        </section>

        {workflow && (
          <div role="note" aria-label={t("workflowRuns.schedules.confirmLabel")} className="bg-muted flex flex-col gap-1 rounded-lg p-3 text-sm">
            <p>
              {workflow.scope === "project"
                ? t("workflowRuns.schedules.confirmProject", { name: workflow.title || workflow.name, hash: shortHash(workflow.approval.hash) })
                : t("workflowRuns.schedules.confirmGlobal", { name: workflow.title || workflow.name })}
            </p>
            {broken && <p className="text-failed">{t("workflowRuns.schedules.broken")}</p>}
            {needsApproval && (
              <p className="text-waiting flex flex-wrap items-center gap-2">
                <ShieldAlertIcon aria-hidden className="size-4" /> {t("workflowRuns.schedules.needsApproval")}
                <button type="button" className="underline" onClick={() => void navigate({ to: "/approvals" })}>{t("workflows.openApprovals")}</button>
              </p>
            )}
          </div>
        )}

        {error && <p role="alert" className="text-failed text-sm break-words">{error}</p>}
        <div className="flex justify-end gap-2">
          <DialogClose>{t("workflows.cancel")}</DialogClose>
          <Button onClick={() => void submit()} disabled={save.isPending} className={PRIMARY}>
            {editing ? t("workflowRuns.schedules.saveEdit") : t("workflowRuns.schedules.saveNew")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
