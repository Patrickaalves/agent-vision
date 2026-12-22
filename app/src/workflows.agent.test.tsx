import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, test, vi } from "vitest";
import { api, type Pending, type Project, type WorkflowDraft, type WorkflowEntry, type WorkflowRun, type WorkflowStepRun } from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const agent = createAgent();
const now = "2026-12-01T10:00:00Z";
const hash = `sha256:${"ab".repeat(32)}`;

const projects: Project[] = [{ id: "p-api", name: "api", path: "/src/api", created_at: now }];

const revisar: WorkflowEntry = {
  name: "revisar",
  scope: "project",
  title: "Revisar PR",
  description: "Lê o diff e corrige.",
  inputs: [
    { id: "alvo", prompt: "Qual branch?", type: "string", required: true },
    { id: "modo", type: "choice", required: false, default: "rapido", choices: ["rapido", "completo"] },
    { id: "testes", prompt: "Rodar os testes?", type: "bool", required: false },
  ],
  steps: 2,
  errors: [],
  approval: { state: "approved", hash },
};

const novo: WorkflowEntry = {
  name: "novo",
  scope: "project",
  inputs: [],
  steps: 1,
  errors: [],
  approval: { state: "needs_approval", hash },
};

const quebrado: WorkflowEntry = {
  ...novo,
  name: "quebrado",
  errors: [{ code: "unknown_field", severity: "error", message: "campo desconhecido `stepz`", fix: "Troque por `steps`.", path: "stepz", line: 3, col: 1 }],
};

const run: WorkflowRun = {
  id: "r1",
  workflow: "revisar",
  hash: "h",
  project: "p-api",
  inputs: { alvo: "main" },
  status: "waiting_human",
  started_at: now,
  finished_at: null,
  error: null,
  waited_secs: 0,
  waiting_since: now,
  resumed_from: null,
};

const step = (over: Partial<WorkflowStepRun>): WorkflowStepRun => ({
  run: "r1",
  step: "ler",
  status: "succeeded",
  task: null,
  output: null,
  output_json: null,
  output_hash: null,
  truncated: false,
  started_at: now,
  finished_at: now,
  error: null,
  attempt: 0,
  outputs: null,
  round: 0,
  feedback: null,
  pending: null,
  resumed_from: null,
  ...over,
});

const steps = [
  step({ step: "ler", task: "t-ler-0001", output: "o diff tem 3 arquivos" }),
  step({ step: "ok", status: "running", pending: "pend-1", finished_at: null }),
  step({ step: "corrigir", status: "pending", started_at: null, finished_at: null }),
];

const draft: WorkflowDraft = { name: "rascunho", scope: "project", title: "Rascunho novo", inputs: [], steps: 1, errors: [], exists: false };

function setupDaemon(library: WorkflowEntry[] = [revisar, novo, quebrado]) {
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
  vi.spyOn(api, "workflows").mockResolvedValue(library);
  vi.spyOn(api, "workflowDrafts").mockResolvedValue([draft]);
  vi.spyOn(api, "workflowRuns").mockResolvedValue([{ ...run, progress: { total: 3, done: 1, failed: 0, running: ["ok"] } }]);
  vi.spyOn(api, "workflowRun").mockResolvedValue({ run, steps });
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

test("biblioteca: o formulário sai das entradas e rodar abre a execução", async () => {
  setupDaemon();
  const start = vi.spyOn(api, "runWorkflow").mockResolvedValue({ status: "started", run: { ...run, status: "running" } });
  const router = renderApp("/workflows?project=p-api");
  const list = within(await screen.findByRole("list", { name: "Automações" }));
  expect(api.workflows).toHaveBeenCalledWith("p-api");
  const row = within(list.getByRole("listitem", { name: "Revisar PR" }));
  expect(row.getByText("· Aprovado")).toBeTruthy();
  expect(row.getByText("· 2 passos")).toBeTruthy();

  // O quebrado mostra o problema com a linha e não deixa pedir aprovação.
  const broken = within(list.getByRole("listitem", { name: "quebrado" }));
  expect(broken.getByText(/Linha 3:1/)).toBeTruthy();
  expect((broken.getByRole("button", { name: "Aprovar quebrado" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(row.getByRole("button", { name: "Rodar Revisar PR" }));
  const form = within(await screen.findByRole("form", { name: "Rodar Revisar PR" }));
  const submit = form.getByRole("button", { name: "Começar a execução" }) as HTMLButtonElement;
  expect(submit.disabled, "a branch é obrigatória").toBe(true);
  expect(form.getByText("Falta 1 entrada obrigatória")).toBeTruthy();
  fireEvent.change(form.getByRole("textbox", { name: "Qual branch?" }), { target: { value: "main" } });
  const toggled = await agent.act({ steps: [{ ref: "Rodar os testes?", action: "setChecked", args: [true] }] });
  expect(toggled.ok, toggled.error?.message).toBe(true);
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(start).toHaveBeenCalledWith("revisar", "p-api", { alvo: "main", modo: "rapido", testes: "true" }, []));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "runs", run: "r1", project: "p-api" }));
});

test("rodar sem aprovação mostra o resumo e o caminho para Aprovações", async () => {
  setupDaemon();
  vi.spyOn(api, "runWorkflow").mockResolvedValue({
    status: "needs_approval",
    approval: "a1",
    summary: { title: "Revisar PR", steps: [{ name: "ler", cli: "claude", autonomy: "read_only" }], clis: ["claude"], writes: [], secrets: [] },
  });
  renderApp("/workflows?project=p-api");
  const row = within(await screen.findByRole("listitem", { name: "Revisar PR" }));
  fireEvent.click(row.getByRole("button", { name: "Rodar Revisar PR" }));
  const form = within(await screen.findByRole("form", { name: "Rodar Revisar PR" }));
  fireEvent.change(form.getByRole("textbox", { name: "Qual branch?" }), { target: { value: "main" } });
  fireEvent.click(form.getByRole("button", { name: "Começar a execução" }));
  const alert = within(await form.findByRole("alert"));
  expect(alert.getByText(/precisa de aprovação antes de rodar/)).toBeTruthy();
  expect(alert.getByRole("button", { name: "Abrir Aprovações" })).toBeTruthy();
});

test("aprovar pede a aprovação e leva à tela Aprovações", async () => {
  setupDaemon();
  const request = vi.spyOn(api, "requestWorkflowApproval").mockResolvedValue({ state: "pending", approval: "a1", hash });
  const router = renderApp("/workflows?project=p-api");
  const row = within(await screen.findByRole("listitem", { name: "novo" }));
  expect(row.getByText("· Precisa de aprovação")).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Aprovar novo" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith("novo", "p-api"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/approvals"));
});

test("detalhe: passos com a tarefa e a decisão esperada; cancelar pede confirmação", async () => {
  setupDaemon();
  const cancel = vi.spyOn(api, "cancelWorkflowRun").mockResolvedValue({ ...run, status: "cancelled" });
  renderApp("/workflows?tab=runs&project=p-api&run=r1");
  const detail = within(await screen.findByRole("region", { name: "Execução de revisar" }));
  expect(detail.getByText(/Um passo espera a sua decisão/)).toBeTruthy();
  const timeline = within(await detail.findByRole("list", { name: "Passos" }));
  const ler = within(timeline.getByRole("listitem", { name: "ler" }));
  expect(ler.getByText("Concluído")).toBeTruthy();
  expect(ler.getByRole("link", { name: "Abrir a tarefa t-ler-00" }).getAttribute("href")).toContain("/tasks/t-ler-0001");
  expect(ler.getByText("o diff tem 3 arquivos")).toBeTruthy();
  const ok = within(timeline.getByRole("listitem", { name: "ok" }));
  expect(ok.getByText("Esperando a sua decisão")).toBeTruthy();
  expect(ok.getByRole("link", { name: "Responder em Decisões" }).getAttribute("href")).toContain("/decisions");
  expect(within(timeline.getByRole("listitem", { name: "corrigir" })).getByText("Pendente")).toBeTruthy();
  expect(detail.queryByRole("button", { name: /Retomar/ }), "rodando não se retoma").toBeNull();

  fireEvent.click(detail.getByRole("button", { name: "Cancelar a execução de revisar" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Cancelar a execução de revisar?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Deixar rodando" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(detail.getByRole("button", { name: "Cancelar a execução de revisar" }));
  const confirm = within(await screen.findByRole("alertdialog"));
  fireEvent.click(confirm.getByRole("button", { name: "Cancelar a execução" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith("r1"));
});

test("retomar a que falhou abre a execução nova", async () => {
  setupDaemon();
  const failed = { ...run, status: "failed" as const, error: "a tarefa do passo falhou", finished_at: now, waiting_since: null };
  vi.spyOn(api, "workflowRun").mockResolvedValue({ run: failed, steps: [steps[0]!] });
  const resume = vi.spyOn(api, "resumeWorkflowRun").mockResolvedValue({ status: "started", run: { ...run, id: "r2", resumed_from: "r1" } });
  const router = renderApp("/workflows?tab=runs&run=r1");
  const detail = within(await screen.findByRole("region", { name: "Execução de revisar" }));
  expect(detail.getByText("a tarefa do passo falhou")).toBeTruthy();
  fireEvent.click(detail.getByRole("button", { name: "Retomar a execução de revisar" }));
  await waitFor(() => expect(resume).toHaveBeenCalledWith("r1"));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "runs", run: "r2" }));
});

test("rascunhos: adotar pede confirmação com o efeito", async () => {
  setupDaemon();
  const adopt = vi.spyOn(api, "adoptWorkflowDraft").mockResolvedValue({});
  renderApp("/workflows?tab=drafts&project=p-api");
  const row = within(await screen.findByRole("listitem", { name: "Rascunho novo" }));
  fireEvent.click(row.getByRole("button", { name: "Adotar Rascunho novo" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Adotar Rascunho novo?" }));
  expect(dialog.getByText(/continua pedindo a sua aprovação/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Adotar o rascunho" }));
  await waitFor(() => expect(adopt).toHaveBeenCalledWith("rascunho", "project", "p-api"));
});

test("detalhe: a decisão que o passo espera é respondida ali mesmo", async () => {
  setupDaemon();
  const pending: Pending = {
    seq: 7, id: "pend-1", project_id: null, task_id: "r1", kind: "question", state: "open", title: "Seguir com a correção?", context: "O diff tem 3 arquivos",
    options: [{ label: "Seguir", detail: null, recommended: false }, { label: "Parar", detail: null, recommended: false }], recommendation_reason: null,
    allow_other: false, attachments: [], due_at: null, dedupe_key: null, replaces: null, group: null, answer: null, followed_recommendation: null,
    answer_history: [], warnings: [], cancelled: null, delivery: null, read_at: null, created_at: "2026-12-17T10:00:00Z", updated_at: "2026-12-17T10:00:00Z",
  };
  vi.spyOn(api, "pendingList").mockResolvedValue([pending]);
  const answer = vi.spyOn(api, "answerPending").mockResolvedValue({ ...pending, state: "answered" });
  renderApp("/workflows?tab=runs&project=p-api&run=r1");
  const detail = within(await screen.findByRole("region", { name: "Execução de revisar" }));
  expect(await detail.findByText("Seguir com a correção?")).toBeTruthy();
  fireEvent.click(detail.getByRole("radio", { name: "A · Seguir" }));
  fireEvent.click(detail.getByRole("button", { name: "Enviar escolha" }));
  fireEvent.click(await screen.findByRole("button", { name: "Enviar resposta" }));
  await waitFor(() => expect(answer).toHaveBeenCalledWith("pend-1", expect.objectContaining({ option: "A" })));
});
