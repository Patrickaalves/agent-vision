import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import {
  api, type Project, type Schedule, type WorkflowEntry, type WorkflowHistoryEvent, type WorkflowRunItem, type WorkflowStepRun,
} from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const started = "2026-12-01T10:00:00Z";
const hash = `sha256:${"ab".repeat(32)}`;
const newHash = `sha256:${"cd".repeat(32)}`;

const projects: Project[] = [{ id: "p-api", name: "api", path: "/src/api", created_at: started }];

const revisar: WorkflowEntry = {
  name: "revisar",
  scope: "project",
  title: "Revisar PR",
  inputs: [{ id: "alvo", prompt: "Qual branch?", type: "string", required: true }],
  steps: 3,
  errors: [],
  approval: { state: "approved", hash },
};

const run = (over: Partial<WorkflowRunItem>): WorkflowRunItem => ({
  id: "r1",
  workflow: "revisar",
  hash: "h",
  project: "p-api",
  inputs: { alvo: "main" },
  status: "succeeded",
  started_at: started,
  finished_at: "2026-12-01T10:05:00Z",
  error: null,
  waited_secs: 0,
  waiting_since: null,
  resumed_from: null,
  origin: "user",
  progress: { total: 3, done: 3, failed: 0, running: [] },
  ...over,
});

const runs: WorkflowRunItem[] = [
  run({ id: "r-rodando", status: "running", finished_at: null, origin: "schedule", progress: { total: 3, done: 1, failed: 0, running: ["corrigir"] } }),
  run({ id: "r-espera", workflow: "publicar", status: "waiting_human", finished_at: null, waiting_since: started, progress: { total: 2, done: 1, failed: 0, running: ["ok"] } }),
  run({ id: "r-falhou", status: "failed", error: "o passo corrigir falhou", progress: { total: 3, done: 1, failed: 1, running: [] } }),
  run({ id: "r-ok" }),
];

const step = (over: Partial<WorkflowStepRun>): WorkflowStepRun => ({
  run: "r-rodando",
  step: "ler",
  status: "succeeded",
  task: null,
  output: null,
  output_json: null,
  output_hash: null,
  truncated: false,
  started_at: started,
  finished_at: started,
  error: null,
  attempt: 0,
  outputs: null,
  round: 0,
  feedback: null,
  pending: null,
  resumed_from: null,
  ...over,
});

const schedule = (over: Partial<Schedule> = {}): Schedule => ({
  id: "s1",
  name: "Revisão diária",
  enabled: true,
  recurrence: { every: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5] },
  target: { kind: "workflow", project_id: "p-api", workflow: "revisar", inputs: { alvo: "main" }, approved_hash: hash },
  catch_up: false,
  skip_if_running: true,
  next_run: "2026-12-16T12:00:00Z",
  last_run: null,
  last_task: null,
  last_status: null,
  last_error: null,
  workflow_check: { current_hash: hash, project_scope: true, needs_reconfirm: false, problem: null },
  created_at: started,
  updated_at: started,
  ...over,
});

function setupDaemon({ list = runs, schedules = [schedule()], history = [] as WorkflowHistoryEvent[] } = {}) {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue(projects);
  vi.spyOn(api, "presets").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([]);
  vi.spyOn(api, "approvals").mockResolvedValue([]);
  vi.spyOn(api, "plugins").mockResolvedValue([]);
  vi.spyOn(api, "approvalPolicy").mockResolvedValue({ policy: "ask" });
  vi.spyOn(api, "workflows").mockResolvedValue([revisar]);
  vi.spyOn(api, "workflowDrafts").mockResolvedValue([]);
  vi.spyOn(api, "workflowRuns").mockResolvedValue(list);
  vi.spyOn(api, "workflowRun").mockImplementation(async (id) => {
    const found = list.find((r) => r.id === id) ?? list[0];
    return { run: found, steps: [step({ run: found.id }), step({ run: found.id, step: "corrigir", status: "running", finished_at: null })] };
  });
  vi.spyOn(api, "schedules").mockResolvedValue(schedules);
  vi.spyOn(api, "schedulePreview").mockResolvedValue(["2026-12-16T12:00:00Z"]);
  vi.spyOn(api, "workflowHistory").mockResolvedValue(history);
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
}

function renderApp(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("execuções: os estados têm contagem, a busca filtra e limpar volta tudo", async () => {
  setupDaemon();
  renderApp("/workflows?tab=runs&project=p-api");
  const list = within(await screen.findByRole("list", { name: "Execuções" }));
  expect(list.getAllByRole("listitem")).toHaveLength(4);
  expect(list.getAllByText("1 de 3 passos")).toHaveLength(2);
  expect(list.getByText("· Agendamento")).toBeTruthy();

  const states = within(screen.getByRole("group", { name: "Estado" }));
  const failed = states.getByRole("button", { name: /Falharam/ });
  expect(failed.textContent).toContain("1");
  fireEvent.click(failed);
  expect(failed.getAttribute("aria-pressed")).toBe("true");
  await waitFor(() => expect(screen.getByRole("list", { name: "Execuções" }).querySelectorAll("li")).toHaveLength(1));

  fireEvent.change(screen.getByRole("textbox", { name: "Filtrar por workflow, projeto ou id" }), { target: { value: "nada-assim" } });
  expect(await screen.findByText("Nenhuma execução com esses filtros.")).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]);
  await waitFor(() => expect(screen.getByRole("list", { name: "Execuções" }).querySelectorAll("li")).toHaveLength(4));
});

test("detalhe: resumo com o projeto, quem pediu, os passos e o que roda agora", async () => {
  setupDaemon();
  renderApp("/workflows?tab=runs&project=p-api&run=r-rodando");
  const summary = within(await screen.findByLabelText("Resumo"));
  expect(summary.getByText("api")).toBeTruthy();
  expect(summary.getByText("Agendamento")).toBeTruthy();
  expect(summary.getByText("1 de 2 passos")).toBeTruthy();
  expect(screen.getByText("Agora:")).toBeTruthy();
});

test("ao vivo: as que esperam você primeiro, com o passo e a barra; vazio leva à Biblioteca", async () => {
  setupDaemon();
  renderApp("/workflows?tab=live&project=p-api");
  const list = within(await screen.findByRole("list", { name: "Ao vivo" }));
  const rows = list.getAllByRole("button");
  expect(rows).toHaveLength(2);
  expect(rows[0].getAttribute("aria-label")).toBe("Abrir a execução de publicar");
  expect(within(rows[0]).getByText(/esperando você/)).toBeTruthy();
  expect(within(rows[1]).getByText("passo 2 de 3")).toBeTruthy();
  expect(within(rows[1]).getByText("· corrigir")).toBeTruthy();
  expect(within(rows[1]).getByRole("progressbar", { name: "Passos andados" })).toBeTruthy();
  expect(screen.getByText(/1 esperando você/)).toBeTruthy();
});

test("ao vivo sem nada rodando mostra o vazio e abre a Biblioteca", async () => {
  setupDaemon({ list: [run({ id: "r-ok" })] });
  const router = renderApp("/workflows?tab=live&project=p-api");
  expect(await screen.findByText("Nada em andamento")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ver as automações" }));
  await waitFor(() => expect(router.state.location.search).not.toHaveProperty("tab"));
});

test("agendados: o workflow que mudou pede reconfirmação com a versão nova", async () => {
  const changed = schedule({
    last_error: "o arquivo do workflow mudou desde que o agendamento foi confirmado; reconfirme para voltar a rodar",
    workflow_check: { current_hash: newHash, project_scope: true, needs_reconfirm: true, problem: null },
  });
  setupDaemon({ schedules: [changed] });
  const reconfirm = vi.spyOn(api, "reconfirmSchedule").mockResolvedValue(schedule());
  renderApp("/workflows?tab=scheduled&project=p-api");
  const row = within(await screen.findByRole("listitem", { name: "Revisão diária" }));
  expect(row.getByText("Precisa reconfirmar")).toBeTruthy();
  expect(screen.getByText(/1 agendamento parou porque o workflow mudou/)).toBeTruthy();
  expect((row.getByRole("button", { name: "Rodar Revisão diária agora" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(row.getByRole("button", { name: "Reconfirmar" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Reconfirmar Revisão diária?" }));
  expect(dialog.getByText("abababababab")).toBeTruthy();
  expect(dialog.getByText("cdcdcdcdcdcd")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Reconfirmar esta versão" }));
  await waitFor(() => expect(reconfirm).toHaveBeenCalledWith("s1", newHash));
});

test("agendados: rodar agora abre a execução nas Execuções", async () => {
  setupDaemon();
  const runNow = vi.spyOn(api, "runScheduleNow").mockResolvedValue(runs[0]);
  const router = renderApp("/workflows?tab=scheduled&project=p-api");
  const row = within(await screen.findByRole("listitem", { name: "Revisão diária" }));
  expect(row.getByText("Ligado")).toBeTruthy();
  expect(row.getByText("· alvo=main")).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Rodar Revisão diária agora" }));
  await waitFor(() => expect(runNow).toHaveBeenCalledWith("s1"));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "runs", run: "r-rodando" }));
});

test("agendados: o novo agendamento confirma a versão do workflow e leva as entradas fixas", async () => {
  setupDaemon({ schedules: [] });
  const create = vi.spyOn(api, "createSchedule").mockResolvedValue(schedule());
  renderApp("/workflows?tab=scheduled&project=p-api");
  expect(await screen.findByText("Nenhum workflow agendado")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Agendar um workflow" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Agendar um workflow" }));
  fireEvent.click(dialog.getByRole("combobox", { name: "Projeto" }));
  fireEvent.click(await screen.findByRole("option", { name: "api" }));
  fireEvent.click(dialog.getByRole("combobox", { name: "Workflow" }));
  fireEvent.click(await screen.findByRole("option", { name: "Revisar PR" }));
  expect(await dialog.findByText(/Salvar confirma Revisar PR na versão de agora \(abababababab\)/)).toBeTruthy();

  // Sem a entrada obrigatória não salva.
  fireEvent.click(dialog.getByRole("button", { name: "Salvar e confirmar" }));
  expect(create).not.toHaveBeenCalled();

  fireEvent.change(dialog.getByRole("textbox", { name: "Qual branch?" }), { target: { value: "develop" } });
  fireEvent.click(dialog.getByRole("button", { name: "Salvar e confirmar" }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][0]).toMatchObject({
    name: "Revisar PR",
    target: { kind: "workflow", project_id: "p-api", workflow: "revisar", inputs: { alvo: "develop" }, approved_hash: hash },
  });
});

test("histórico: agrupa por dia, filtra pelo tipo e abre a execução", async () => {
  const today = new Date().toISOString();
  setupDaemon({
    history: [
      { at: today, kind: "run_cancelled", workflow: "revisar", project: "p-api", run: "r-falhou", detail: "cancelada pelo usuário" },
      { at: today, kind: "approved", workflow: "revisar", project: "p-api", approval: "a1" },
      { at: today, kind: "confirm_redo", workflow: "publicar", project: "p-api", run: "r-espera", step: "ok", pending: 7, detail: "faltou o teste" },
    ],
  });
  const router = renderApp("/workflows?tab=history&project=p-api");
  const day = within(await screen.findByRole("region", { name: "Hoje" }));
  expect(day.getByText("3 acontecimentos")).toBeTruthy();
  expect(day.getByText("revisar foi cancelado")).toBeTruthy();
  expect(day.getByText("cancelada pelo usuário")).toBeTruthy();
  expect(day.getByText("publicar: pediu para refazer")).toBeTruthy();
  expect(api.workflowHistory).toHaveBeenCalledWith(expect.objectContaining({ project: "p-api", since: expect.any(String) }));

  fireEvent.click(screen.getByRole("combobox", { name: "Tipo" }));
  fireEvent.click(await screen.findByRole("option", { name: "Aprovações" }));
  await waitFor(() => expect(screen.queryByText("revisar foi cancelado")).toBeNull());
  expect(screen.getByText("revisar aprovado")).toBeTruthy();

  fireEvent.click(screen.getByRole("combobox", { name: "Tipo" }));
  fireEvent.click(await screen.findByRole("option", { name: "Tudo" }));
  const cancelled = await screen.findByRole("listitem", { name: "revisar foi cancelado" });
  fireEvent.click(within(cancelled).getByRole("button", { name: "Abrir a execução" }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "runs", run: "r-falhou" }));
});
