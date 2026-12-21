import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { CalendarPlusIcon, ChevronDownIcon, HistoryIcon, PencilIcon, PlayIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { toast } from "@ui-sdk/react/toast";
import { PRIMARY } from "@/components/bots/BotsArea";
import { WorkflowRunStatusBadge } from "@/components/workflows/WorkflowRunDetail";
import { WorkflowScheduleDialog, shortHash } from "@/components/workflows/WorkflowScheduleDialog";
import { cx } from "@/lib/cx";
import { useDeleteSchedule, useProjects, useSaveSchedule } from "@/lib/daemon";
import {
  useReconfirmSchedule, useRunWorkflowScheduleNow, useWorkflowSchedules, type WorkflowSchedule,
} from "@/lib/daemon/workflow-schedules";
import { useWorkflowRuns } from "@/lib/daemon/workflows";
import { projectName } from "@/lib/bot-links";
import { dateTime, fromNow, relative } from "@/lib/format";
import { recurrenceText, scheduleInputOf } from "@/lib/schedules";
import { validateRootSearch } from "@/router-search";
import { useNow } from "@/hooks/use-now";

/** Quantas execuções o histórico de um agendamento mostra. */
const HISTORY_LIMIT = 10;

/** O estado do agendamento como a lista mostra: o que impede de rodar vem antes de ligado ou pausado. */
export type WorkflowScheduleState = "reconfirm" | "problem" | "paused" | "active";

export function scheduleState(schedule: WorkflowSchedule): WorkflowScheduleState {
  const check = schedule.workflow_check;
  if (check?.needs_reconfirm) return "reconfirm";
  if (check?.problem) return "problem";
  return schedule.enabled ? "active" : "paused";
}

const STATE_TEXT: Record<WorkflowScheduleState, string> = {
  reconfirm: "text-waiting",
  problem: "text-failed",
  paused: "text-muted-fg",
  active: "text-completed",
};

/**
 * O grupo Workflows da Agenda: os agendamentos de workflow (do projeto escolhido, ou de todos), com a regra, o estado, a próxima vez e o
 * resultado da última. O workflow do projeto que mudou desde a confirmação para e pede reconfirmação aqui.
 */
export function WorkflowSchedules({ project, onOpenRun }: { project: string | null; onOpenRun: (id: string) => void }) {
  const { t } = useTranslation();
  const schedules = useWorkflowSchedules(project);
  const [editing, setEditing] = useState<WorkflowSchedule | null | "new">(null);
  const toReconfirm = schedules.list.filter((s) => s.workflow_check?.needs_reconfirm).length;
  let body;
  if (schedules.isError) body = <p role="alert" className="text-failed text-sm">{schedules.error.message}</p>;
  else if (schedules.isPending) body = <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>;
  else if (schedules.list.length === 0) {
    body = (
      <div className="flex flex-col items-start gap-2">
        <p className="font-medium">{t("workflowRuns.schedules.emptyTitle")}</p>
        <p className="text-muted-fg text-sm">{t("workflowRuns.schedules.empty")}</p>
      </div>
    );
  } else {
    body = (
      <ul aria-label={t("workflowRuns.tab.scheduled")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
        {schedules.list.map((s) => <ScheduleRow key={s.id} schedule={s} showProject={!project} onEdit={() => setEditing(s)} onOpenRun={onOpenRun} />)}
      </ul>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-fg max-w-prose text-sm">{t("workflowRuns.schedules.hint")}</p>
        <Button onClick={() => setEditing("new")}>
          <CalendarPlusIcon aria-hidden className="size-4" /> <span>{t("automations.agenda.newWorkflow")}</span>
        </Button>
      </div>
      {toReconfirm > 0 && <p role="status" className="text-waiting text-sm">{t("workflowRuns.schedules.toReconfirm", { count: toReconfirm })}</p>}
      {body}
      {editing && <WorkflowScheduleDialog editing={editing === "new" ? null : editing} project={project} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ScheduleRow({ schedule, showProject, onEdit, onOpenRun }: {
  schedule: WorkflowSchedule;
  showProject: boolean;
  onEdit: () => void;
  onOpenRun: (id: string) => void;
}) {
  const { t } = useTranslation();
  const now = useNow(30_000);
  const projects = useProjects();
  const save = useSaveSchedule();
  const run = useRunWorkflowScheduleNow();
  const [history, setHistory] = useState(false);
  const [reconfirming, setReconfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const state = scheduleState(schedule);
  const { target } = schedule;
  const inputs = Object.entries(target.inputs);
  const toggle = (enabled: boolean) => save.mutate({ id: schedule.id, input: { ...scheduleInputOf(schedule), enabled } });
  const runNow = () =>
    run.mutate(schedule.id, {
      onSuccess: (opened) => {
        toast.success(t("workflowRuns.schedules.started", { name: schedule.name }));
        if ("workflow" in opened && "inputs" in opened) onOpenRun(opened.id);
      },
    });
  return (
    <li aria-label={schedule.name} className={cx("flex flex-col gap-2 px-4 py-3", state === "paused" && "opacity-75")}>
      <Collapsible open={history} onOpenChange={setHistory} className="contents">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <Switch aria-label={t("schedules.row.toggle", { name: schedule.name })} checked={schedule.enabled} disabled={save.isPending}
            onCheckedChange={toggle} className="mt-0.5">
            <SwitchThumb />
          </Switch>
          <div className="flex min-w-[14rem] flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
              {schedule.name}
              <span className={cx("text-xs font-medium", STATE_TEXT[state])}>{t(`workflowRuns.schedules.state.${state}`)}</span>
            </span>
            <span className="text-sm">{recurrenceText(t, schedule.recurrence)}</span>
            <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
              <span className="font-mono">{target.workflow}</span>
              {showProject && <span>· {projectName(projects.data, target.project_id)}</span>}
              {inputs.length > 0 && (
                <span className="min-w-0 truncate" title={inputs.map(([k, v]) => `${k}=${v}`).join("\n")}>
                  · {inputs.map(([k, v]) => `${k}=${v}`).join(", ")}
                </span>
              )}
            </span>
          </div>
          <dl className="text-muted-fg grid min-w-[12rem] grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            <dt>{t("schedules.row.next")}</dt>
            <dd className="tabular-nums" title={schedule.next_run ? dateTime(schedule.next_run) : undefined}>
              {schedule.next_run ? fromNow(schedule.next_run, now) : schedule.enabled ? t("schedules.row.noNext") : t("schedules.row.off")}
            </dd>
            <dt>{t("schedules.row.last")}</dt>
            <dd className="flex flex-wrap items-center gap-x-2 tabular-nums">
              {schedule.last_run ? <span title={dateTime(schedule.last_run)}>{relative(schedule.last_run, now)}</span> : t("bots.card.never")}
              {schedule.last_workflow_run && schedule.last_workflow_status && (
                <button type="button" aria-label={t("workflowRuns.schedules.openLast")} onClick={() => onOpenRun(schedule.last_workflow_run!)}>
                  <WorkflowRunStatusBadge status={schedule.last_workflow_status} />
                </button>
              )}
            </dd>
          </dl>
          <div className="flex flex-wrap items-center gap-1">
            {state === "reconfirm" && (
              <Button className={PRIMARY} onClick={() => setReconfirming(true)}>
                <RefreshCwIcon aria-hidden className="size-4" /> <span>{t("workflowRuns.schedules.reconfirm")}</span>
              </Button>
            )}
            <CollapsibleTrigger aria-label={t("schedules.history.toggle", { name: schedule.name })}
              className="group text-muted-fg hover:text-fg h-8 gap-1 px-2 text-xs">
              <HistoryIcon aria-hidden className="size-4" /> <span>{t("schedules.history.title")}</span>
              <ChevronDownIcon aria-hidden className="size-3.5 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none" />
            </CollapsibleTrigger>
            <Button aria-label={t("workflowRuns.schedules.runNowLabel", { name: schedule.name })} disabled={run.isPending || state === "reconfirm"}
              onClick={runNow}>
              <PlayIcon aria-hidden className="size-4" /> <span>{t("schedules.row.runNow")}</span>
            </Button>
            <Button aria-label={t("schedules.row.edit", { name: schedule.name })} title={t("schedules.row.edit", { name: schedule.name })} onClick={onEdit}>
              <PencilIcon aria-hidden className="size-4" />
            </Button>
            <Button aria-label={t("schedules.row.delete", { name: schedule.name })} title={t("schedules.row.delete", { name: schedule.name })}
              onClick={() => setDeleting(true)}>
              <Trash2Icon aria-hidden className="size-4" />
            </Button>
          </div>
        </div>
        {state === "reconfirm" && <p className="text-waiting text-xs">{t("workflowRuns.schedules.reconfirmHint")}</p>}
        {state === "problem" && schedule.workflow_check?.problem && <p className="text-failed text-xs break-words">{schedule.workflow_check.problem}</p>}
        {schedule.last_error && state !== "reconfirm" && <p className="text-failed text-xs break-words">{schedule.last_error}</p>}
        {save.error && <p role="alert" className="text-failed text-xs">{save.error.message}</p>}
        {run.error && <p role="alert" className="text-failed text-xs">{run.error.message}</p>}
        <CollapsiblePanel>
          <ScheduleRuns schedule={schedule} onOpenRun={onOpenRun} />
        </CollapsiblePanel>
      </Collapsible>
      {reconfirming && <ReconfirmDialog schedule={schedule} onClose={() => setReconfirming(false)} />}
      {deleting && <DeleteDialog schedule={schedule} onClose={() => setDeleting(false)} />}
    </li>
  );
}

/** As últimas execuções que o agendamento disparou; só busca com o histórico aberto (o painel monta aí). */
function ScheduleRuns({ schedule, onOpenRun }: { schedule: WorkflowSchedule; onOpenRun: (id: string) => void }) {
  const { t } = useTranslation();
  const now = useNow(30_000);
  const runs = useWorkflowRuns({ schedule: schedule.id, limit: HISTORY_LIMIT });
  if (runs.isError) return <p role="alert" className="text-failed text-xs">{runs.error.message}</p>;
  if (runs.isPending) return <p role="status" className="av-shimmer text-muted-fg text-xs">{t("workflows.loading")}</p>;
  if (runs.data.length === 0) return <p className="text-muted-fg text-xs">{t("workflowRuns.schedules.noRuns")}</p>;
  return (
    <ul aria-label={t("schedules.history.list", { name: schedule.name })} className="bg-muted/40 divide-line flex flex-col divide-y rounded-lg">
      {runs.data.map((run) => (
        <li key={run.id}>
          <button type="button" onClick={() => onOpenRun(run.id)} className="hover:bg-muted flex w-full flex-wrap items-center gap-x-3 px-3 py-1.5 text-left text-xs">
            <WorkflowRunStatusBadge status={run.status} />
            <span className="text-muted-fg tabular-nums" title={dateTime(run.started_at)}>{relative(run.started_at, now)}</span>
            {run.error && <span className="text-muted-fg min-w-0 flex-1 truncate">{run.error}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Reconfirmar: mostra que o arquivo mudou e a versão nova; confirmar grava essa versão como a combinada. */
function ReconfirmDialog({ schedule, onClose }: { schedule: WorkflowSchedule; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const reconfirm = useReconfirmSchedule();
  const hash = schedule.workflow_check?.current_hash ?? "";
  const title = t("workflowRuns.schedules.reconfirmTitle", { name: schedule.name });
  const openEditor = () =>
    void navigate({
      to: "/workflows/$name/edit",
      params: { name: schedule.target.workflow },
      search: (s) => ({ ...validateRootSearch(s), project: schedule.target.project_id }),
    });
  const confirm = () =>
    reconfirm.mutate({ id: schedule.id, hash }, {
      onSuccess: () => {
        toast.success(t("workflowRuns.schedules.reconfirmed", { name: schedule.name }));
        onClose();
      },
    });
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">
            {t("workflowRuns.schedules.reconfirmBody", { workflow: schedule.target.workflow })}
          </AlertDialogDescription>
        </div>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-xs">
          <dt className="text-muted-fg">{t("workflowRuns.schedules.confirmedVersion")}</dt>
          <dd className="font-mono">{shortHash(schedule.target.approved_hash)}</dd>
          <dt className="text-muted-fg">{t("workflowRuns.schedules.currentVersion")}</dt>
          <dd className="font-mono">{shortHash(hash)}</dd>
        </dl>
        <button type="button" className="text-primary self-start text-sm underline" onClick={openEditor}>{t("workflowRuns.schedules.readChange")}</button>
        {reconfirm.isError && <p role="alert" className="text-failed text-sm">{reconfirm.error.message}</p>}
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("workflows.cancel")}</AlertDialogClose>
          <Button className={PRIMARY} disabled={!hash || reconfirm.isPending} data-agent-confirm={title} onClick={confirm}>
            {t("workflowRuns.schedules.reconfirmConfirm")}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DeleteDialog({ schedule, onClose }: { schedule: WorkflowSchedule; onClose: () => void }) {
  const { t } = useTranslation();
  const remove = useDeleteSchedule();
  const title = t("workflowRuns.schedules.deleteTitle", { name: schedule.name });
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">{t("workflowRuns.schedules.deleteBody")}</AlertDialogDescription>
        </div>
        {remove.isError && <p role="alert" className="text-failed text-sm">{remove.error.message}</p>}
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("workflows.cancel")}</AlertDialogClose>
          <Button className="text-failed" disabled={remove.isPending} data-agent-confirm={title}
            onClick={() => remove.mutate(schedule.id, { onSuccess: onClose })}>
            {t("workflowRuns.schedules.deleteConfirm")}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
