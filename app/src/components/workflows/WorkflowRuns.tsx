import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { useTaskRuns } from "@/components/automations/use-task-runs";
import { StatusBadge } from "@/components/StatusBadge";
import { BotMark } from "@/components/bots/BotOrigin";
import { WorkflowRunDetail, WorkflowRunStatusBadge, runDuration } from "@/components/workflows/WorkflowRunDetail";
import { cx } from "@/lib/cx";
import { useProjects } from "@/lib/daemon";
import { useWorkflowRuns } from "@/lib/daemon/workflows";
import { projectName } from "@/lib/bot-links";
import { elapsed, relative } from "@/lib/format";
import {
  DEFAULT_RUN_FILTERS, RUN_KINDS, RUN_ORIGINS, RUN_PERIODS, RUN_STATES, filterRuns, mergeRuns, progressRatio, sameFilters, workflowRow,
  type ListedRun, type OriginFilter, type RunFilters, type RunKind, type RunPeriod, type RunState,
} from "@/lib/workflow-runs";
import { useNow } from "@/hooks/use-now";

/** Quantas linhas aparecem de cada vez. */
const PAGE = 25;

/**
 * Execuções: os workflows e as tarefas que bots e agenda abriram, numa lista só, com busca, os grupos de estado (com a
 * contagem), quem pediu e o período; ao lado, o detalhe do workflow aberto (uma tarefa abre na tela dela). O projeto vem do seletor da tela; sem projeto, a lista é de todos e mostra o projeto de cada uma.
 */
export function WorkflowRuns({ project, selected, onSelect }: {
  project: string | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const now = useNow(1_000);
  const projects = useProjects();
  const [filters, setFilters] = useState<RunFilters>(DEFAULT_RUN_FILTERS);
  const [page, setPage] = useState(1);
  const navigate = useNavigate();
  const runs = useWorkflowRuns(project ? { project } : {});
  const tasks = useTaskRuns(project);
  const nameOf = (id: string) => projectName(projects.data, id);
  const patch = (next: Partial<RunFilters>) => {
    setFilters((current) => ({ ...current, ...next }));
    setPage(1);
  };
  const all = mergeRuns((runs.data ?? []).map(workflowRow), tasks.list);
  const { shown, counts } = filterRuns(all, filters, now, nameOf);
  const filtered = !sameFilters(filters, DEFAULT_RUN_FILTERS);
  const kindItems = RUN_KINDS.map((k) => ({ value: k, label: t(`automations.runs.kind.${k}`) }));
  const originItems = [
    { value: "all", label: t("workflowRuns.origin.all") },
    ...RUN_ORIGINS.map((o) => ({ value: o, label: t(`workflowRuns.origin.${o}`) })),
  ];
  const periodItems = RUN_PERIODS.map((p) => ({ value: p, label: t(`workflowRuns.period.${p}`) }));

  let body;
  // Uma fonte que falhou avisa em cima; a outra continua à vista.
  const failure = runs.error ?? tasks.query.error;
  if (failure && all.length === 0) body = null;
  else if ((runs.isPending || tasks.query.isPending) && all.length === 0) body = <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>;
  else if (all.length === 0) body = <p className="text-muted-fg text-sm">{t("workflowRuns.empty")}</p>;
  else if (shown.length === 0) {
    body = (
      <div className="flex flex-col items-start gap-2">
        <p className="text-muted-fg text-sm">{t("workflowRuns.emptyFiltered")}</p>
        <Button onClick={() => patch(DEFAULT_RUN_FILTERS)}>{t("workflowRuns.clear")}</Button>
      </div>
    );
  } else {
    body = (
      <>
        <ul aria-label={t("workflows.tab.runs")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
          {shown.slice(0, page * PAGE).map((run) => (
            <RunRow key={run.id} run={run} now={now} selected={run.id === selected} project={project || !run.project ? null : nameOf(run.project)}
              onSelect={() => (run.task ? void navigate({ to: "/tasks/$taskId", params: { taskId: run.id } }) : onSelect(run.id))} />
          ))}
        </ul>
        {shown.length > page * PAGE && (
          <Button className="self-start" onClick={() => setPage(page + 1)}>
            {t("workflowRuns.more", { count: Math.min(PAGE, shown.length - page * PAGE) })}
          </Button>
        )}
      </>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <div role="search" className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <SearchIcon aria-hidden className="text-muted-fg pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2" />
            <Input aria-label={t("workflowRuns.search")} placeholder={t("workflowRuns.search")} value={filters.query} maxLength={100}
              className="w-full ps-8" onChange={(e) => patch({ query: e.currentTarget.value })} />
          </div>
          <Select value={filters.kind} items={kindItems} onValueChange={(v) => typeof v === "string" && patch({ kind: v as RunKind })}>
            <SelectTrigger aria-label={t("automations.runs.kind")} className="min-w-32 justify-between"><SelectValue /></SelectTrigger>
            <SelectContent>{kindItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={filters.origin} items={originItems} onValueChange={(v) => typeof v === "string" && patch({ origin: v as OriginFilter })}>
            <SelectTrigger aria-label={t("workflowRuns.origin.label")} className="min-w-36 justify-between"><SelectValue /></SelectTrigger>
            <SelectContent>{originItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={filters.period} items={periodItems} onValueChange={(v) => typeof v === "string" && patch({ period: v as RunPeriod })}>
            <SelectTrigger aria-label={t("workflowRuns.period.label")} className="min-w-32 justify-between"><SelectValue /></SelectTrigger>
            <SelectContent>{periodItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div role="group" aria-label={t("workflowRuns.state.label")} className="flex flex-wrap gap-1">
          {RUN_STATES.map((state: RunState) => (
            <button key={state} type="button" aria-pressed={filters.state === state} onClick={() => patch({ state })}
              className={cx(
                "border-line rounded-pill flex items-center gap-1.5 border px-2.5 py-1 text-xs",
                filters.state === state ? "bg-muted text-fg font-medium" : "text-muted-fg hover:bg-muted/60",
              )}>
              {t(`workflowRuns.state.${state}`)}
              <span className="tabular-nums">{counts[state]}</span>
            </button>
          ))}
          {filtered && all.length > 0 && (
            <button type="button" className="text-muted-fg hover:text-fg px-2 text-xs underline" onClick={() => patch(DEFAULT_RUN_FILTERS)}>
              {t("workflowRuns.clear")}
            </button>
          )}
        </div>
        {failure && <p role="alert" className="text-failed text-sm">{failure.message}</p>}
        {body}
      </div>
      <div className="min-w-0">
        {selected ? (
          <WorkflowRunDetail key={selected} id={selected} onOpen={onSelect} />
        ) : (
          <p className="text-muted-fg text-sm">{t("workflows.runs.pick")}</p>
        )}
      </div>
    </div>
  );
}

/** Uma linha: o workflow ou a tarefa, o estado, os passos andados, quando começou, quanto durou, quem pediu e o projeto. */
function RunRow({ run, now, selected, project, onSelect }: {
  run: ListedRun;
  now: number;
  selected: boolean;
  /** O nome do projeto, quando a lista é de todos. */
  project: string | null;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const { task } = run;
  const progress = run.run?.progress ?? { total: 0, done: 0, failed: 0 };
  const lasted = run.run ? runDuration(run.run, now)
    : task?.started_at ? elapsed((task.finished_at ? Date.parse(task.finished_at) : now) - Date.parse(task.started_at)) : null;
  return (
    <li>
      <button type="button" aria-current={selected ? "true" : undefined}
        aria-label={task ? t("automations.runs.openTask", { name: run.workflow })
          : t("workflows.runs.openLabel", { name: run.workflow, when: relative(run.started_at, now) })}
        onClick={onSelect}
        className={cx("hover:bg-muted/60 flex w-full flex-col gap-1 p-3 text-left", selected && "bg-muted")}>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 font-medium">
            {task && <BotMark task={task} />}
            <span className="truncate">{run.workflow}</span>
          </span>
          {task ? <StatusBadge status={task.status} /> : <WorkflowRunStatusBadge status={run.status} />}
        </span>
        {progress.total > 0 && <ProgressBar done={progress.done} failed={progress.failed} total={progress.total} />}
        <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
          {progress.total > 0 && <span className="tabular-nums">{t("workflowRuns.steps", { done: progress.done, total: progress.total })}</span>}
          <span>{progress.total > 0 && "· "}{relative(run.started_at, now)}</span>
          {lasted && <span className="tabular-nums">· {lasted}</span>}
          {run.origin && <span>· {t(`workflowRuns.origin.${run.origin}`)}</span>}
          {project && <span>· {project}</span>}
          {run.run?.resumed_from && <span>· {t("workflows.runs.resumed")}</span>}
        </span>
      </button>
    </li>
  );
}

/** A barra dos passos: a parte andada (a falha em vermelho no fim dela). */
export function ProgressBar({ done, failed, total }: { done: number; failed: number; total: number }) {
  const { t } = useTranslation();
  const ratio = progressRatio({ done, failed, total });
  const failedShare = total > 0 ? failed / total : 0;
  return (
    <span role="progressbar" aria-label={t("workflowRuns.progress")} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done + failed}
      className="bg-muted rounded-pill relative block h-1 w-full overflow-hidden">
      <span className="bg-completed rounded-pill absolute inset-y-0 left-0" style={{ width: `${(ratio - failedShare) * 100}%` }} />
      {failed > 0 && (
        <span className="bg-failed absolute inset-y-0" style={{ left: `${(ratio - failedShare) * 100}%`, width: `${failedShare * 100}%` }} />
      )}
    </span>
  );
}
