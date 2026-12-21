// A lista única das Automações (ADR 0058): bots, workflows e apps do Dify no mesmo lugar. Só apresentação: o que cada um
// é, quando roda e quem aprova continua sendo do daemon.
import type { TFunction } from "i18next";
import type { Bot, BotSummary, DifyAppSummary, Schedule, Task, WorkflowEntry, WorkflowRunItem, WorkflowRunStatus } from "@/api";
import { runSource } from "@/lib/bots";
import { recurrenceText } from "@/lib/schedules";
import type { ListedRun } from "@/lib/workflow-runs";

export const AUTOMATION_TYPES = ["all", "bot", "workflow", "dify"] as const;
export type AutomationType = (typeof AUTOMATION_TYPES)[number];

/** O valor do seletor de projeto para «só os globais» (também na URL). */
export const GLOBAL = "global";

/** As telas da área, para o item do menu ficar marcado em todas. */
const AREA = /^\/(automations|bots|workflows|agents|links|schedules|dify|apps|app-screens)(\/|$)/;
export const inAutomations = (pathname: string) => AREA.test(pathname);

export type Automation =
  | { type: "bot"; key: string; name: string; summary: BotSummary }
  | { type: "workflow"; key: string; name: string; workflow: WorkflowEntry }
  | { type: "dify"; key: string; name: string; app: DifyAppSummary };

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const describe = (item: Automation) =>
  item.type === "bot" ? item.summary.bot.description ?? ""
    : item.type === "workflow" ? `${item.workflow.name} ${item.workflow.description ?? ""}`
      : `${item.app.mode ?? ""} ${item.app.description ?? ""}`;

/** Os três tipos numa lista, por tipo e nome. */
export function automations(
  bots: readonly BotSummary[], workflows: readonly WorkflowEntry[], apps: readonly DifyAppSummary[],
): Automation[] {
  const byName = (a: Automation, b: Automation) => a.name.localeCompare(b.name);
  return [
    ...bots.map((summary): Automation => ({ type: "bot", key: `bot:${summary.bot.id}`, name: summary.bot.name, summary })).sort(byName),
    ...workflows.map((workflow): Automation =>
      ({ type: "workflow", key: `workflow:${workflow.project ?? workflow.scope}:${workflow.name}`, name: workflow.title || workflow.name, workflow })).sort(byName),
    ...apps.map((app): Automation => ({ type: "dify", key: `dify:${app.id}`, name: app.name, app })).sort(byName),
  ];
}

/** O bot trabalha no projeto: a casa dele ou uma das pontas dos vínculos. Nos globais, só o que não tem projeto. */
export function botInProject(bot: Pick<Bot, "home_project" | "links">, project: string | null): boolean {
  if (!project) return true;
  const reach = [bot.home_project, ...bot.links.flatMap((l) => [l.from_project, l.to_project])].filter(Boolean);
  return project === GLOBAL ? reach.length === 0 : reach.includes(project);
}

/** Pela busca (nome e descrição, sem acento). O tipo fica de fora, para as contagens valerem para a busca de agora. */
export function matching(items: readonly Automation[], query: string): Automation[] {
  const text = fold(query.trim());
  return text ? items.filter((item) => fold(`${item.name} ${describe(item)}`).includes(text)) : [...items];
}

export type WhenChip = { key: string; kind: "schedule" | "bot"; text: string; hint: string };

/** Quando um workflow roda sozinho: os agendamentos ligados dele e os gatilhos ligados de bots que o rodam. */
export function workflowWhen(t: TFunction, workflow: Pick<WorkflowEntry, "name" | "project">, schedules: readonly Schedule[], bots: readonly Bot[]): WhenChip[] {
  const same = (target: { workflow: string; project_id: string }) =>
    target.workflow === workflow.name && (!workflow.project || target.project_id === workflow.project);
  const timed = schedules.flatMap((s): WhenChip[] =>
    s.enabled && s.target.kind === "workflow" && same(s.target)
      ? [{ key: s.id, kind: "schedule", text: recurrenceText(t, s.recurrence), hint: s.name }]
      : []);
  const events = bots.filter((bot) => !bot.paused).flatMap((bot) => (bot.triggers ?? []).flatMap((trigger): WhenChip[] =>
    trigger.enabled && trigger.action === "run_workflow" && trigger.workflow && same(trigger.workflow)
      ? [{
        key: `${bot.id}:${trigger.id}`, kind: "bot", hint: t(`bots.trigger.event.${trigger.event}`),
        text: t("automations.when.bot", { bot: bot.name, event: t(`bots.source.${trigger.event}`) }),
      }]
      : []));
  return [...timed, ...events];
}

/** A última execução de cada workflow, por `projeto:nome` e, para o global, só pelo nome (a lista vem das mais novas). */
export function lastRuns(runs: readonly WorkflowRunItem[]): (workflow: Pick<WorkflowEntry, "name" | "project">) => WorkflowRunItem | undefined {
  const seen = new Map<string, WorkflowRunItem>();
  for (const run of runs) {
    for (const key of [`${run.project}:${run.workflow}`, run.workflow]) if (!seen.has(key)) seen.set(key, run);
  }
  return (workflow) => seen.get(workflow.project ? `${workflow.project}:${workflow.name}` : workflow.name);
}

const RUN_STATUS: Record<Task["status"], WorkflowRunStatus> = {
  queued: "running",
  running: "running",
  waiting: "waiting_human",
  blocked: "waiting_human",
  review: "waiting_human",
  completed: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
};

/** A tarefa de um bot ou da agenda como uma linha das Execuções, com os mesmos filtros dos workflows. */
export function taskRun(task: Task, title: string, project: string): ListedRun {
  const source = runSource(task);
  const scheduled = Boolean(task.meta?.["schedule.id"]) || source === "schedule";
  return {
    id: task.id,
    workflow: title,
    project,
    status: RUN_STATUS[task.status],
    started_at: task.started_at ?? task.created_at,
    origin: scheduled ? "schedule" : source !== "manual" ? "bot" : task.parent_id ? "task" : "user",
    kind: task.meta?.["bot.id"] ? "bot" : "task",
    task,
  };
}
