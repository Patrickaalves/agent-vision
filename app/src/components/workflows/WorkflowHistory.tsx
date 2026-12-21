import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SearchIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import type { WorkflowHistoryEvent } from "@/api";
import { cx } from "@/lib/cx";
import { useProjects } from "@/lib/daemon";
import { useWorkflowHistory } from "@/lib/daemon/workflow-schedules";
import { projectName } from "@/lib/bot-links";
import { dateTime, shortTime, weekdayDay } from "@/lib/format";
import {
  HISTORY_GROUPS, RUN_PERIODS, groupByDay, historyTone, matchesHistory, periodStart,
  type HistoryFilters, type HistoryGroup, type HistoryTone, type RunPeriod,
} from "@/lib/workflow-runs";
import { useNow } from "@/hooks/use-now";

const TONE_TEXT: Record<HistoryTone, string> = {
  ok: "text-completed",
  bad: "text-failed",
  neutral: "text-muted-fg",
  waiting: "text-waiting",
};

const NO_FILTER: HistoryFilters = { query: "", group: "all" };

/**
 * Histórico: o que aconteceu com os workflows (pedidos de aprovação, aprovações, recusas, execuções, cancelamentos e
 * as respostas às confirmações), agrupado por dia. Só leitura; montado pelo daemon do que o banco já guarda.
 */
export function WorkflowHistory({ project, onOpenRun }: { project: string | null; onOpenRun: (id: string) => void }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const projects = useProjects();
  const [period, setPeriod] = useState<RunPeriod>("7d");
  const [filters, setFilters] = useState<HistoryFilters>(NO_FILTER);
  const start = periodStart(period, now);
  // A data do corte vai arredondada ao minuto: a consulta não muda a cada segundo.
  const since = start === null ? undefined : new Date(Math.floor(start / 60_000) * 60_000).toISOString();
  const history = useWorkflowHistory({ ...(project ? { project } : {}), ...(since ? { since } : {}) });
  const all = history.data ?? [];
  const shown = all.filter((e) => matchesHistory(e, filters));
  const filtered = filters.query !== "" || filters.group !== "all";
  const groupItems = HISTORY_GROUPS.map((g) => ({ value: g, label: t(`workflowRuns.history.group.${g}`) }));
  const periodItems = RUN_PERIODS.map((p) => ({ value: p, label: t(`workflowRuns.period.${p}`) }));

  let body;
  if (history.isError) body = <p role="alert" className="text-failed text-sm">{history.error.message}</p>;
  else if (history.isPending) body = <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>;
  else if (all.length === 0) body = <p className="text-muted-fg text-sm">{t("workflowRuns.history.empty")}</p>;
  else if (shown.length === 0) {
    body = (
      <div className="flex flex-col items-start gap-2">
        <p className="text-muted-fg text-sm">{t("workflowRuns.history.emptyFiltered")}</p>
        <Button onClick={() => setFilters(NO_FILTER)}>{t("workflowRuns.clear")}</Button>
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        {groupByDay(shown, now).map((day) => (
          <section key={day.day} aria-label={day.relativeDay ? t(`workflowRuns.history.${day.relativeDay}`) : weekdayDay(day.first)}>
            <h3 className="text-muted-fg mb-1 flex items-baseline gap-2 text-xs font-semibold uppercase">
              {day.relativeDay ? t(`workflowRuns.history.${day.relativeDay}`) : weekdayDay(day.first)}
              <span className="font-normal normal-case">{t("workflowRuns.history.count", { count: day.events.length })}</span>
            </h3>
            <ol className="border-line divide-line flex flex-col divide-y rounded-lg border">
              {day.events.map((event, i) => (
                <EventRow key={`${event.at}:${event.kind}:${i}`} event={event} project={project ? null : event.project ? projectName(projects.data, event.project) : null}
                  onOpenRun={onOpenRun} />
              ))}
            </ol>
          </section>
        ))}
        {all.length >= 300 && <p className="text-muted-fg text-xs">{t("workflowRuns.history.capped")}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-fg max-w-prose text-sm">{t("workflowRuns.history.hint")}</p>
      <div role="search" className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <SearchIcon aria-hidden className="text-muted-fg pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2" />
          <Input aria-label={t("workflowRuns.history.search")} placeholder={t("workflowRuns.history.search")} value={filters.query} maxLength={100}
            className="w-full ps-8" onChange={(e) => setFilters({ ...filters, query: e.currentTarget.value })} />
        </div>
        <Select value={filters.group} items={groupItems} onValueChange={(v) => typeof v === "string" && setFilters({ ...filters, group: v as HistoryGroup })}>
          <SelectTrigger aria-label={t("workflowRuns.history.group.label")} className="min-w-40 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{groupItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={period} items={periodItems} onValueChange={(v) => typeof v === "string" && setPeriod(v as RunPeriod)}>
          <SelectTrigger aria-label={t("workflowRuns.period.label")} className="min-w-32 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{periodItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        {filtered && <span className="text-muted-fg text-xs tabular-nums">{t("workflowRuns.history.shown", { shown: shown.length, total: all.length })}</span>}
      </div>
      {body}
    </div>
  );
}

/** Uma linha: a hora, o que aconteceu (com o workflow e o passo), o detalhe e o link para a execução. */
function EventRow({ event, project, onOpenRun }: { event: WorkflowHistoryEvent; project: string | null; onOpenRun: (id: string) => void }) {
  const { t } = useTranslation();
  const tone = historyTone(event.kind);
  return (
    <li aria-label={t(`workflowRuns.history.kind.${event.kind}`, { workflow: event.workflow })} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2 text-sm">
      <time dateTime={event.at} title={dateTime(event.at)} className="text-muted-fg w-12 shrink-0 text-xs tabular-nums">{shortTime(event.at)}</time>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span>
          <span className={cx("font-medium", TONE_TEXT[tone])}>{t(`workflowRuns.history.kind.${event.kind}`, { workflow: event.workflow })}</span>
          {event.step && <span className="text-muted-fg"> · {t("workflowRuns.history.step", { step: event.step })}</span>}
          {event.origin && <span className="text-muted-fg"> · {t(`workflowRuns.origin.${event.origin}`)}</span>}
          {project && <span className="text-muted-fg"> · {project}</span>}
          {event.pending != null && <span className="text-muted-fg tabular-nums"> · #{event.pending}</span>}
        </span>
        {event.detail && <span className="text-muted-fg text-xs break-words">{event.detail}</span>}
      </span>
      {event.run && (
        <button type="button" className="text-primary text-xs underline" onClick={() => onOpenRun(event.run!)}>
          {t("workflowRuns.history.openRun")}
        </button>
      )}
    </li>
  );
}
