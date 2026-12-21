// Execuções, Ao vivo e Histórico das Automações: regras puras do app (filtros, contagens, agrupamento por dia).
// Quem decide o estado de uma execução é o daemon; aqui só se separa e se conta o que ele mandou.
import type { Task, WorkflowHistoryEvent, WorkflowHistoryKind, WorkflowRun, WorkflowRunItem, WorkflowRunOrigin, WorkflowRunStatus } from "@/api";

/** Os grupos de estado do filtro da lista, cada um com a contagem. */
export const RUN_STATES = ["all", "running", "waiting", "failed", "succeeded", "cancelled"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** A que grupo do filtro cada estado pertence: «Falharam» junta a falha e a parada pelo teto de custo. */
const STATE_OF: Record<WorkflowRunStatus, Exclude<RunState, "all">> = {
  running: "running",
  waiting_human: "waiting",
  failed: "failed",
  halted_budget: "failed",
  succeeded: "succeeded",
  cancelled: "cancelled",
};

export const stateOf = (status: WorkflowRunStatus) => STATE_OF[status];

export const RUN_PERIODS = ["today", "7d", "30d", "90d", "all"] as const;
export type RunPeriod = (typeof RUN_PERIODS)[number];

/** O que rodou: um workflow, a tarefa de um bot ou a tarefa comum que a agenda abriu. */
export const RUN_KINDS = ["all", "workflow", "bot", "task"] as const;
export type RunKind = (typeof RUN_KINDS)[number];

type RunFields = Pick<WorkflowRun, "id" | "workflow" | "project" | "status" | "started_at" | "origin">;
/** Uma linha das Execuções: o workflow inteiro em `run`, ou a tarefa em `task` (`lib/automations.ts`). */
export type ListedRun = RunFields & { kind: Exclude<RunKind, "all">; run?: WorkflowRunItem; task?: Task };

export const workflowRow = (run: WorkflowRunItem): ListedRun => ({
  id: run.id, workflow: run.workflow, project: run.project, status: run.status, started_at: run.started_at, origin: run.origin, kind: "workflow", run,
});

/** As duas fontes numa lista só, das mais novas para as mais antigas. */
export const mergeRuns = (...lists: readonly ListedRun[][]): ListedRun[] =>
  lists.flat().sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));

export const RUN_ORIGINS: readonly WorkflowRunOrigin[] = ["user", "task", "terminal", "trigger", "schedule", "bot"];
export type OriginFilter = WorkflowRunOrigin | "all";

export type RunFilters = { query: string; kind: RunKind; state: RunState; origin: OriginFilter; period: RunPeriod };
export const DEFAULT_RUN_FILTERS: RunFilters = { query: "", kind: "all", state: "all", origin: "all", period: "all" };

export const sameFilters = (a: RunFilters, b: RunFilters) =>
  a.query === b.query && a.kind === b.kind && a.state === b.state && a.origin === b.origin && a.period === b.period;

const DAY_MS = 86_400_000;

/** O começo do período, em milissegundos; `null` em «tudo». «Hoje» começa à meia-noite local. */
export function periodStart(period: RunPeriod, now: number): number | null {
  switch (period) {
    case "all":
      return null;
    case "today":
      return new Date(now).setHours(0, 0, 0, 0);
    case "7d":
      return now - 7 * DAY_MS;
    case "30d":
      return now - 30 * DAY_MS;
    case "90d":
      return now - 90 * DAY_MS;
  }
}

/**
 * A execução passa pelos filtros que não são o estado: a busca (no workflow, no projeto e no começo do id), quem pediu
 * e o período. O estado fica de fora para as contagens dos botões valerem para a busca de agora.
 */
export function matchesRun(run: RunFields & { kind?: ListedRun["kind"] }, filters: RunFilters, now: number, projectName = ""): boolean {
  const query = filters.query.trim().toLocaleLowerCase();
  if (query && ![run.workflow, projectName, run.id].some((text) => text.toLocaleLowerCase().includes(query))) return false;
  if (filters.kind !== "all" && (run.kind ?? "workflow") !== filters.kind) return false;
  if (filters.origin !== "all" && run.origin !== filters.origin) return false;
  const start = periodStart(filters.period, now);
  return start === null || Date.parse(run.started_at) >= start;
}

/** Quantas há em cada grupo de estado (e no total). */
export function countStates(runs: readonly Pick<WorkflowRun, "status">[]): Record<RunState, number> {
  const counts: Record<RunState, number> = { all: runs.length, running: 0, waiting: 0, failed: 0, succeeded: 0, cancelled: 0 };
  for (const run of runs) counts[stateOf(run.status)] += 1;
  return counts;
}

/** A lista filtrada, na ordem do daemon (as mais novas primeiro). */
export function filterRuns<T extends RunFields & { kind?: ListedRun["kind"] }>(runs: readonly T[], filters: RunFilters, now: number, projectName: (id: string) => string): {
  shown: T[];
  counts: Record<RunState, number>;
} {
  const matching = runs.filter((run) => matchesRun(run, filters, now, projectName(run.project)));
  const shown = filters.state === "all" ? matching : matching.filter((run) => stateOf(run.status) === filters.state);
  return { shown, counts: countStates(matching) };
}

/** Ao vivo: as que ainda andam, as que esperam uma pessoa primeiro e, dentro de cada grupo, as mais antigas primeiro. */
export function liveRuns(runs: readonly WorkflowRunItem[]): WorkflowRunItem[] {
  const active = runs.filter((run) => run.status === "running" || run.status === "waiting_human");
  return active.sort((a, b) => {
    const waiting = Number(b.status === "waiting_human") - Number(a.status === "waiting_human");
    return waiting || Date.parse(a.started_at) - Date.parse(b.started_at);
  });
}

/** O passo atual em frase curta: o primeiro que roda, mais quantos outros rodam junto. */
export function currentSteps(running: readonly string[]): { first: string; more: number } | null {
  return running.length > 0 ? { first: running[0], more: running.length - 1 } : null;
}

/** A parte concluída, de 0 a 1, para a barra de andamento (a falha também conta como andada). */
export function progressRatio(progress: { total: number; done: number; failed: number }): number {
  return progress.total > 0 ? Math.min(1, (progress.done + progress.failed) / progress.total) : 0;
}

/** Os grupos do filtro do histórico. */
export const HISTORY_GROUPS = ["all", "approvals", "runs", "confirms"] as const;
export type HistoryGroup = (typeof HISTORY_GROUPS)[number];

const GROUP_OF: Record<WorkflowHistoryKind, Exclude<HistoryGroup, "all">> = {
  approval_requested: "approvals",
  approved: "approvals",
  refused: "approvals",
  revoked: "approvals",
  run_started: "runs",
  run_succeeded: "runs",
  run_failed: "runs",
  run_cancelled: "runs",
  run_halted: "runs",
  confirm_approved: "confirms",
  confirm_redo: "confirms",
  confirm_rejected: "confirms",
  confirm_cancelled: "confirms",
};

export const historyGroupOf = (kind: WorkflowHistoryKind) => GROUP_OF[kind];

/** Como o resultado de cada acontecimento aparece: bom, ruim, neutro ou à espera. */
export type HistoryTone = "ok" | "bad" | "neutral" | "waiting";
const TONE_OF: Record<WorkflowHistoryKind, HistoryTone> = {
  approval_requested: "waiting",
  approved: "ok",
  refused: "bad",
  revoked: "bad",
  run_started: "neutral",
  run_succeeded: "ok",
  run_failed: "bad",
  run_cancelled: "neutral",
  run_halted: "bad",
  confirm_approved: "ok",
  confirm_redo: "waiting",
  confirm_rejected: "bad",
  confirm_cancelled: "neutral",
};

export const historyTone = (kind: WorkflowHistoryKind) => TONE_OF[kind];

export type HistoryFilters = { query: string; group: HistoryGroup };

/** O acontecimento passa pelo grupo e pela busca (no workflow, no detalhe e no passo). */
export function matchesHistory(event: WorkflowHistoryEvent, filters: HistoryFilters): boolean {
  if (filters.group !== "all" && historyGroupOf(event.kind) !== filters.group) return false;
  const query = filters.query.trim().toLocaleLowerCase();
  return !query || [event.workflow, event.detail ?? "", event.step ?? ""].some((text) => text.toLocaleLowerCase().includes(query));
}

/** O dia local de um instante, como chave (`AAAA-MM-DD`). */
export function dayKey(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Agrupa por dia local, na ordem que chegou (a mais nova primeiro); `relativeDay` diz se o dia é hoje ou ontem. */
export function groupByDay<T extends { at: string }>(events: readonly T[], now: number): {
  day: string;
  relativeDay: "today" | "yesterday" | null;
  first: string;
  events: T[];
}[] {
  const today = dayKey(new Date(now).toISOString());
  const yesterday = dayKey(new Date(new Date(now).setHours(12) - DAY_MS).toISOString());
  const groups: { day: string; relativeDay: "today" | "yesterday" | null; first: string; events: T[] }[] = [];
  for (const event of events) {
    const day = dayKey(event.at);
    const last = groups.at(-1);
    if (last && last.day === day) last.events.push(event);
    else groups.push({ day, relativeDay: day === today ? "today" : day === yesterday ? "yesterday" : null, first: event.at, events: [event] });
  }
  return groups;
}
