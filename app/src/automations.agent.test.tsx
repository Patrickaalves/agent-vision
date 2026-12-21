// As Automações (ADR 0051): bots, workflows e Dify numa lista, as execuções de todos e o gatilho que junta bot e workflow.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import {
  api, type Bot, type BotSummary, type DifyStatus, type Project, type Task, type WorkflowEntry, type WorkflowRunItem,
} from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults, taskDefaults } from "@/test/fixtures";

const at = "2026-12-01T10:00:00Z";
const hash = `sha256:${"ab".repeat(32)}`;
const projects: Project[] = [
  { id: "p-api", name: "api", path: "/src/api", created_at: at },
  { id: "p-docs", name: "docs", path: "/src/docs", created_at: at },
];
const workflow = (over: Partial<WorkflowEntry>): WorkflowEntry => ({
  name: "investigar", scope: "project", project: "p-api", title: "Investigar falha", description: "Lê o erro e sugere a correção",
  inputs: [{ id: "tarefa", prompt: "Qual tarefa?", type: "string", required: true }], steps: 2, errors: [], approval: { state: "approved", hash }, ...over,
});
const bot = {
  id: "b1", name: "Plantonista", description: "Cuida das falhas", instructions: "", paused: false, links: [], link_ids: [], home_project: "p-api",
  avatar: null, preset_id: null, created_at: at, updated_at: at,
  triggers: [{
    id: "g1", event: "task_failed", enabled: true, action: "run_workflow", prompt: "",
    workflow: { project_id: "p-api", workflow: "investigar", inputs: { tarefa: "{{task.id}}" }, approved_hash: hash },
  }],
} as unknown as Bot;
const run: WorkflowRunItem = {
  id: "r1", workflow: "investigar", hash: "h", project: "p-api", inputs: {}, status: "running", started_at: at, finished_at: null, error: null,
  waited_secs: 0, waiting_since: null, resumed_from: null, origin: "bot", progress: { total: 2, done: 1, failed: 0, running: ["corrigir"] },
};
const task = {
  ...taskDefaults, id: "t1", title: "Resumo da noite", prompt: "Resuma", cwd: "/src/docs", agent: "claude_code", status: "completed",
  created_at: "2026-12-01T09:00:00Z", started_at: "2026-12-01T09:00:00Z", finished_at: "2026-12-01T09:02:00Z",
  meta: { "bot.id": "b1", "bot.source": "schedule", "schedule.id": "s1" },
} as unknown as Task;

function open(path: string, { ready = true } = {}) {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  for (const name of ["tasks", "presets", "jobs", "agents", "approvals", "plugins", "schedules", "links", "botRequests", "botEvents", "workflowTemplates", "workflowDrafts"] as const) {
    vi.spyOn(api, name).mockResolvedValue([] as never);
  }
  vi.spyOn(api, "projects").mockResolvedValue(projects);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "bots").mockResolvedValue([bot]);
  vi.spyOn(api, "bot").mockResolvedValue(bot);
  vi.spyOn(api, "botRuns").mockResolvedValue([]);
  vi.spyOn(api, "botSummaries").mockResolvedValue([{ bot, running: 0, pending: 0, last_run: null, next_schedule: null, recent: [] } as unknown as BotSummary]);
  const entries = [workflow({}), workflow({ name: "geral", title: "Geral", scope: "global", project: undefined, description: undefined, inputs: [] })];
  vi.spyOn(api, "allWorkflows").mockResolvedValue(entries);
  vi.spyOn(api, "workflows").mockResolvedValue(entries);
  vi.spyOn(api, "allWorkflowDrafts").mockResolvedValue([{ ...workflow({ name: "rascunho", title: "Rascunho novo", project: "p-docs" }), exists: false }]);
  vi.spyOn(api, "workflowRuns").mockResolvedValue([run]);
  vi.spyOn(api, "workflowRun").mockResolvedValue({ run, steps: [] });
  vi.spyOn(api, "automationTasks").mockResolvedValue([task]);
  vi.spyOn(api, "difyStatus").mockResolvedValue({ ready } as DifyStatus);
  vi.spyOn(api, "difyApps").mockResolvedValue({
    apps: [{ id: "d1", name: "Resumidor", mode: "chat", description: "Resume textos", has_key: true, used_by: [] }], from_console: true, notes: [],
  } as unknown as Awaited<ReturnType<typeof api.difyApps>>);
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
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

const names = () => within(screen.getByRole("list", { name: "Automações" })).getAllByRole("listitem").map((li) => li.getAttribute("aria-label")).filter(Boolean);

test("bots, workflows e apps do Dify numa lista só, com a busca e o tipo na URL", async () => {
  const router = open("/automations");
  await screen.findByRole("listitem", { name: "Plantonista" });
  await screen.findByRole("listitem", { name: "Resumidor" });
  await screen.findByRole("listitem", { name: "Investigar falha" });
  expect(names()).toEqual(["Plantonista", "Geral", "Investigar falha", "Resumidor"]);
  // O workflow diz em que projeto está, que bot o roda e a última execução.
  const card = within(screen.getByRole("listitem", { name: "Investigar falha" }));
  expect(card.getByText("api")).toBeTruthy();
  expect(card.getByText("Plantonista: tarefa que falhou")).toBeTruthy();
  expect(card.getByRole("button", { name: "Abrir a última execução de Investigar falha" })).toBeTruthy();
  expect(screen.getByRole("list", { name: "Rascunhos para adotar" }).textContent).toContain("Rascunho novo");

  fireEvent.change(screen.getByRole("textbox", { name: "Buscar por nome ou descrição" }), { target: { value: "correcao" } });
  await waitFor(() => expect(names()).toEqual(["Investigar falha"]));
  fireEvent.change(screen.getByRole("textbox", { name: "Buscar por nome ou descrição" }), { target: { value: "" } });
  fireEvent.click(within(screen.getByRole("group", { name: "Tipo" })).getByRole("button", { name: /^Dify/ }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ type: "dify" }));
  await waitFor(() => expect(names()).toEqual(["Resumidor"]));
});

test("uma fonte fora do ar avisa e não esconde as outras; sem Dify, o tipo dele convida a ligar", async () => {
  open("/automations", { ready: false });
  vi.mocked(api.allWorkflows).mockRejectedValue(new Error("pasta ilegível"));
  expect(await screen.findByText("Não deu para ler: pasta ilegível")).toBeTruthy();
  expect(await screen.findByRole("listitem", { name: "Plantonista" })).toBeTruthy();
  fireEvent.click(within(screen.getByRole("group", { name: "Tipo" })).getByRole("button", { name: /^Dify/ }));
  expect(await screen.findByRole("link", { name: "Ligar o Dify" })).toBeTruthy();
  expect(api.difyApps).not.toHaveBeenCalled();
});

test("Nova automação começa pelo que a pessoa quer e leva ao assistente certo", async () => {
  open("/automations");
  fireEvent.click(await screen.findByRole("button", { name: "Nova automação" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Nova automação" }));
  expect(dialog.getAllByRole("listitem")).toHaveLength(6);
  fireEvent.click(dialog.getByRole("button", { name: /^Alguém que reage sozinho/ }));
  expect(await screen.findByRole("dialog", { name: "Novo bot" })).toBeTruthy();
});

test("rodar um workflow global pergunta em qual projeto", async () => {
  const router = open("/automations?type=workflow");
  const start = vi.spyOn(api, "runWorkflow").mockResolvedValue({ status: "started", run });
  fireEvent.click(await screen.findByRole("button", { name: "Rodar Geral" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Rodar Geral" }));
  expect(dialog.queryByRole("button", { name: "Começar a execução" })).toBeNull();
  fireEvent.click(dialog.getByRole("combobox", { name: "Rodar em qual projeto?" }));
  fireEvent.click(await screen.findByRole("option", { name: "docs" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Começar a execução" }));
  await waitFor(() => expect(start).toHaveBeenCalledWith("geral", "p-docs", {}));
  await waitFor(() => expect(router.state.location.pathname).toBe("/automations/runs"));
  expect(router.state.location.search).toMatchObject({ tab: "runs", run: "r1" });
});

test("execuções juntam workflows e tarefas de bots; a tarefa abre na tela dela", async () => {
  const router = open("/automations/runs");
  const list = () => within(screen.getByRole("list", { name: "Execuções" }));
  await screen.findByRole("button", { name: "Abrir a tarefa Resumo da noite" });
  expect(await screen.findByRole("button", { name: /investigar/ })).toBeTruthy();
  expect(list().getByText("· Gatilho de um bot")).toBeTruthy();
  fireEvent.click(screen.getByRole("combobox", { name: "O que rodou" }));
  fireEvent.click(await screen.findByRole("option", { name: "Bots" }));
  await waitFor(() => expect(list().getAllByRole("listitem")).toHaveLength(1));
  fireEvent.click(list().getByRole("button", { name: "Abrir a tarefa Resumo da noite" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/tasks/t1"));
});

test("as rotas antigas levam ao lugar novo", async () => {
  const router = open("/workflows?tab=history&project=p-api");
  const at = async (pathname: string, search: object) => {
    await waitFor(() => expect(router.state.location.pathname).toBe(pathname));
    expect(router.state.location.search).toEqual(search);
  };
  await at("/automations/runs", { tab: "history", project: "p-api" });
  await router.navigate({ to: "/workflows", search: { tab: "scheduled" } });
  await at("/schedules", {});
  await router.navigate({ to: "/bots" });
  await at("/automations", { type: "bot" });
  await router.navigate({ to: "/cases" });
  await at("/board", { view: "cases" });
});

test("no assistente, o gatilho roda um workflow com a versão confirmada e os dados do evento", async () => {
  open("/bots/b1");
  const save = vi.spyOn(api, "updateBot").mockImplementation(async (_id, input) => ({ ...bot, ...input }) as Bot);
  fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
  const wizard = within(await screen.findByRole("dialog", { name: /Plantonista/ }));
  fireEvent.click(wizard.getByRole("button", { name: /Gatilhos/ }));
  const trigger = within(await wizard.findByRole("listitem", { name: "Gatilho 1" }));
  expect(await trigger.findByText(/Salvar confirma a versão abababababab/)).toBeTruthy();
  const input = trigger.getByRole("textbox", { name: "Qual tarefa?" }) as HTMLInputElement;
  expect(input.value).toBe("{{task.id}}");
  fireEvent.change(input, { target: { value: "tarefa {{task.id}}" } });
  fireEvent.click(wizard.getByRole("button", { name: /Revisão/ }));
  expect(await wizard.findByText(/o bot Plantonista roda o workflow investigar/)).toBeTruthy();
  fireEvent.click(wizard.getByRole("button", { name: /^Salvar/ }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0]![1].triggers![0]).toMatchObject({
    action: "run_workflow", workflow: { project_id: "p-api", workflow: "investigar", inputs: { tarefa: "tarefa {{task.id}}" }, approved_hash: hash },
  });
});

test("a tela do bot mostra os workflows que os gatilhos dele abriram", async () => {
  open("/bots/b1?tab=runs");
  const list = within(await screen.findByRole("list", { name: "Workflows abertos por este bot" }));
  expect(list.getByRole("link", { name: /investigar/ }).getAttribute("href")).toBe("/automations/runs?tab=runs&run=r1");
  expect(api.workflowRuns).toHaveBeenCalledWith({ bot: "b1", limit: 20 });
});
