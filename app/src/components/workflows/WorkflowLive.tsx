import { useTranslation } from "react-i18next";
import { HandIcon, LibraryIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import type { WorkflowRunItem } from "@/api";
import { useTaskRuns } from "@/components/automations/use-task-runs";
import { RunRow as TaskRow } from "@/components/bots/BotRuns";
import { WorkflowRunDetail, runDuration } from "@/components/workflows/WorkflowRunDetail";
import { ProgressBar } from "@/components/workflows/WorkflowRuns";
import { cx } from "@/lib/cx";
import { useProjects } from "@/lib/daemon";
import { useWorkflowRuns } from "@/lib/daemon/workflows";
import { projectName } from "@/lib/bot-links";
import { elapsed } from "@/lib/format";
import { currentSteps, liveRuns } from "@/lib/workflow-runs";
import { useNow } from "@/hooks/use-now";

/**
 * Ao vivo: as execuções rodando ou esperando você (essas primeiro), cada uma com o passo atual, a barra dos passos e o
 * tempo correndo; ao lado, o detalhe da escolhida (a primeira, se nenhuma foi escolhida). Lê a mesma lista das
 * Execuções, que relê sozinha enquanto alguma anda. As tarefas de bots e da agenda vêm embaixo.
 */
export function WorkflowLive({ project, selected, onSelect, onLibrary }: {
  project: string | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onLibrary: () => void;
}) {
  const { t } = useTranslation();
  const now = useNow(1_000);
  const projects = useProjects();
  const runs = useWorkflowRuns(project ? { project } : {});
  const tasks = useTaskRuns(project).live;
  const taskList = tasks.length > 0 && (
    <section aria-labelledby="live-tasks" className="flex flex-col gap-2">
      <h2 id="live-tasks" className="text-sm font-semibold">{t("automations.runs.liveTasks")}</h2>
      <ul aria-labelledby="live-tasks" className="border-line divide-line flex flex-col divide-y rounded-lg border">
        {tasks.map(({ id, task }) => task && <TaskRow key={id} task={task} />)}
      </ul>
    </section>
  );
  if (runs.isError) return <p role="alert" className="text-failed text-sm">{runs.error.message}</p>;
  if (runs.isPending) return <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>;
  const live = liveRuns(runs.data);
  if (live.length === 0 && taskList) return taskList;
  if (live.length === 0) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="font-medium">{t("workflowRuns.live.emptyTitle")}</p>
        <p className="text-muted-fg text-sm">{t("workflowRuns.live.empty")}</p>
        <Button onClick={onLibrary}>
          <LibraryIcon aria-hidden className="size-4" /> <span>{t("workflowRuns.live.toLibrary")}</span>
        </Button>
      </div>
    );
  }
  const open = live.some((r) => r.id === selected) ? selected! : live[0].id;
  const waiting = live.filter((r) => r.status === "waiting_human").length;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
      <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-2">
        <p className="text-muted-fg text-sm">
          {t("workflowRuns.live.count", { count: live.length })}
          {waiting > 0 && <span className="text-waiting"> · {t("workflowRuns.live.waiting", { count: waiting })}</span>}
        </p>
        <ul aria-label={t("workflowRuns.tab.live")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
          {live.map((run) => (
            <LiveRow key={run.id} run={run} now={now} selected={run.id === open} project={project ? null : projectName(projects.data, run.project)}
              onSelect={() => onSelect(run.id)} />
          ))}
        </ul>
      </div>
      {taskList}
      </div>
      <div className="min-w-0">
        <WorkflowRunDetail key={open} id={open} onOpen={onSelect} />
      </div>
    </div>
  );
}

function LiveRow({ run, now, selected, project, onSelect }: {
  run: WorkflowRunItem;
  now: number;
  selected: boolean;
  project: string | null;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const { progress } = run;
  const current = currentSteps(progress.running);
  const waiting = run.status === "waiting_human";
  const position = Math.min(progress.total, progress.done + progress.failed + 1);
  return (
    <li>
      <button type="button" aria-current={selected ? "true" : undefined} aria-label={t("workflowRuns.live.openLabel", { name: run.workflow })}
        onClick={onSelect} className={cx("hover:bg-muted/60 flex w-full flex-col gap-1 p-3 text-left", selected && "bg-muted")}>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 font-medium">
            {waiting ? <HandIcon aria-hidden className="text-waiting size-4 shrink-0" /> : <span aria-hidden className="bg-running rounded-pill size-2 shrink-0 animate-pulse motion-reduce:animate-none" />}
            <span className="truncate">{run.workflow}</span>
          </span>
          <span className="text-muted-fg text-xs tabular-nums">{runDuration(run, now)}</span>
        </span>
        {progress.total > 0 && <ProgressBar done={progress.done} failed={progress.failed} total={progress.total} />}
        <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
          {progress.total > 0 && <span className="tabular-nums">{t("workflowRuns.live.position", { n: position, total: progress.total })}</span>}
          {waiting ? (
            <span className="text-waiting">
              · {t("workflowRuns.live.waitingYou")}
              {run.waiting_since && <> · {elapsed(now - Date.parse(run.waiting_since))}</>}
            </span>
          ) : current && (
            <span>· {current.more > 0 ? t("workflowRuns.live.stepsMore", { step: current.first, count: current.more }) : current.first}</span>
          )}
          {project && <span>· {project}</span>}
        </span>
      </button>
    </li>
  );
}
