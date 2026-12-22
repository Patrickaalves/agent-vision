import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { ApiError, api, type CaseBoard, type CaseView, type Pending, type Task, type TaskEvent } from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults, taskDefaults } from "@/test/fixtures";

const now = new Date().toISOString();
const extras = { prompt: "", preset_id: null, skills: [], workflows: [], dify: [] };
const settings: CaseBoard["settings"] = {
  root: "/casos", memory: true, memory_project: "",
  kinds: [{ id: "case", name: "Chamado", stages: [], form: { items: true, goal: "", goal_hint: "", fields: [] } }, {
    id: "adr", name: "ADR", stages: ["analysis"],
    form: { items: false, goal: "Decisão a tomar", goal_hint: "", fields: [{ id: "options", name: "Opções", hint: "Uma por linha" }, { id: "criteria", name: "Critérios", hint: "" }] },
  }],
  stages: [
    { id: "analysis", name: "Análise", description: "Entender", folder: "1-analise", steps: [{ id: "read", title: "Ler o chamado", file: "", kinds: [] }, { id: "summary", title: "Escrever o resumo", file: "resumo.md", kinds: [] }], ...extras, prompt: "Analise {title} ({items}) em {folder}/resumo.md" },
    { id: "deploy", name: "Deploy", description: "", folder: "", steps: [], ...extras },
  ],
};
const item: CaseView = {
  id: "c1", title: "Erro ao salvar", links: [{ provider: null, id: "123", url: "" }], path: "/casos/123", stage: "analysis",
  checked: [], waiting: { who: "you", note: "aprovar", since: now }, moves: [{ from: "", to: "analysis", at: now }],
  kind: "case", goal: "", details: [], project_id: null, runs: [], memory: null, services: [],
  created_at: now, updated_at: now, folder_missing: false,
  stages: [
    { id: "analysis", name: "Análise", description: "Entender", folder: "1-analise", steps: [
      { id: "read", title: "Ler o chamado", done: false, by_file: null },
      { id: "summary", title: "Escrever o resumo", done: true, by_file: "1-analise/resumo.md" },
    ] },
    { id: "deploy", name: "Deploy", description: "", folder: "", steps: [] },
  ],
};

beforeEach(() => {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  for (const name of ["tasks", "projects", "presets", "jobs", "agents", "bots", "botSummaries", "schedules"] as const) {
    vi.spyOn(api, name).mockResolvedValue([] as never);
  }
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "cases").mockResolvedValue({ settings, cases: [item] });
  vi.spyOn(api, "caseContext").mockResolvedValue("Causa: timeout");
  vi.spyOn(api, "workflows").mockResolvedValue([]);
  vi.spyOn(api, "workflowTemplates").mockResolvedValue([]);
  vi.spyOn(api, "workflowRuns").mockResolvedValue([]);
  vi.spyOn(api, "difyStatus").mockRejectedValue(new Error("sem Dify"));
  vi.spyOn(api, "caseFiles").mockResolvedValue(["1-analise/resumo.md", "nota.txt"]);
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

test("o quadro mostra o chamado na etapa dele e abre o detalhe", async () => {
  const router = open("/cases");
  const card = await screen.findByRole("link", { name: "Erro ao salvar" });
  expect(card.closest("section")!.getAttribute("aria-label")).toBe("Análise");
  expect(screen.getByText(/Esperando você: aprovar/)).toBeTruthy();
  expect(screen.getByText(/1 de 2 passos/)).toBeTruthy();
  fireEvent.click(card);
  await waitFor(() => expect(router.state.location.pathname).toBe("/cases/c1"));
});

test("trazer um chamado monta a pasta com os números e grava na primeira etapa", async () => {
  const create = vi.spyOn(api, "createCase").mockResolvedValue(item);
  open("/cases");
  fireEvent.click(await screen.findByRole("button", { name: "Novo chamado" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Números ou links (opcional)"), { target: { value: "12, AB#34" } });
  fireEvent.change(dialog.getByLabelText("Título"), { target: { value: "Tela em branco" } });
  fireEvent.click(dialog.getByRole("button", { name: "Criar" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({
    title: "Tela em branco", folder: "12_34", stage: "analysis", kind: "case", goal: "", details: [], project_id: null,
    links: [{ provider: null, id: "12", url: "" }, { provider: null, id: "34", url: "" }],
  }));
});

test("importar deixa desmarcada a pasta que não foi reconhecida", async () => {
  vi.spyOn(api, "caseCandidates").mockResolvedValue([
    { folder: "77", title: "Com resumo", links: [], found: ["1-analise/resumo.md"], stage: "analysis", kind: "case" },
    { folder: "88", title: "88", links: [], found: [], stage: null, kind: "adr" },
  ]);
  const run = vi.spyOn(api, "importCases").mockResolvedValue([item]);
  open("/cases");
  fireEvent.click(await screen.findByRole("button", { name: "Importar pasta" }));
  fireEvent.click(await screen.findByRole("button", { name: "Importar 1 chamado" }));
  await waitFor(() => expect(run).toHaveBeenCalledWith([{ folder: "77", stage: "analysis", kind: "case" }]));
});

/** O painel do chamado (dados, etapas, ações, passos) começa fechado; a barra das etapas o abre. */
async function openPanel() {
  const bar = await screen.findByRole("button", { name: /Mostrar ou ocultar o painel do chamado/ });
  if (bar.getAttribute("aria-expanded") !== "true") fireEvent.click(bar);
}

test("avançar com passo em aberto mostra o que falta e só segue confirmado", async () => {
  const move = vi.spyOn(api, "moveCase").mockRejectedValueOnce(new ApiError("Análise: Ler o chamado", 409, "case_incomplete")).mockResolvedValue({ ...item, stage: "deploy" });
  open("/cases/c1");
  await openPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Ir para Deploy" }));
  expect(await screen.findByText("Análise: Ler o chamado")).toBeTruthy();
  expect(move).toHaveBeenLastCalledWith("c1", "deploy", false);
  fireEvent.click(screen.getByRole("button", { name: "Mover mesmo assim" }));
  await waitFor(() => expect(move).toHaveBeenLastCalledWith("c1", "deploy", true));
});

test("passo à mão pode ser marcado; o cumprido por arquivo não", async () => {
  const check = vi.spyOn(api, "checkCaseStep").mockResolvedValue(item);
  open("/cases/c1");
  await openPanel();
  const [manual, byFile] = within(await screen.findByRole("region", { name: "Passos" })).getAllByRole("checkbox");
  expect(byFile!.getAttribute("aria-disabled") === "true" || (byFile as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(manual!);
  await waitFor(() => expect(check).toHaveBeenCalledWith("c1", "analysis", "read", true));
});

test("uma ADR pergunta o que é dela, esconde os itens e usa o título como pasta", async () => {
  const create = vi.spyOn(api, "createCase").mockResolvedValue(item);
  open("/cases");
  fireEvent.click(await screen.findByRole("button", { name: "Novo chamado" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("combobox", { name: "Tipo" }));
  fireEvent.click(await screen.findByRole("option", { name: "ADR" }));
  fireEvent.change(dialog.getByLabelText("Título"), { target: { value: "Cache na sessão" } });
  expect(dialog.queryByLabelText("Números ou links (opcional)")).toBeNull();
  fireEvent.input(dialog.getByLabelText("Decisão a tomar"), { target: { value: "Qual cache usar" } });
  fireEvent.input(dialog.getByLabelText("Opções"), { target: { value: "Redis" } });
  fireEvent.click(dialog.getByRole("button", { name: "Criar" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({
    title: "Cache na sessão", folder: "cache-na-sessao", stage: "analysis", kind: "adr", goal: "Qual cache usar", details: [{ id: "options", name: "Opções", text: "Redis" }], project_id: null, links: [],
  }));
});

test("o item já digitado continua no formulário ao trocar o tipo, e o botão abre o campo", async () => {
  open("/cases");
  fireEvent.click(await screen.findByRole("button", { name: "Novo chamado" }));
  const dialog = within(await screen.findByRole("dialog"));
  const pick = async (name: string) => {
    fireEvent.click(dialog.getByRole("combobox", { name: "Tipo" }));
    fireEvent.click(await screen.findByRole("option", { name }));
  };
  await pick("ADR");
  fireEvent.click(dialog.getByRole("button", { name: "Ligar a um item da fonte" }));
  fireEvent.change(dialog.getByLabelText("Números ou links (opcional)"), { target: { value: "12" } });
  await pick("Chamado");
  expect(dialog.queryByLabelText("Opções")).toBeNull();
  await pick("ADR");
  expect((dialog.getByLabelText("Números ou links (opcional)") as HTMLInputElement).value).toBe("12");
});

test("editar guarda a resposta de um campo que a configuração não tem mais", async () => {
  const old = { id: "gone", name: "Prazo", text: "Sexta" };
  vi.spyOn(api, "cases").mockResolvedValue({ settings, cases: [{ ...item, kind: "adr", details: [old] }] });
  const edit = vi.spyOn(api, "editCase").mockResolvedValue(item);
  open("/cases/c1");
  await openPanel();
  expect(await screen.findByText("Sexta")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Mais ações do chamado" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Editar" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.input(dialog.getByLabelText("Opções"), { target: { value: "Redis" } });
  fireEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(edit).toHaveBeenCalledWith("c1", expect.objectContaining({ details: [{ id: "options", name: "Opções", text: "Redis" }, old] })));
});

test("a conversa da etapa nasce com o pedido pronto, na pasta do chamado", async () => {
  vi.spyOn(api, "agents").mockResolvedValue([{ kind: "claude_code", available: true }] as never);
  const chat = vi.spyOn(api, "openCaseChat").mockRejectedValue(new Error("parou aqui"));
  open("/cases/c1");
  const form = within(await screen.findByRole("form", { name: "Novo chat" }));
  await waitFor(() => expect((form.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Analise Erro ao salvar (#123) em /casos/123/1-analise/resumo.md"));
  const send = form.getByRole("button", { name: "Enviar" });
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(send);
  await waitFor(() => expect(chat).toHaveBeenCalledWith("c1", expect.objectContaining({ stage: "analysis", cwd: "/casos/123", agent: "claude_code" })));
});

test("usar um workflow pronto cria a cópia do usuário e o fixa na etapa", async () => {
  vi.spyOn(api, "workflowTemplates").mockResolvedValue([
    { id: "chamado-analise", steps: 1, kinds: ["agent"], agents: [], source: "", case_stage: "analysis", case_kinds: ["case"] },
    { id: "chamado-deploy", steps: 1, kinds: ["agent"], agents: [], source: "", case_stage: "deploy", case_kinds: [] },
  ]);
  const create = vi.spyOn(api, "createWorkflow").mockResolvedValue({} as never);
  const save = vi.spyOn(api, "saveCaseSettings").mockResolvedValue(settings);
  open("/cases/c1");
  fireEvent.click(await screen.findByRole("tab", { name: "Automação" }));
  const use = await screen.findByRole("button", { name: "Usar Analisar com contraprova" });
  expect(screen.queryByRole("button", { name: "Usar Preparar o deploy" })).toBeNull();
  await waitFor(() => expect((use as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(use);
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(create).toHaveBeenCalledWith({ name: "chamado-analise", scope: "global", project: null, template: "chamado-analise" });
  expect(save.mock.calls[0]![0].stages.map((s) => s.workflows)).toEqual([["chamado-analise"], []]);
});

test("rodar um workflow do chamado preenche as entradas e registra a execução", async () => {
  const pinned = { ...settings, stages: settings.stages.map((s) => ({ ...s, workflows: s.id === "analysis" ? ["meu"] : [] })) };
  vi.spyOn(api, "cases").mockResolvedValue({ settings: pinned, cases: [{ ...item, project_id: "p1" }] });
  vi.spyOn(api, "projects").mockResolvedValue([{ id: "p1", name: "Projeto", path: "/p" }] as never);
  vi.spyOn(api, "workflows").mockResolvedValue([{
    name: "meu", title: "Meu fluxo", scope: "global", steps: 1, errors: [], approval: { state: "approved", hash: "x" },
    inputs: [{ id: "titulo", type: "string", required: true }, { id: "contexto", type: "text", required: false }],
    summary: { title: "Meu fluxo", steps: [{ name: "a", cli: "claude_code", autonomy: "edit" }, { name: "b", cli: "omp", autonomy: "full" }], clis: [], max_autonomy: "full", writes: [], secrets: [] },
  }]);
  const run = vi.spyOn(api, "runWorkflow").mockResolvedValue({ status: "started", run: { id: "r1" } } as never);
  const add = vi.spyOn(api, "addCaseRun").mockResolvedValue(item);
  open("/cases/c1");
  fireEvent.click(await screen.findByRole("tab", { name: "Automação" }));
  const region = within(await screen.findByRole("region", { name: "Workflows" }));
  // Os passos aparecem com a CLI e a autonomia, antes de rodar.
  const steps = within(await region.findByRole("list", { name: "Passos de Meu fluxo" }));
  expect(steps.getByText("Oh My Pi")).toBeTruthy();
  expect(steps.getByText("Total")).toBeTruthy();
  const start = await region.findByRole("button", { name: "Rodar" });
  await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(start);
  const form = within(await screen.findByRole("form", { name: /Meu fluxo/ }));
  expect(form.getByRole("button", { name: "Anexar arquivo" })).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Começar a execução" }));
  await waitFor(() => expect(run).toHaveBeenCalledWith("meu", "p1", { titulo: "Erro ao salvar", contexto: "Causa: timeout" }, []));
  await waitFor(() => expect(add).toHaveBeenCalledWith("c1", { kind: "workflow", stage: "analysis", target: "r1", title: "Meu fluxo", output: null }));
});

test("a conversa do chamado mostra o pedido de workflow acima da autonomia e roda só com o clique", async () => {
  const chat: Task = {
    ...taskDefaults, id: "t1", agent: "claude_code", prompt: "Veja", cwd: "/casos/123", autonomy: "edit", status: "completed",
    created_at: now, started_at: now, finished_at: now, exit_code: 0, session_id: null, cost_usd: null, summary: null,
    retry_of: null, turns: 1,
  } as Task;
  vi.spyOn(api, "cases").mockResolvedValue({ settings, cases: [{ ...item, project_id: "p1", runs: [{ kind: "chat", stage: "analysis", target: "t1", title: "Conversa", at: now, output: null }] }] });
  vi.spyOn(api, "task").mockResolvedValue(chat);
  vi.spyOn(api, "events").mockResolvedValue([]);
  vi.spyOn(api, "workflows").mockResolvedValue([{
    name: "corrigir", title: "Corrigir", scope: "global", steps: 2, errors: [], approval: { state: "approved", hash: "h" },
    inputs: [{ id: "alvo", type: "string", required: true }],
  }]);
  const summary = { steps: [{ name: "analisar", cli: "claude_code", autonomy: "read_only" }, { name: "codigo", cli: "omp", autonomy: "full" }], clis: [], max_autonomy: "full", writes: [], secrets: [] };
  const reference = JSON.stringify({ project: "p1", name: "corrigir", hash: "h", inputs: { alvo: "o menu" }, attachments: [], storage: "s", ceiling: "edit", wanted: "full", summary });
  const request = {
    seq: 7, id: "pd1", task_id: "t1", state: "open", kind: "question", title: "Rodar o workflow «Corrigir»", context: "", options: [],
    action: { kind: "workflow_run", reference, on: "A" },
  } as unknown as Pending;
  vi.spyOn(api, "pendingList").mockResolvedValue([request]);
  const answered = { ...request, state: "answered", action: { ...request.action!, result: { done: true, text: "começou", at: now } } } as Pending;
  const answer = vi.spyOn(api, "answerPending").mockResolvedValue(answered);
  const adjust = vi.spyOn(api, "runWorkflowRequest").mockResolvedValue(answered);
  open("/cases/c1");
  fireEvent.click(await screen.findByRole("tab", { name: "Conversa" }));
  const card = within(await screen.findByRole("article", { name: "Pedido para rodar Corrigir" }));
  expect(card.getByText(/Esta conversa vai até «Pode editar»; o workflow pede «Total»/)).toBeTruthy();
  expect(card.getByText("o menu")).toBeTruthy();

  fireEvent.click(card.getByRole("button", { name: "Ajustar entradas" }));
  const form = within(await screen.findByRole("form", { name: /Corrigir/ }));
  const field = form.getByRole("textbox") as HTMLInputElement;
  expect(field.value).toBe("o menu");
  fireEvent.change(field, { target: { value: "o menu lateral" } });
  fireEvent.click(form.getByRole("button", { name: "Rodar" }));
  await waitFor(() => expect(adjust).toHaveBeenCalledWith("pd1", { alvo: "o menu lateral" }, []));

  fireEvent.click(card.getAllByRole("button", { name: "Rodar" })[0]!);
  await waitFor(() => expect(answer).toHaveBeenCalledWith("pd1", { form: "option", option: "A", text: null }));
});

test("a execução que a conversa pediu aparece acima dela, aberta enquanto roda", async () => {
  const chat = { ...taskDefaults, id: "t1", agent: "claude_code", prompt: "Veja", cwd: "/casos/123", autonomy: "edit", status: "completed",
    created_at: now, started_at: now, finished_at: now, exit_code: 0, session_id: null, cost_usd: null, summary: null, retry_of: null, turns: 1 } as Task;
  vi.spyOn(api, "cases").mockResolvedValue({ settings, cases: [{ ...item, project_id: "p1", runs: [{ kind: "chat", stage: "analysis", target: "t1", title: "Conversa", at: now, output: null }] }] });
  vi.spyOn(api, "task").mockResolvedValue(chat);
  vi.spyOn(api, "events").mockResolvedValue([]);
  vi.spyOn(api, "pendingList").mockResolvedValue([]);
  const run = { id: "r1", workflow: "corrigir", hash: "h", project: "p1", inputs: {}, status: "running", started_at: now, finished_at: null,
    error: null, waited_secs: 0, waiting_since: null, resumed_from: null, task: "t1" };
  const runs = vi.spyOn(api, "workflowRuns").mockResolvedValue([{ ...run, progress: { total: 2, done: 1, failed: 0, running: 1 } }] as never);
  vi.spyOn(api, "workflowRun").mockResolvedValue({ run, steps: [
    { run: "r1", step: "analisar", status: "succeeded", task: "s1", output: "plano", output_json: null, output_hash: null, truncated: false,
      started_at: now, finished_at: now, error: null, attempt: 0, outputs: null, round: 0, feedback: null, pending: null, resumed_from: null },
    { run: "r1", step: "codigo", status: "running", task: "s2", output: null, output_json: null, output_hash: null, truncated: false,
      started_at: now, finished_at: null, error: null, attempt: 0, outputs: null, round: 0, feedback: null, pending: null, resumed_from: null },
  ] } as never);
  open("/cases/c1");
  fireEvent.click(await screen.findByRole("tab", { name: "Conversa" }));
  const region = within(await screen.findByRole("region", { name: "Workflows que esta conversa rodou" }));
  expect(await region.findByRole("list", { name: /Linha do tempo|Passos/ })).toBeTruthy();
  expect(region.getAllByText("codigo").length).toBeGreaterThan(0);
  expect(runs).toHaveBeenCalledWith({ task: "t1", limit: 3 });
});

test("o pedido de permissão do passo `ask` aparece no cartão da execução", async () => {
  const base = { ...taskDefaults, agent: "claude_code", cwd: "/casos/123", created_at: now, started_at: now, finished_at: null, exit_code: null,
    session_id: "s", cost_usd: null, summary: null, retry_of: null, turns: 1 };
  const chat = { ...base, id: "t1", prompt: "Veja", autonomy: "edit", status: "completed" } as Task;
  const step = { ...base, id: "s2", prompt: "faça", autonomy: "ask", status: "running", waiting: "permission" } as Task;
  vi.spyOn(api, "cases").mockResolvedValue({ settings, cases: [{ ...item, project_id: "p1", runs: [{ kind: "chat", stage: "analysis", target: "t1", title: "Conversa", at: now, output: null }] }] });
  vi.spyOn(api, "task").mockImplementation(async (id) => (id === "s2" ? step : chat));
  vi.spyOn(api, "events").mockImplementation(async (id) => (id === "s2" ? [
    { type: "user_message", text: "faça" },
    { type: "tool_call", id: "c1", name: "Bash", input: { command: "gh pr create" } },
    { type: "permission_request", request_id: "r1", tool: "Bash", input: { command: "gh pr create" }, tool_use_id: "c1", suggestions: [] },
  ].map((e, i) => ({ ...e, task_id: "s2", seq: i + 1, ts: now }) as TaskEvent) : []));
  vi.spyOn(api, "pendingList").mockResolvedValue([]);
  const run = { id: "r1", workflow: "corrigir", hash: "h", project: "p1", inputs: {}, status: "running", started_at: now, finished_at: null,
    error: null, waited_secs: 0, waiting_since: null, resumed_from: null, task: "t1" };
  vi.spyOn(api, "workflowRuns").mockResolvedValue([{ ...run, progress: { total: 1, done: 0, failed: 0, running: 1 } }] as never);
  vi.spyOn(api, "workflowRun").mockResolvedValue({ run, steps: [
    { run: "r1", step: "codigo", status: "running", task: "s2", output: null, output_json: null, output_hash: null, truncated: false,
      started_at: now, finished_at: null, error: null, attempt: 0, outputs: null, round: 0, feedback: null, pending: null, resumed_from: null },
  ] } as never);
  const answer = vi.spyOn(api, "answerPermission").mockResolvedValue(undefined);
  open("/cases/c1");
  fireEvent.click(await screen.findByRole("tab", { name: "Conversa" }));
  const region = within(await screen.findByRole("region", { name: "Workflows que esta conversa rodou" }));
  const card = within(await region.findByRole("region", { name: "O agent quer usar Bash" }));
  fireEvent.click(card.getByRole("button", { name: "Permitir uma vez" }));
  await waitFor(() => expect(answer).toHaveBeenCalled());
  expect(answer.mock.calls[0]![0]).toBe("s2");
});

test("a saída de um app do Dify fica guardada no chamado", async () => {
  const pinned = { ...settings, stages: settings.stages.map((s) => ({ ...s, dify: s.id === "analysis" ? [{ id: "app1", name: "Resumidor" }] : [] })) };
  vi.spyOn(api, "cases").mockResolvedValue({ settings: pinned, cases: [item] });
  vi.spyOn(api, "difyStatus").mockResolvedValue({ ready: true, apps: [], secrets: [] } as never);
  vi.spyOn(api, "difyApps").mockResolvedValue({ apps: [], from_console: false, notes: [] });
  vi.spyOn(api, "difyApp").mockResolvedValue({
    id: "app1", has_key: true, info: null, outputs: [], version: null, notes: [], inputs: [{ variable: "contexto", label: null, kind: "paragraph", required: true }],
  });
  const run = vi.spyOn(api, "runDifyApp").mockResolvedValue({
    status: "succeeded", outputs: { texto: "pronto" }, truncated: false, run_id: null, version: null, elapsed_secs: null, total_tokens: null, nodes: [],
  });
  const add = vi.spyOn(api, "addCaseRun").mockResolvedValue(item);
  open("/cases/c1");
  fireEvent.click(await screen.findByRole("tab", { name: "Automação" }));
  const region = within(await screen.findByRole("region", { name: "Apps do Dify" }));
  const start = await region.findByRole("button", { name: "Rodar" });
  await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(start);
  fireEvent.submit(await region.findByRole("form"));
  await waitFor(() => expect(run).toHaveBeenCalledWith("app1", { contexto: "Causa: timeout" }, 50));
  await waitFor(() => expect(add).toHaveBeenCalledWith("c1", expect.objectContaining({ kind: "dify", stage: "analysis", target: "app1", output: expect.stringContaining("pronto") })));
});

const head = "8a8baa59894a722d1cadcab2ac2b8dd0e9931208";
const service = { repo: "org/app", branch: "bugfix/ab-1", image: "org/app", product: "" };
const environment = { name: "teste", production: false, argocd_project: "teste", deploy_value: "teste", log_index: "", aws_profile: "", aws_region: "" };

function withEnvironments() {
  vi.spyOn(api, "cases").mockResolvedValue({ settings, cases: [{ ...item, services: [service] }] });
  vi.spyOn(api, "environments").mockResolvedValue({
    connectors: [],
    settings: {
      argocd: true, argocd_server: "", aws: false, opensearch: false, opensearch_url: "", postman: false,
      environments: [environment, { ...environment, name: "prod", production: true }],
      pipeline: { snapshot_workflow: "package.yaml", deploy_workflow: "cd.yaml", deploy_input: "environment" },
    },
  });
  const run = { id: 1, title: "Package", status: "completed", conclusion: "success", sha: head, url: "", created_at: now, tag: "6.0.1-x-8a8baa59" };
  vi.spyOn(api, "serviceBuilds").mockResolvedValue({ head, snapshots: [run], deploys: [], errors: [] });
  const app = { name: "app-teste", namespace: "loja", version: "6.0.1-x-8a8baa59", sync: "Synced", health: "Healthy", deployed_at: now, pods: null };
  vi.spyOn(api, "serviceVersions").mockResolvedValue([
    { environment: "teste", production: false, can_deploy: true, source: "argocd", apps: [app], error: null, read_at: now },
    { environment: "prod", production: true, can_deploy: false, source: "argocd", apps: [], error: "sem sessão no argocd", read_at: now },
  ]);
}

test("ambientes: marca a versão do branch, envia só confirmado e produção não tem envio", async () => {
  withEnvironments();
  const deploy = vi.spyOn(api, "requestDeploy").mockResolvedValue(undefined);
  open("/cases/c1");
  fireEvent.click(await screen.findByRole("tab", { name: "Ambientes" }));
  const table = within(await screen.findByRole("region", { name: "No ar em cada ambiente" }));
  await waitFor(() => expect(table.getByText("último commit deste branch")).toBeTruthy());
  expect(table.getByText("sem sessão no argocd")).toBeTruthy();
  expect(table.queryByRole("button", { name: "Enviar para prod" })).toBeNull();
  fireEvent.click(table.getByRole("button", { name: "Enviar para teste" }));
  expect(deploy).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Pedir envio" }));
  await waitFor(() => expect(deploy).toHaveBeenCalledWith("c1", 0, service, "teste"));
});

test("logs: busca no app do ambiente e guarda a evidência com a consulta", async () => {
  withEnvironments();
  const logs = vi.spyOn(api, "serviceLogs").mockResolvedValue({ command: "argocd app logs app-teste", more: false, lines: [{ at: null, level: "error", origin: "", text: "caiu" }] });
  const keep = vi.spyOn(api, "addCaseRun").mockResolvedValue(item);
  open("/cases/c1");
  fireEvent.click(await screen.findByRole("tab", { name: "Ambientes" }));
  const region = within(await screen.findByRole("region", { name: "Logs" }));
  await waitFor(() => expect((region.getByRole("button", { name: "Buscar" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(region.getByRole("button", { name: "Buscar" }));
  expect(await region.findByText("caiu")).toBeTruthy();
  expect(logs.mock.calls[0]![2]).toMatchObject({ source: "argocd", environment: "teste", app: "app-teste", minutes: 60 });
  fireEvent.click(region.getByRole("button", { name: "Guardar como evidência" }));
  await waitFor(() => expect(keep).toHaveBeenCalledWith("c1", expect.objectContaining({ kind: "logs", target: "teste", output: "argocd app logs app-teste\n\nerror caiu" })));
});

test("os chamados são uma visão do Quadro: a busca dele filtra e o Quadro fica marcado no menu", async () => {
  open("/board?view=cases");
  expect(await screen.findByRole("link", { name: "Erro ao salvar" })).toBeTruthy();
  const nav = within(screen.getByRole("navigation", { name: "Navegação principal" }));
  expect(nav.queryByRole("link", { name: "Chamados" })).toBeNull();
  expect(screen.getByRole("radio", { name: "Chamados" }).getAttribute("aria-checked")).toBe("true");
  const search = screen.getByPlaceholderText("Buscar título ou número");
  fireEvent.input(search, { target: { value: "outro assunto" } });
  await waitFor(() => expect(screen.queryByRole("link", { name: "Erro ao salvar" })).toBeNull());
  expect(await screen.findByText("Nenhum chamado casa com a busca.")).toBeTruthy();
  fireEvent.input(search, { target: { value: "#123" } });
  expect(await screen.findByRole("link", { name: "Erro ao salvar" })).toBeTruthy();
});

test("a conversa fica com a tela e a barra das etapas abre e fecha o painel do chamado", async () => {
  localStorage.removeItem("av.case-panel");
  open("/cases/c1");
  const bar = await screen.findByRole("button", { name: /Mostrar ou ocultar o painel do chamado/ });
  expect(bar.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("complementary", { name: "Painel do chamado" })).toBeNull();
  fireEvent.click(bar);
  const panel = within(await screen.findByRole("complementary", { name: "Painel do chamado" }));
  expect(panel.getByRole("navigation", { name: "Etapas do chamado" })).toBeTruthy();
  expect(panel.getByRole("region", { name: "Passos" })).toBeTruthy();
  expect(JSON.parse(localStorage.getItem("av.case-panel") ?? "false")).toBe(true);
  fireEvent.click(panel.getByRole("button", { name: "Ocultar o painel do chamado" }));
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Painel do chamado" })).toBeNull());
});
