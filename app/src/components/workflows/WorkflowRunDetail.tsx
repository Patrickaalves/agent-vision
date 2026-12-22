import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  CheckIcon, CircleDashedIcon, CircleDotIcon, CopyIcon, HandIcon, MinusIcon, RotateCcwIcon, SkipForwardIcon, SquareIcon, XIcon,
  type LucideIcon,
} from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import type { ApprovalSummary as Summary, WorkflowRunOrigin, WorkflowRunStatus, WorkflowStepRun, WorkflowStepStatus } from "@/api";
import { ApprovalSummary } from "@/components/approvals/ApprovalSummary";
import { PRIMARY } from "@/components/bots/BotsArea";
import { cx } from "@/lib/cx";
import { useProjects, useSchedules } from "@/lib/daemon";
import { projectName } from "@/lib/bot-links";
import { PendingDetail } from "@/components/pending/PendingDetail";
import { PermissionCard } from "@/components/PermissionCard";
import { useTask, useTaskEvents } from "@/lib/daemon/tasks";
import { useTaskChat } from "@/lib/task-chat";
import { openPermission } from "@/lib/transcript";
import type { Task } from "@/api";
import { usePendingList } from "@/lib/daemon/pending";
import { canResume, isActive, useCancelWorkflowRun, useResumeWorkflowRun, useWorkflowRun, waitsDecision } from "@/lib/daemon/workflows";
import { dateTime, duration, shortId } from "@/lib/format";
import { useNow } from "@/hooks/use-now";

/** A duração no relógio de parede (com o tempo esperando uma pessoa); «—» antes de começar. */
export const runDuration = (item: { started_at?: string | null; finished_at?: string | null }, now: number) =>
  duration({ started_at: item.started_at ?? null, finished_at: item.finished_at ?? null }, now);

const RUN_TEXT: Record<WorkflowRunStatus, string> = {
  running: "text-running",
  waiting_human: "text-waiting",
  succeeded: "text-completed",
  failed: "text-failed",
  cancelled: "text-cancelled",
  halted_budget: "text-blocked",
};

/** O estado da execução, com a cor do tema; o texto vem sempre junto. */
export function WorkflowRunStatusBadge({ status }: { status: WorkflowRunStatus }) {
  const { t } = useTranslation();
  return <span className={cx("text-xs font-medium whitespace-nowrap", RUN_TEXT[status])}>{t(`workflows.status.${status}`)}</span>;
}

const STEP_LOOK: Record<WorkflowStepStatus, { Icon: LucideIcon; text: string }> = {
  pending: { Icon: CircleDashedIcon, text: "text-muted-fg" },
  running: { Icon: CircleDotIcon, text: "text-running" },
  succeeded: { Icon: CheckIcon, text: "text-completed" },
  failed: { Icon: XIcon, text: "text-failed" },
  skipped: { Icon: SkipForwardIcon, text: "text-muted-fg" },
  cancelled: { Icon: MinusIcon, text: "text-cancelled" },
};

/**
 * O detalhe de uma execução: o estado, as entradas e a linha do tempo por passo (estado, duração, saída, link para a
 * tarefa). A decisão que um passo espera vem no topo, para responder ali mesmo. Cancelar pede confirmação; retomar abre
 * uma execução nova pelo mesmo portão de aprovação.
 */
export function WorkflowRunDetail({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const now = useNow(1_000);
  const detail = useWorkflowRun(id);
  const cancel = useCancelWorkflowRun();
  const resume = useResumeWorkflowRun();
  const [confirming, setConfirming] = useState(false);
  const [needsApproval, setNeedsApproval] = useState<Summary>();
  if (detail.isError) return <p role="alert" className="text-failed text-sm">{detail.error.message}</p>;
  if (detail.isPending) return <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>;
  const { run, steps } = detail.data;
  const inputs = Object.entries(run.inputs);
  const main = steps.filter((s) => !s.step.includes("["));
  const finished = main.filter((s) => s.status === "succeeded" || s.status === "skipped").length;
  const runningNow = main.filter((s) => s.status === "running").map((s) => s.step);
  const copyId = () => {
    void navigator.clipboard?.writeText(run.id).then(
      () => toast.success(t("workflowRuns.detail.copied")),
      () => toast.error(t("workflowRuns.detail.copyFailed")),
    );
  };

  const doResume = () => {
    setNeedsApproval(undefined);
    resume.mutate(run.id, {
      onSuccess: (result) => {
        if (result.status === "needs_approval") {
          setNeedsApproval(result.summary);
          return;
        }
        toast.success(t("workflows.detail.resumed"));
        onOpen(result.run.id);
      },
    });
  };

  return (
    <section aria-label={t("workflows.detail.label", { name: run.workflow })} className="border-line flex flex-col gap-3 rounded-lg border p-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="truncate font-semibold">{run.workflow}</h2>
          <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
            <WorkflowRunStatusBadge status={run.status} />
            <span>· {t("workflows.detail.started", { when: dateTime(run.started_at) })}</span>
            <span>· {runDuration(run, now)}</span>
            <span title={run.id}>· {shortId(run.id)}</span>
            <button type="button" aria-label={t("workflowRuns.detail.copyId")} title={t("workflowRuns.detail.copyId")}
              className="hover:text-fg" onClick={copyId}>
              <CopyIcon aria-hidden className="size-3.5" />
            </button>
          </span>
          {run.resumed_from && (
            <button type="button" className="text-muted-fg self-start text-xs underline" onClick={() => onOpen(run.resumed_from!)}>
              {t("workflows.detail.resumedFrom", { id: shortId(run.resumed_from) })}
            </button>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          {isActive(run.status) && (
            <Button aria-label={t("workflows.detail.cancelLabel", { name: run.workflow })} className="text-failed" disabled={cancel.isPending}
              onClick={() => setConfirming(true)}>
              <SquareIcon aria-hidden className="size-4" /> <span>{t("workflows.detail.cancel")}</span>
            </Button>
          )}
          {canResume(run) && (
            <Button aria-label={t("workflows.detail.resumeLabel", { name: run.workflow })} className={PRIMARY} disabled={resume.isPending}
              onClick={doResume}>
              <RotateCcwIcon aria-hidden className="size-4" /> <span>{t("workflows.detail.resume")}</span>
            </Button>
          )}
        </div>
      </header>
      <RunSummary project={run.project} origin={run.origin ?? null} schedule={run.schedule ?? null} done={finished} total={main.length} />
      {runningNow.length > 0 && (
        <p className="text-sm">
          <span className="text-muted-fg">{t("workflowRuns.detail.now")}</span>{" "}
          <span className="text-running font-medium">{runningNow.join(", ")}</span>
        </p>
      )}
      {run.error && <p className={cx("text-sm break-words", run.status === "succeeded" ? "text-waiting" : "text-failed")}>{run.error}</p>}
      {run.status === "waiting_human" && (
        <p className="text-waiting flex items-center gap-1.5 text-sm">
          <HandIcon aria-hidden className="size-4" /> {t("workflows.detail.waitingHuman")}
        </p>
      )}
      {steps.filter(waitsDecision).map((step) => <StepDecision key={step.step} id={step.pending!} />)}
      {cancel.isError && <p role="alert" className="text-failed text-sm">{cancel.error.message}</p>}
      {resume.isError && <p role="alert" className="text-failed text-sm">{resume.error.message}</p>}
      {needsApproval && (
        <div role="alert" className="flex flex-col gap-2">
          <p className="text-waiting text-sm">{t("workflows.run.needsApproval")}</p>
          <ApprovalSummary summary={needsApproval} />
          <Button className="self-start" onClick={() => void navigate({ to: "/approvals" })}>{t("workflows.openApprovals")}</Button>
        </div>
      )}
      {inputs.length > 0 && (
        <dl aria-label={t("workflows.detail.inputs")} className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
          {inputs.map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="text-muted-fg">{key}</dt>
              <dd className="max-h-40 overflow-y-auto break-words whitespace-pre-wrap">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <ol aria-label={t("workflows.detail.timeline")} className="flex flex-col gap-2">
        {steps.map((step) => <StepRow key={step.step} step={step} now={now} />)}
      </ol>
      {confirming && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setConfirming(false); }}>
          <AlertDialogBackdrop />
          <AlertDialogContent className="modal-confirm">
            <div className="space-y-1">
              <AlertDialogTitle className="text-lg font-semibold">{t("workflows.detail.cancelTitle", { name: run.workflow })}</AlertDialogTitle>
              <AlertDialogDescription className="text-muted-fg text-sm">{t("workflows.detail.cancelDescription")}</AlertDialogDescription>
            </div>
            <div className="flex justify-end gap-2">
              <AlertDialogClose>{t("workflows.detail.keep")}</AlertDialogClose>
              <AlertDialogClose value="confirm" className="text-failed" data-agent-confirm={t("workflows.detail.cancelTitle", { name: run.workflow })}
                onClick={() => cancel.mutate(run.id, { onSuccess: () => void toast.success(t("workflows.detail.cancelled")) })}>
                {t("workflows.detail.cancelConfirm")}
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}

/** O resumo: o projeto, quem pediu (e o agendamento) e quantos passos já andaram. */
function RunSummary({ project, origin, schedule, done, total }: {
  project: string;
  origin: WorkflowRunOrigin | null;
  schedule: string | null;
  done: number;
  total: number;
}) {
  const { t } = useTranslation();
  const projects = useProjects();
  const schedules = useSchedules(Boolean(schedule));
  const scheduleName = schedule ? schedules.data?.find((s) => s.id === schedule)?.name : undefined;
  return (
    <dl aria-label={t("workflowRuns.detail.summary")} className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 text-xs">
      <dt className="text-muted-fg">{t("workflowRuns.detail.project")}</dt>
      <dd>{projectName(projects.data, project)}</dd>
      {origin && (
        <>
          <dt className="text-muted-fg">{t("workflowRuns.origin.label")}</dt>
          <dd>{t(`workflowRuns.origin.${origin}`)}{scheduleName && <span className="text-muted-fg"> · {scheduleName}</span>}</dd>
        </>
      )}
      <dt className="text-muted-fg">{t("workflowRuns.detail.steps")}</dt>
      <dd className="tabular-nums">{t("workflowRuns.steps", { done, total })}</dd>
    </dl>
  );
}

/** A saída em JSON, com recuo; o texto quando não há JSON. */
function outputText(step: WorkflowStepRun): string | undefined {
  if (step.output_json != null) {
    try {
      return JSON.stringify(step.output_json, null, 2);
    } catch {
      // Cai no texto.
    }
  }
  return step.output?.trim() || undefined;
}

/** A decisão que o passo espera. Sem ela na lista, fica só o link para a tela Decisões. */
function StepDecision({ id }: { id: string }) {
  const pending = usePendingList().data?.find((p) => p.id === id);
  if (!pending) return null;
  return (
    <div className="border-line flex flex-col gap-2 rounded-md border p-3">
      <p className="font-medium wrap-anywhere">{pending.title}</p>
      <PendingDetail pending={pending} />
    </div>
  );
}

function StepRow({ step, now }: { step: WorkflowStepRun; now: number }) {
  const { t } = useTranslation();
  const waiting = waitsDecision(step);
  const { Icon, text } = waiting ? { Icon: HandIcon, text: "text-waiting" } : STEP_LOOK[step.status];
  const label = waiting ? t("workflows.step.waitingDecision") : t(`workflows.step.${step.status}`);
  const output = outputText(step);
  const typed = step.outputs != null && typeof step.outputs === "object" ? Object.entries(step.outputs as Record<string, unknown>) : [];
  return (
    <li aria-label={step.step} className="border-line flex flex-col gap-1 border-l-2 pl-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon aria-hidden className={cx("size-4 shrink-0", text)} />
        <span className="font-medium">{step.step}</span>
        <span className={cx("text-xs font-medium", text)}>{label}</span>
        {step.started_at && <span className="text-muted-fg text-xs">· {runDuration(step, now)}</span>}
        {step.attempt > 0 && <span className="text-muted-fg text-xs">· {t("workflows.step.attempt", { n: step.attempt + 1 })}</span>}
        {step.round > 0 && <span className="text-muted-fg text-xs">· {t("workflows.step.round", { n: step.round })}</span>}
        {step.resumed_from && <span className="text-muted-fg text-xs">· {t("workflows.step.reused")}</span>}
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        {step.task && (
          <Link to="/tasks/$taskId" params={{ taskId: step.task }} search={(s) => s} className="text-primary underline">
            {t("workflows.step.openTask", { id: shortId(step.task) })}
          </Link>
        )}
        {waiting && (
          <Link to="/decisions" search={(s) => s} className="text-primary underline">{t("workflows.step.openDecision")}</Link>
        )}
      </div>
      {step.task && step.status === "running" && <StepPermission id={step.task} />}
      {step.feedback && <p className="text-muted-fg text-xs">{t("workflows.step.feedback", { text: step.feedback })}</p>}
      {step.error && <p className={cx("text-sm break-words", step.status === "failed" ? "text-failed" : "text-waiting")}>{step.error}</p>}
      {typed.length > 0 && (
        <dl aria-label={t("workflowRuns.detail.outputs", { step: step.step })} className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-xs">
          {typed.map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="text-muted-fg font-mono">{key}</dt>
              <dd className="truncate font-mono" title={typeof value === "string" ? value : JSON.stringify(value)}>
                {typeof value === "string" ? value : JSON.stringify(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {output && (
        <details className="text-sm">
          <summary className="text-muted-fg cursor-pointer text-xs">
            {step.truncated ? t("workflows.step.outputTruncated") : t("workflows.step.output")}
          </summary>
          <pre className="bg-muted mt-1 max-h-64 overflow-auto rounded-md p-2 text-xs whitespace-pre-wrap">{output}</pre>
        </details>
      )}
    </li>
  );
}

/**
 * O pedido de permissão do passo `permission: ask` (ADR 0063), no próprio cartão: os eventos da tarefa só são lidos
 * enquanto ela espera a resposta. A resposta é a mesma da tela da tarefa.
 */
function StepPermission({ id }: { id: string }) {
  const task = useTask(id).data;
  if (task?.waiting !== "permission") return null;
  return <StepPermissionCard task={task} />;
}

function StepPermissionCard({ task }: { task: Task }) {
  const events = useTaskEvents(task.id).data ?? [];
  const { messages } = useTaskChat(task, events);
  const entry = openPermission(messages);
  return entry ? <PermissionCard key={entry.requestId} entry={entry} taskId={task.id} /> : null;
}
