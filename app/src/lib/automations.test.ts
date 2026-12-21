import { expect, test } from "vitest";
import type { Bot, BotSummary, DifyAppSummary, Schedule, Task, WorkflowEntry, WorkflowRunItem } from "@/api";
import { GLOBAL, automations, botInProject, inAutomations, lastRuns, matching, taskRun, workflowWhen } from "@/lib/automations";
import { DEFAULT_RUN_FILTERS, filterRuns, mergeRuns, workflowRow } from "@/lib/workflow-runs";

const t = ((key: string, values?: Record<string, string>) => (values ? `${key}(${Object.values(values).join("|")})` : key)) as never;
const bot = (over: Partial<Bot>) => ({ id: "b1", name: "Revisor", triggers: [], links: [], paused: false, ...over }) as unknown as Bot;
const workflow = (over: Partial<WorkflowEntry>) => ({ name: "investigar", scope: "project", project: "p1", ...over }) as WorkflowEntry;
const run = (over: Partial<WorkflowRunItem>) =>
  ({ id: "r1", workflow: "investigar", project: "p1", status: "running", started_at: "2026-12-01T10:00:00Z", origin: "user", ...over }) as WorkflowRunItem;
const task = (over: Partial<Task>) =>
  ({ id: "t1", status: "completed", created_at: "2026-12-01T11:00:00Z", started_at: null, parent_id: null, meta: {}, ...over }) as unknown as Task;

test("a lista junta os três tipos e a busca ignora acento", () => {
  const list = automations(
    [{ bot: bot({ description: "Revisa a documentação" }) } as BotSummary],
    [workflow({ title: "Zelar" }), workflow({ name: "abrir", project: undefined, scope: "global" })],
    [{ id: "d1", name: "Resumo", mode: "chat" } as DifyAppSummary],
  );
  expect(list.map((a) => a.key)).toEqual(["bot:b1", "workflow:global:abrir", "workflow:p1:investigar", "dify:d1"]);
  expect(matching(list, "documentacao").map((a) => a.type)).toEqual(["bot"]);
  expect(matching(list, "investigar"), "o título não esconde o nome do arquivo").toHaveLength(1);
});

test("o bot é do projeto da casa e das pontas dos vínculos", () => {
  const linked = bot({ links: [{ from_project: "p1", to_project: "p2" }] as Bot["links"] });
  expect([botInProject(linked, "p2"), botInProject(linked, "p3"), botInProject(linked, null), botInProject(linked, GLOBAL)]).toEqual([true, false, true, false]);
  expect(botInProject(bot({}), GLOBAL)).toBe(true);
});

test("quando o workflow roda: agendamentos e gatilhos ligados dele, e só dele", () => {
  const target = { kind: "workflow", workflow: "investigar", project_id: "p1", inputs: {}, approved_hash: "h" } as const;
  const schedule = (over: Partial<Schedule>) => ({ id: "s1", name: "Noite", enabled: true, recurrence: { every: "interval", minutes: 60 }, target, ...over }) as Schedule;
  const trigger = { id: "g1", event: "task_failed", enabled: true, action: "run_workflow", prompt: "", workflow: target } as const;
  const bots = [bot({ triggers: [trigger, { ...trigger, id: "g2", enabled: false }] }), bot({ id: "b2", paused: true, triggers: [trigger] })];
  const when = workflowWhen(t, workflow({}), [schedule({}), schedule({ id: "s2", enabled: false })], bots);
  expect(when.map((w) => w.key)).toEqual(["s1", "b1:g1"]);
  expect(workflowWhen(t, workflow({ project: "p2" }), [schedule({})], bots), "outro projeto").toEqual([]);
});

test("execuções: workflows e tarefas na mesma ordem e com os mesmos filtros", () => {
  const rows = mergeRuns(
    [workflowRow(run({}))],
    [
      taskRun(task({ meta: { "bot.id": "b1", "bot.source": "task_failed" } }), "Investigador: falha", "p1"),
      taskRun(task({ id: "t2", status: "review", created_at: "2026-12-01T09:00:00Z", meta: { "schedule.id": "s1" } }), "Relatório", "p2"),
    ],
  );
  expect(rows.map((r) => [r.id, r.kind, r.origin, r.status])).toEqual([
    ["t1", "bot", "bot", "succeeded"], ["r1", "workflow", "user", "running"], ["t2", "task", "schedule", "waiting_human"],
  ]);
  const bots = filterRuns(rows, { ...DEFAULT_RUN_FILTERS, kind: "bot" }, Date.now(), () => "");
  expect([bots.shown.length, bots.counts.all]).toEqual([1, 1]);
});

test("a última execução do workflow do projeto não é a do global de mesmo nome em outro", () => {
  const last = lastRuns([run({ id: "r2", project: "p2" }), run({})]);
  expect([last(workflow({}))?.id, last(workflow({ project: undefined }))?.id, last(workflow({ name: "x" }))]).toEqual(["r1", "r2", undefined]);
});

test("a área das automações", () => {
  expect(["/automations/runs", "/bots/b1", "/app-screens"].every(inAutomations)).toBe(true);
  expect(["/board", "/approvals", "/"].some(inAutomations)).toBe(false);
});
