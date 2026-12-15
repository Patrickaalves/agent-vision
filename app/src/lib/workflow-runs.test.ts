import { expect, test } from "vitest";
import type { WorkflowHistoryEvent, WorkflowRunItem } from "@/api";
import {
  DEFAULT_RUN_FILTERS, currentSteps, filterRuns, groupByDay, liveRuns, matchesHistory, periodStart, progressRatio,
} from "@/lib/workflow-runs";

const now = Date.parse("2026-12-15T15:00:00Z");

const item = (over: Partial<WorkflowRunItem>): WorkflowRunItem => ({
  id: "r-0000",
  workflow: "revisar",
  hash: "h",
  project: "p1",
  inputs: {},
  status: "succeeded",
  started_at: "2026-12-15T14:00:00Z",
  finished_at: null,
  error: null,
  waited_secs: 0,
  waiting_since: null,
  resumed_from: null,
  progress: { total: 3, done: 3, failed: 0, running: [] },
  ...over,
});

test("filtra pela busca, por quem pediu e pelo período, e conta cada estado", () => {
  const runs = [
    item({ id: "a1", status: "running", origin: "schedule" }),
    item({ id: "b2", workflow: "publicar", status: "failed" }),
    item({ id: "c3", status: "halted_budget", started_at: "2026-11-01T10:00:00Z" }),
    item({ id: "d4", status: "waiting_human", project: "p2" }),
  ];
  const name = (id: string) => (id === "p2" ? "portal" : "api");
  const all = filterRuns(runs, DEFAULT_RUN_FILTERS, now, name);
  expect(all.counts).toEqual({ all: 4, running: 1, waiting: 1, failed: 2, succeeded: 0, cancelled: 0 });

  expect(filterRuns(runs, { ...DEFAULT_RUN_FILTERS, query: "PORTAL" }, now, name).shown.map((r) => r.id)).toEqual(["d4"]);
  expect(filterRuns(runs, { ...DEFAULT_RUN_FILTERS, query: "b2" }, now, name).shown.map((r) => r.id)).toEqual(["b2"]);
  expect(filterRuns(runs, { ...DEFAULT_RUN_FILTERS, origin: "schedule" }, now, name).shown.map((r) => r.id)).toEqual(["a1"]);
  const week = filterRuns(runs, { ...DEFAULT_RUN_FILTERS, period: "7d", state: "failed" }, now, name);
  expect(week.shown.map((r) => r.id)).toEqual(["b2"]);
  expect(week.counts.failed).toBe(1);
});

test("o período de hoje começa à meia-noite local e tudo não tem começo", () => {
  expect(periodStart("all", now)).toBeNull();
  expect(periodStart("today", now)).toBe(new Date(now).setHours(0, 0, 0, 0));
  expect(periodStart("30d", now)).toBe(now - 30 * 86_400_000);
});

test("ao vivo: só as que andam, as que esperam você primeiro e as mais antigas antes", () => {
  const runs = [
    item({ id: "novo", status: "running", started_at: "2026-12-15T14:50:00Z" }),
    item({ id: "fim", status: "succeeded" }),
    item({ id: "velho", status: "running", started_at: "2026-12-15T14:00:00Z" }),
    item({ id: "espera", status: "waiting_human", started_at: "2026-12-15T14:55:00Z" }),
  ];
  expect(liveRuns(runs).map((r) => r.id)).toEqual(["espera", "velho", "novo"]);
  expect(currentSteps(["a", "b", "c"])).toEqual({ first: "a", more: 2 });
  expect(currentSteps([])).toBeNull();
  expect(progressRatio({ total: 4, done: 1, failed: 1 })).toBe(0.5);
  expect(progressRatio({ total: 0, done: 0, failed: 0 })).toBe(0);
});

test("histórico: agrupa por dia com hoje e ontem e filtra por tipo e busca", () => {
  const event = (at: string, over: Partial<WorkflowHistoryEvent> = {}): WorkflowHistoryEvent => ({ at, kind: "run_started", workflow: "revisar", ...over });
  const today = new Date(now).toISOString();
  const yesterday = new Date(now - 86_400_000).toISOString();
  const older = new Date(now - 5 * 86_400_000).toISOString();
  const groups = groupByDay([event(today), event(today), event(yesterday), event(older)], now);
  expect(groups.map((g) => [g.relativeDay, g.events.length])).toEqual([["today", 2], ["yesterday", 1], [null, 1]]);

  const refused = event(today, { kind: "refused", detail: "conteúdo estranho" });
  expect(matchesHistory(refused, { query: "", group: "approvals" })).toBe(true);
  expect(matchesHistory(refused, { query: "", group: "runs" })).toBe(false);
  expect(matchesHistory(refused, { query: "estranho", group: "all" })).toBe(true);
  expect(matchesHistory(event(today, { step: "revisao" }), { query: "revis", group: "all" })).toBe(true);
});
