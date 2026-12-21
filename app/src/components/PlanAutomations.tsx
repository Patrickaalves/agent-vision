import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BotIcon, PlayIcon, WorkflowIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import { api, type PlanState } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { WorkflowRunStatusBadge } from "@/components/workflows/WorkflowRunDetail";
import { WorkflowRunForm } from "@/components/workflows/WorkflowRunForm";
import { botInProject } from "@/lib/automations";
import { useBots } from "@/lib/daemon/bots";
import { useWorkflowLibrary } from "@/lib/daemon/workflows";
import { dateTime } from "@/lib/format";
import { planQuery } from "@/lib/orchestration";
import { validateRootSearch } from "@/router-search";

/**
 * Os workflows ligados ao plano: os que as tarefas dele pediram pelo MCP e os que a pessoa disparou aqui
 * (`PlanState.automations`). Os bots não entram: a execução deles é subtarefa e aparece na equipe.
 */
export function PlanAutomations({ plan }: { plan: PlanState }) {
  const { t } = useTranslation();
  const runs = plan.automations ?? [];
  if (runs.length === 0) return null;
  return (
    <div>
      <h4 className="font-medium">{t("plan.automations.title")}</h4>
      <ul aria-label={t("plan.automations.title")} className="mt-1 space-y-1">
        {runs.map((run) => (
          <li key={run.id} className="flex flex-wrap items-center gap-2">
            <WorkflowIcon aria-hidden className="text-muted-fg size-3.5 shrink-0" />
            <Link to="/automations/runs" search={(s) => ({ ...validateRootSearch(s), tab: "runs", run: run.id })}
              className="min-w-20 flex-1 truncate font-medium text-primary hover:underline">{run.workflow}</Link>
            <WorkflowRunStatusBadge status={run.status} />
            <span className="text-muted-fg">{dateTime(run.started_at)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Disparar uma automação como passo do plano: um workflow, que roda na pasta do projeto do plano e fica ligado a ele,
 * ou um bot, cuja execução nasce subtarefa da coordenadora e entrega o resultado a ela. Quem confere e grava é o
 * comando do plano (`run_workflow`/`ask_bot`).
 */
export function PlanAutomationDialog({ id, plan, onClose }: { id: string; plan: PlanState; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const project = plan.lead.project_id;
  const workflows = useWorkflowLibrary(project).data ?? [];
  const bots = (useBots().data ?? []).filter((bot) => botInProject(bot, project));
  const [workflowName, setWorkflowName] = useState<string | null>(null);
  const [botId, setBotId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const workflow = workflows.find((w) => w.name === workflowName);
  const send = async (action: "run_workflow" | "ask_bot", value: Record<string, unknown>) => {
    // A versão de agora: outra janela pode ter mudado o plano enquanto o diálogo estava aberto.
    const current = client.getQueryData<PlanState>(planQuery(id).queryKey) ?? plan;
    const state = await api.planCommand(id, { version: current.version, action, value });
    client.setQueryData(planQuery(id).queryKey, state);
    void client.invalidateQueries({ queryKey: ["planned-work"] });
    return state;
  };
  const ask = useMutation({
    mutationFn: () => send("ask_bot", { bot: botId, prompt }),
    onSuccess: () => {
      toast.success(t("plan.automations.botStarted", { name: bots.find((b) => b.id === botId)?.name ?? "" }));
      onClose();
    },
  });
  const startWorkflow = async (inputs: Record<string, string>) => {
    const state = await send("run_workflow", { name: workflow!.name, inputs });
    const value = state.history[0]?.detail.value;
    return typeof value === "object" && value?.run ? value.run : "";
  };
  const workflowItems = workflows.map((w) => ({ value: w.name, label: w.title || w.name }));
  const botItems = bots.map((b) => ({ value: b.id, label: b.name }));
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto">
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t("plan.automations.dialog")}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("plan.automations.dialogHint")}</DialogDescription>
          </div>
          <Tabs defaultValue="workflow" className="flex flex-col gap-3">
            <TabsList aria-label={t("plan.automations.kind")} className="self-start">
              <TabsTab value="workflow"><WorkflowIcon aria-hidden className="size-4" />{t("plan.automations.workflow")}</TabsTab>
              <TabsTab value="bot"><BotIcon aria-hidden className="size-4" />{t("plan.automations.bot")}</TabsTab>
            </TabsList>
            <TabsPanel value="workflow" className="flex flex-col gap-3">
              {workflowItems.length === 0 ? <p className="text-muted-fg text-sm">{t("plan.automations.noWorkflows")}</p> : <Field>
                <FieldLabel>{t("plan.automations.workflow")}</FieldLabel>
                <Select value={workflowName} items={workflowItems} placeholder={t("plan.automations.pickWorkflow")}
                  onValueChange={(v) => typeof v === "string" && setWorkflowName(v)}>
                  <SelectTrigger aria-label={t("plan.automations.workflow")} className="w-full justify-between"><SelectValue /></SelectTrigger>
                  <SelectContent>{workflowItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
                </Select>
              </Field>}
              {workflow && <WorkflowRunForm key={workflow.name} workflow={workflow} project={project} start={startWorkflow} onStarted={onClose} />}
            </TabsPanel>
            <TabsPanel value="bot">
              {botItems.length === 0 ? <p className="text-muted-fg text-sm">{t("plan.automations.noBots")}</p> : <form className="flex flex-col gap-3"
                onSubmit={(e) => { e.preventDefault(); if (botId && !ask.isPending) ask.mutate(); }}>
                <Field>
                  <FieldLabel>{t("plan.automations.bot")}</FieldLabel>
                  <Select value={botId} items={botItems} placeholder={t("plan.automations.pickBot")}
                    onValueChange={(v) => typeof v === "string" && setBotId(v)}>
                    <SelectTrigger aria-label={t("plan.automations.bot")} className="w-full justify-between"><SelectValue /></SelectTrigger>
                    <SelectContent>{botItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>{t("plan.automations.prompt")}</FieldLabel>
                  <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} />
                  <FieldDescription>{t("plan.automations.promptHint")}</FieldDescription>
                </Field>
                {ask.isError && <p role="alert" className="text-failed text-sm break-words">{ask.error.message}</p>}
                <Button type="submit" className={`${PRIMARY} self-end`} disabled={!botId || ask.isPending}>
                  <PlayIcon aria-hidden className="size-4" /> <span>{t("plan.automations.askBot")}</span>
                </Button>
              </form>}
            </TabsPanel>
          </Tabs>
          <div className="flex justify-end"><DialogClose>{t("workflows.cancel")}</DialogClose></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
