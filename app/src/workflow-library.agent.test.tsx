import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import { api, type AgentInfo, type Job, type ModelLevels, type Project, type WorkflowEntry, type WorkflowTemplate, type WorkflowYaml } from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const now = "2026-12-01T10:00:00Z";
const hash = `sha256:${"ab".repeat(32)}`;
const projects: Project[] = [{ id: "p-api", name: "api", path: "/src/api", created_at: now }];

const entry = (over: Partial<WorkflowEntry>): WorkflowEntry => ({
  name: "x", scope: "project", inputs: [], steps: 1, errors: [], approval: { state: "approved", hash }, ...over,
});
const library = [
  entry({ name: "revisar", title: "Revisar PR", description: "Lê o diff e corrige." }),
  entry({ name: "geral", scope: "global", description: "Chama a API do GitHub" }),
  entry({ name: "novo", approval: { state: "needs_approval", hash } }),
];

const templates: WorkflowTemplate[] = [
  { id: "em-branco", title: "Novo workflow", steps: 1, kinds: ["agent"], agents: ["claude_code"], source: "version: 3\n" },
  { id: "chamar-api", title: "Chamar uma API", steps: 2, kinds: ["http", "agent"], agents: ["claude_code"], source: "version: 3\n" },
];

const SOURCE = "version: 3\nname: meu-fluxo\nsteps:\n  - id: ler\n    agent: claude\n    permission: read-only\n    prompt: leia\n";
const view = (name: string, scope: "project" | "global" = "project"): WorkflowYaml => ({
  name, scope, subject: `.agent-vision/workflows/${name}.yaml`, source: SOURCE.replace("meu-fluxo", name), diagnostics: [],
  approval: { state: scope === "global" ? "approved" : "needs_approval", hash },
});

const levels: ModelLevels = {
  light: { agent: "omp", model: "barato/x", effort: null },
  standard: { agent: "claude_code", model: "sonnet", effort: null },
  strong: { agent: "claude_code", model: "opus", effort: null },
};

function setupDaemon() {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue(projects);
  vi.spyOn(api, "presets").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([
    { kind: "claude_code", available: true } as AgentInfo,
    { kind: "codex", available: true } as AgentInfo,
  ]);
  vi.spyOn(api, "modelLevels").mockResolvedValue(levels);
  vi.spyOn(api, "approvals").mockResolvedValue([]);
  vi.spyOn(api, "plugins").mockResolvedValue([]);
  vi.spyOn(api, "approvalPolicy").mockResolvedValue({ policy: "ask" });
  vi.spyOn(api, "workflows").mockResolvedValue(library);
  vi.spyOn(api, "workflowDrafts").mockResolvedValue([]);
  vi.spyOn(api, "workflowRuns").mockResolvedValue([]);
  vi.spyOn(api, "workflowTemplates").mockResolvedValue(templates);
  vi.spyOn(api, "validateWorkflow").mockResolvedValue({ ok: true, diagnostics: [] });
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

test("novo workflow: escolhe o modelo, cria no projeto e abre o editor", async () => {
  setupDaemon();
  const create = vi.spyOn(api, "createWorkflow").mockResolvedValue(view("meu-fluxo"));
  const router = renderApp("/workflows?project=p-api");
  fireEvent.click(await screen.findByRole("button", { name: "Novo workflow" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Novo workflow" }));
  expect(await dialog.findByText("Um passo que só lê, já com prazo. Troque o pedido e acrescente passos.")).toBeTruthy();
  expect(dialog.getByText(/pede a sua aprovação antes de rodar/)).toBeTruthy();

  // Nome vazio, inválido ou que já existe: não cria.
  fireEvent.click(dialog.getByRole("button", { name: "Criar e abrir no editor" }));
  expect(await dialog.findByText("Dê um nome ao workflow.")).toBeTruthy();
  const name = dialog.getByRole("textbox", { name: "Nome do workflow" });
  fireEvent.change(name, { target: { value: "revisar" } });
  expect(dialog.getByText(/Já existe um workflow com esse nome/)).toBeTruthy();
  fireEvent.change(name, { target: { value: "Meu Fluxo" } });
  expect(dialog.getByText(/Use minúsculas, dígitos e hífen/)).toBeTruthy();
  expect(create).not.toHaveBeenCalled();

  fireEvent.change(name, { target: { value: "meu-fluxo" } });
  fireEvent.click(dialog.getByRole("radio", { name: "Modelo Chamar uma API (http)" }));
  fireEvent.click(dialog.getByRole("button", { name: "Criar e abrir no editor" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({ name: "meu-fluxo", scope: "project", project: "p-api", template: "chamar-api" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/workflows/meu-fluxo/edit"));
  expect(router.state.location.search).toMatchObject({ project: "p-api" });
});

test("novo workflow global avisa que roda sem aprovação em todo projeto", async () => {
  setupDaemon();
  const create = vi.spyOn(api, "createWorkflow").mockResolvedValue(view("geral-2", "global"));
  const router = renderApp("/workflows?project=p-api");
  fireEvent.click(await screen.findByRole("button", { name: "Novo workflow" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Novo workflow" }));
  fireEvent.click(dialog.getByRole("radio", { name: "Global (todos os projetos)" }));
  expect(dialog.getByRole("note").textContent).toMatch(/roda sem pedir aprovação em todo projeto/);
  // O nome que existe só no projeto vale no global; o global de mesmo nome, não.
  const name = dialog.getByRole("textbox", { name: "Nome do workflow" });
  fireEvent.change(name, { target: { value: "geral" } });
  expect(dialog.getByText(/Já existe um workflow com esse nome/)).toBeTruthy();
  fireEvent.change(name, { target: { value: "geral-2" } });
  fireEvent.click(dialog.getByRole("button", { name: "Criar e abrir no editor" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({ name: "geral-2", scope: "global", project: null, template: "em-branco" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/workflows/geral-2/edit"));
  expect(router.state.location.search, "o editor lê o global").not.toHaveProperty("project");
});

const PROPOSED = "version: 3\nname: revisar-o-diff\ntitle: \"Revisar barato\"\nsteps:\n  - id: ler\n    name: Ler o diff\n    level: light\n    prompt: leia\n";
const assistJob = (over: Partial<Job>): Job => ({
  id: "j-1", kind: "workflows.assist", target: "p-api", subject: "revisar-o-diff", status: "running", started_at: "2026-12-17T10:00:00Z",
  cancellable: true, cancel_requested: false, ...over,
});

test("pedir para a IA mostra o rascunho e só cria quando a pessoa usa", async () => {
  setupDaemon();
  const done = assistJob({ status: "done", cost_usd: 0.12, result: { source: PROPOSED, notes: ["O leve lê o diff."] } });
  const assist = vi.spyOn(api, "assistWorkflow").mockResolvedValue(done);
  const create = vi.spyOn(api, "createWorkflow").mockResolvedValue(view("revisar-o-diff"));
  const router = renderApp("/workflows?project=p-api");
  fireEvent.click(await screen.findByRole("button", { name: "Pedir para a IA" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Novo workflow" }));
  const send = dialog.getByRole("button", { name: "Criar com a IA" }) as HTMLButtonElement;
  expect(send.disabled, "sem pedido").toBe(true);
  fireEvent.change(dialog.getByRole("textbox", { name: "O que o workflow deve fazer" }), { target: { value: "Revisar o diff" } });
  fireEvent.click(send);
  await waitFor(() => expect(assist).toHaveBeenCalledTimes(1));
  expect(assist.mock.calls[0]![0]).toMatchObject({ request: "Revisar o diff", name: "revisar-o-diff", project: "p-api", level: "strong", current: null, case_stage: null });
  const result = within(await dialog.findByRole("region", { name: "Workflow proposto" }));
  expect(result.getByText("Revisar barato")).toBeTruthy();
  expect(result.getByText("Leve")).toBeTruthy();
  expect(result.getByText("O leve lê o diff.")).toBeTruthy();
  expect(create, "nada é salvo sozinho").not.toHaveBeenCalled();
  fireEvent.click(result.getByRole("button", { name: "Criar e abrir no editor" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({ name: "revisar-o-diff", scope: "project", project: "p-api", source: PROPOSED }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/workflows/revisar-o-diff/edit"));
});

test("a biblioteca busca e filtra por origem e situação", async () => {
  setupDaemon();
  renderApp("/workflows?project=p-api");
  const cards = () => screen.getByRole("list", { name: "Automações" }).children;
  await screen.findByRole("list", { name: "Automações" });
  expect(cards()).toHaveLength(3);
  fireEvent.change(screen.getByRole("textbox", { name: "Buscar por nome ou descrição" }), { target: { value: "github" } });
  await waitFor(() => expect(cards()).toHaveLength(1));
  expect(screen.getByText("1 de 3")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Buscar por nome ou descrição" }), { target: { value: "nada assim" } });
  expect(await screen.findByText("Nenhuma automação casa com os filtros.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
  await waitFor(() => expect(cards()).toHaveLength(3));
});

test("duplicar cria a cópia com o texto de agora e apagar pede confirmação", async () => {
  setupDaemon();
  vi.spyOn(api, "workflowYaml").mockResolvedValue(view("revisar"));
  const create = vi.spyOn(api, "createWorkflow").mockResolvedValue(view("revisar-copia"));
  const remove = vi.spyOn(api, "deleteWorkflow").mockResolvedValue(undefined);
  const router = renderApp("/workflows?project=p-api");
  const row = within(await screen.findByRole("listitem", { name: "Revisar PR" }));
  fireEvent.click(row.getByRole("button", { name: "Mais ações de Revisar PR" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicar…" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Duplicar Revisar PR" }));
  expect((dialog.getByRole("textbox", { name: "Nome do workflow" }) as HTMLInputElement).value).toBe("revisar-copia");
  fireEvent.click(dialog.getByRole("button", { name: "Duplicar e abrir" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({
    name: "revisar-copia", scope: "project", project: "p-api", source: SOURCE.replace("meu-fluxo", "revisar"),
  }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/workflows/revisar-copia/edit"));

  await router.navigate({ to: "/workflows", search: { project: "p-api" } });
  const again = within(await screen.findByRole("listitem", { name: "Revisar PR" }));
  fireEvent.click(again.getByRole("button", { name: "Mais ações de Revisar PR" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Apagar…" }));
  const confirm = within(await screen.findByRole("alertdialog", { name: "Apagar Revisar PR?" }));
  expect(confirm.getByText(/a aprovação dele sai junto/)).toBeTruthy();
  fireEvent.click(confirm.getByRole("button", { name: "Cancelar" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(again.getByRole("button", { name: "Mais ações de Revisar PR" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Apagar…" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Apagar" }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith("revisar", "project", "p-api"));
});

test("editor: acrescenta um passo http, explica o que ele faz e tira o passo", async () => {
  setupDaemon();
  vi.spyOn(api, "workflowYaml").mockResolvedValue(view("meu-fluxo"));
  renderApp("/workflows/meu-fluxo/edit?project=p-api");
  const yaml = await screen.findByRole("textbox", { name: "YAML do workflow" }) as HTMLTextAreaElement;
  fireEvent.click(await screen.findByRole("button", { name: "Acrescentar passo" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /HTTP/ }));
  await waitFor(() => expect(yaml.value).toContain("  - id: http\n"));
  expect(yaml.value).toContain("    effects: { network: [api.example.com] }");

  const inspector = within(await screen.findByRole("complementary", { name: "Inspector do passo" }));
  await waitFor(() => expect(inspector.getByRole("heading", { name: "Chamada HTTP" })).toBeTruthy());
  const explain = within(inspector.getByRole("region", { name: "O que este passo faz" }));
  expect(explain.getByText("Faz GET em api.example.com pelo daemon.")).toBeTruthy();
  expect(explain.getByText("Roda depois de: ler.")).toBeTruthy();
  const url = inspector.getByRole("textbox", { name: "URL" }) as HTMLInputElement;
  fireEvent.change(url, { target: { value: "https://api.github.com/repos/x" } });
  await waitFor(() => expect(yaml.value).toContain("    url: https://api.github.com/repos/x\n"));
  expect(inspector.getByText(/Só alcança os hosts declarados em effects/)).toBeTruthy();

  fireEvent.click(inspector.getByRole("button", { name: "Tirar o passo Chamada HTTP" }));
  await waitFor(() => expect(yaml.value).not.toContain("id: http"));
  expect(yaml.value).toBe(SOURCE);
});

test("editor: o passo de comando edita o argv, um por linha", async () => {
  setupDaemon();
  const source = "version: 3\nname: cmd\nsteps:\n  - id: rodar\n    run: [git, log]\n    effects: { files: read }\n";
  vi.spyOn(api, "workflowYaml").mockResolvedValue({ ...view("cmd"), source });
  renderApp("/workflows/cmd/edit?project=p-api");
  const inspector = within(await screen.findByRole("complementary", { name: "Inspector do passo" }));
  const run = inspector.getByRole("textbox", { name: "Programa e argumentos" }) as HTMLTextAreaElement;
  expect(run.value).toBe("git\nlog");
  expect(inspector.getByText("Roda o programa git sem shell.")).toBeTruthy();
  fireEvent.change(run, { target: { value: "git\nlog\n--oneline" } });
  const yaml = await screen.findByRole("textbox", { name: "YAML do workflow" }) as HTMLTextAreaElement;
  await waitFor(() => expect(yaml.value).toContain("    run: [git, log, \"--oneline\"]\n"));
});
