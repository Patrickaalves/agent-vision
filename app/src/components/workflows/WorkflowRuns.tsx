import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import type { WorkflowRunStatus } from "@/api";
import { WorkflowRunDetail, WorkflowRunStatusBadge, runDuration } from "@/components/workflows/WorkflowRunDetail";
import { cx } from "@/lib/cx";
import { useProjects } from "@/lib/daemon";
import { useWorkflowRuns } from "@/lib/daemon/workflows";
import { projectName } from "@/lib/docbot";
import { relative } from "@/lib/format";
import { useNow } from "@/hooks/use-now";

const STATUSES: readonly WorkflowRunStatus[] = ["running", "waiting_human", "succeeded", "failed", "cancelled", "halted_budget"];
const ALL = "all";


/** Execuções: a lista (filtro por estado; o projeto vem do seletor da tela) e, ao lado, o detalhe da aberta. */
export function WorkflowRuns({ project, selected, onSelect }: {
  project: string | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const now = useNow(1_000);
  const projects = useProjects();
  const [status, setStatus] = useState<WorkflowRunStatus | typeof ALL>(ALL);
  const runs = useWorkflowRuns({ ...(project ? { project } : {}), ...(status !== ALL ? { status } : {}) });
  const items = [{ value: ALL, label: t("workflows.runs.allStatuses") }, ...STATUSES.map((s) => ({ value: s, label: t(`workflows.status.${s}`) }))];
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <Select value={status} items={items} onValueChange={(v) => {
          const next = v === ALL ? ALL : STATUSES.find((s) => s === v);
          if (next) setStatus(next);
        }}>
          <SelectTrigger aria-label={t("workflows.runs.filter")} title={t("workflows.runs.filter")} className="min-w-56 justify-between self-start">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {runs.isError ? (
          <p role="alert" className="text-failed text-sm">{runs.error.message}</p>
        ) : runs.isPending ? (
          <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>
        ) : runs.data.length === 0 ? (
          <p className="text-muted-fg text-sm">{t("workflows.runs.empty")}</p>
        ) : (
          <ul aria-label={t("workflows.tab.runs")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
            {runs.data.map((run) => (
              <li key={run.id}>
                <button type="button" aria-current={run.id === selected ? "true" : undefined}
                  aria-label={t("workflows.runs.openLabel", { name: run.workflow, when: relative(run.started_at, now) })}
                  onClick={() => onSelect(run.id)}
                  className={cx("hover:bg-muted/60 flex w-full flex-col gap-0.5 p-3 text-left", run.id === selected && "bg-muted")}>
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="truncate font-medium">{run.workflow}</span>
                    <WorkflowRunStatusBadge status={run.status} />
                  </span>
                  <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
                    <span>{relative(run.started_at, now)}</span>
                    <span>· {runDuration(run, now)}</span>
                    {!project && <span>· {projectName(projects.data, run.project)}</span>}
                    {run.resumed_from && <span>· {t("workflows.runs.resumed")}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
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
