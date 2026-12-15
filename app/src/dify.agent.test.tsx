import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, test, vi } from "vitest";
import { api, type DifyStatus, type DifyTrigger, type DifyTriggers, type VaultOverview } from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const agent = createAgent();
const now = "2026-12-14T10:00:00Z";
const TOKEN = "tok-segredo-que-aparece-uma-vez-123";

const off: DifyStatus = { enabled: false, base_url: "", apps: [], console: null, ready: false, secrets: [] };
const ready: DifyStatus = {
  enabled: true,
  base_url: "http://127.0.0.1",
  apps: [{ app: "app-1", key: "dify/app-app-1/api-key" }],
  console: { email: "dify/console/email", password: "dify/console/password" },
  ready: true,
  secrets: [
    { name: "dify/app-app-1/api-key", used_by: "app:app-1", defined: true },
    { name: "dify/console/email", used_by: "console", defined: true },
    { name: "dify/console/password", used_by: "console", defined: false },
  ],
};
const emptyVault: VaultOverview = { keyring: true, secrets: [], missing: [] };

const trigger: DifyTrigger = {
  id: "novo-pr",
  project: "p-api",
  project_name: "api",
  workflow: "revisar.yaml",
  inputs: [{ input: "pr", event: "numero" }],
  wait_secs: 30,
  max_permission: "edit",
  enabled: false,
  enabled_at: null,
  url: null,
  docker_url: null,
  problem: null,
  orphan: false,
};
const triggers = (list: DifyTrigger[]): DifyTriggers => ({
  listener: { addr: "127.0.0.1:7318", bound: "127.0.0.1:7318", running: true, error: null, docker_host: "host.docker.internal", docker_hint: "Use host.docker.internal no Dify em Docker." },
  triggers: list,
  fires: [{ at: now, trigger: "novo-pr", ip: "127.0.0.1", status: 202, run: "run-1", reason: null }],
  refused: 2,
});

function setupDaemon(status: DifyStatus = off) {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue([]);
  vi.spyOn(api, "presets").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([]);
  vi.spyOn(api, "vault").mockResolvedValue(emptyVault);
  vi.spyOn(api, "difyStatus").mockResolvedValue(status);
  vi.spyOn(api, "difyApps").mockResolvedValue({ apps: [], from_console: true, notes: [] });
  vi.spyOn(api, "difyTriggers").mockResolvedValue(triggers([]));
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
}

function renderApp(path = "/dify") {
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

test("ligar ao Dify: o passo a passo leva ao formulário, testa, salva só nomes do cofre e mostra o resumo", async () => {
  setupDaemon();
  const save = vi.spyOn(api, "saveDifyConnection").mockResolvedValue(ready);
  const check = vi.spyOn(api, "testDifyConnection").mockResolvedValue({
    reachable: true,
    error: null,
    apps: [{ app: "app-1", ok: true, name: "Resumo", error: null }],
    console: { ok: false, apps: null, error: "o console recusou o login" },
  });
  renderApp();
  // Desligado: o passo a passo, com os comandos para copiar e o formulário no passo 4.
  expect(await screen.findByText("Ligar ao Dify, passo a passo")).toBeTruthy();
  expect(screen.getByText("docker compose version")).toBeTruthy();
  const form = within(await screen.findByRole("form", { name: "Ligação" }));
  expect(form.getByText(/Desligado ou sem endereço/)).toBeTruthy();
  expect(form.getByText(/Nenhum app com chave/)).toBeTruthy();

  fireEvent.click(form.getByRole("switch", { name: "Ligado" }));
  fireEvent.input(form.getByRole("textbox", { name: "Endereço do Dify" }), { target: { value: " http://127.0.0.1 " } });
  fireEvent.click(form.getByRole("button", { name: "Adicionar app" }));
  fireEvent.input(form.getByRole("textbox", { name: "Id do app 1" }), { target: { value: "app-1" } });
  // A chave vazia usa o nome padrão do cofre, que aparece sem valor e com o atalho para o cofre.
  const key = within(form.getByRole("group", { name: "dify/app-app-1/api-key" }));
  expect(key.getByText("sem valor")).toBeTruthy();
  fireEvent.click(key.getByRole("button", { name: "Definir o valor de dify/app-app-1/api-key" }));
  const vaultDialog = within(await screen.findByRole("dialog", { name: "Valor de dify/app-app-1/api-key" }));
  fireEvent.click(vaultDialog.getByRole("button", { name: "Cancelar" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Valor de dify/app-app-1/api-key" })).toBeNull());

  fireEvent.click(form.getByRole("switch", { name: "Login do console" }));
  expect(form.getByRole("group", { name: "dify/console/password" })).toBeTruthy();

  // Testar confere o que está na tela, sem salvar; o login recusado traz o que conferir.
  fireEvent.click(form.getByRole("button", { name: "Testar" }));
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  const report = within(await form.findByRole("status", { name: "Resultado do teste" }));
  expect(report.getByText("O Dify respondeu.")).toBeTruthy();
  expect(report.getByText("app-1: chave aceita · Resumo")).toBeTruthy();
  expect(report.getByText("Console: o console recusou o login")).toBeTruthy();
  expect(within(report.getByRole("group", { name: "O console recusou o login" })).getByText("docker compose exec api flask reset-password")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();

  const saved = await agent.act({ steps: [{ ref: "Salvar", action: "press" }] });
  expect(saved.ok, saved.error?.message).toBe(true);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]![0]).toEqual({
    enabled: true,
    base_url: "http://127.0.0.1",
    apps: [{ app: "app-1", key: "dify/app-app-1/api-key" }],
    console: { email: "dify/console/email", password: "dify/console/password" },
  });
  // Pronto: o resumo no lugar do formulário.
  const summary = within(await screen.findByRole("group", { name: "Dify ligado" }));
  expect(summary.getByText("falta o e-mail ou a senha no cofre")).toBeTruthy();
  expect(screen.queryByRole("form", { name: "Ligação" })).toBeNull();
});

test("resumo: testar a ligação gravada, sem resposta mostra os comandos do Docker, e desligar confirma o que muda", async () => {
  setupDaemon(ready);
  const check = vi.spyOn(api, "testDifyConnection").mockResolvedValue({ reachable: false, error: "conexão recusada", apps: [], console: null });
  const save = vi.spyOn(api, "saveDifyConnection").mockResolvedValue({ ...ready, enabled: false, ready: false });
  vi.spyOn(api, "difyApps").mockResolvedValue({
    apps: [{ id: "app-1", name: "Resumo", mode: "workflow", description: null, has_key: true, used_by: [{ app: "app-1", project: null, project_name: null, workflow: "resumir", step: "r" }] }],
    from_console: true,
    notes: [],
  });
  renderApp();
  const summary = within(await screen.findByRole("group", { name: "Dify ligado" }));
  fireEvent.click(summary.getByRole("button", { name: "Testar agora" }));
  await waitFor(() => expect(check).toHaveBeenCalledWith(null));
  const fix = within(await summary.findByRole("group", { name: "O que conferir" }));
  expect(fix.getByText("docker compose ps")).toBeTruthy();
  expect(fix.getByText("docker compose up -d")).toBeTruthy();

  fireEvent.click(summary.getByRole("button", { name: "Desligar" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Desligar o Dify?" }));
  expect(await dialog.findByText("1 passo de workflow que roda um app do Dify falha até você ligar de novo.")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Desligar o Dify" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ enabled: false, base_url: ready.base_url, apps: ready.apps, console: ready.console }));
});

test("apps prontos: detalhes com entradas, saídas e versão; «Usar no agent-vision» no app sem chave", async () => {
  setupDaemon(ready);
  const apps = vi.spyOn(api, "difyApps").mockResolvedValue({
    apps: [
      { id: "app-1", name: "Resumo", mode: "workflow", description: "Resume um texto", has_key: true,
        used_by: [{ app: "app-1", project: "p-api", project_name: "api", workflow: "resumir", step: "r" }] },
      { id: "app-2", name: "Tradutor", mode: "chat", description: null, has_key: false, used_by: [] },
    ],
    from_console: true,
    notes: ["não deu para ler o app app-3"],
  });
  const detail = vi.spyOn(api, "difyApp").mockResolvedValue({
    id: "app-1",
    has_key: true,
    info: { name: "Resumo", description: "Resume um texto", mode: "workflow", tags: ["texto"], author: "ana" },
    inputs: [
      { variable: "texto", label: "Texto", kind: "paragraph", required: true },
      { variable: "linhas", label: "Linhas", kind: "number", required: false },
    ],
    outputs: [{ variable: "resumo", kind: "string" }],
    version: "wf-123",
    notes: [],
    used_by: [{ app: "app-1", project: "p-api", project_name: "api", workflow: "resumir", step: "r" }],
  });
  const run = vi.spyOn(api, "runDifyApp").mockResolvedValue({
    status: "succeeded", outputs: { resumo: "ABC" }, truncated: false, run_id: "run-9", version: "wf-123", elapsed_secs: 1.2, total_tokens: 30, nodes: ["Início", "LLM"],
  });
  const use = vi.spyOn(api, "useDifyApp").mockResolvedValue({ app: "app-2", key: "dify/app-app-2/api-key" });
  renderApp();

  const list = within(await screen.findByRole("list", { name: "Apps prontos" }));
  expect(screen.getByText("não deu para ler o app app-3")).toBeTruthy();
  expect(screen.getByText("2 apps · 1 pronto para rodar · usados em 1 passo de workflow")).toBeTruthy();
  const resumo = within(list.getByRole("listitem", { name: "Resumo" }));
  expect(resumo.getByText("com chave")).toBeTruthy();
  expect(resumo.queryByRole("button", { name: "Usar Resumo no agent-vision" })).toBeNull();
  fireEvent.click(resumo.getByRole("button", { name: "Detalhes de Resumo" }));
  await waitFor(() => expect(detail).toHaveBeenCalledWith("app-1"));
  expect(await resumo.findByText("wf-123")).toBeTruthy();
  const inputs = within(resumo.getByRole("region", { name: "Entradas" }));
  expect(inputs.getByText("texto")).toBeTruthy();
  expect(inputs.getByText("obrigatória")).toBeTruthy();
  expect(within(resumo.getByRole("region", { name: "Saídas" })).getByText("resumo")).toBeTruthy();
  const uses = within(resumo.getByRole("region", { name: "Usado em" }));
  expect(uses.getByRole("link", { name: "resumir" })).toBeTruthy();
  expect(within(resumo.getByRole("region", { name: "Conexão" })).getByText("dify/app-app-1/api-key")).toBeTruthy();

  // Testar o app: o obrigatório vazio segura o botão; o número vai como número e a opcional vazia fica de fora.
  const test = within(resumo.getByRole("form", { name: "Testar o app" }));
  const submit = test.getByRole("button", { name: "Rodar o teste" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  expect(test.getByText("Preencha as obrigatórias: texto")).toBeTruthy();
  fireEvent.input(test.getByRole("textbox", { name: "Texto (texto) *" }), { target: { value: "abc" } });
  await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(run).toHaveBeenCalledWith("app-1", { texto: "abc" }, 50));
  const result = within(await test.findByRole("status", { name: "Resultado do teste" }));
  expect(result.getByText("Terminou como succeeded")).toBeTruthy();
  expect(result.getByText(/"resumo": "ABC"/)).toBeTruthy();
  expect(result.getByText("etapas: Início → LLM")).toBeTruthy();

  const tradutor = within(list.getByRole("listitem", { name: "Tradutor" }));
  expect(tradutor.getByText("sem chave")).toBeTruthy();
  const calls = apps.mock.calls.length;
  fireEvent.click(tradutor.getByRole("button", { name: "Usar Tradutor no agent-vision" }));
  // A confirmação diz o que muda; nada é pedido ao Dify antes dela.
  const confirm = within(await screen.findByRole("alertdialog", { name: "Usar Tradutor no agent-vision?" }));
  expect(confirm.getByText("Guarda a chave no cofre como dify/app-app-2/api-key. O valor nunca volta para a tela.")).toBeTruthy();
  expect(use).not.toHaveBeenCalled();
  fireEvent.click(confirm.getByRole("button", { name: "Usar no agent-vision" }));
  await waitFor(() => expect(use).toHaveBeenCalledWith("app-2"));
  // A lista é relida para o app aparecer com chave.
  await waitFor(() => expect(apps.mock.calls.length).toBeGreaterThan(calls));
});

test("gatilhos: ligar mostra o token uma vez só, e ao fechar ele some da tela", async () => {
  setupDaemon(ready);
  const list = vi.spyOn(api, "difyTriggers").mockResolvedValue(triggers([trigger]));
  const enable = vi.spyOn(api, "enableDifyTrigger").mockImplementation(async (id) => {
    list.mockResolvedValue(triggers([{
      ...trigger,
      enabled: true,
      enabled_at: now,
      url: "http://127.0.0.1:7318/hooks/dify/novo-pr",
      docker_url: "http://host.docker.internal:7318/hooks/dify/novo-pr",
    }]));
    return { id, token: TOKEN, url: "http://127.0.0.1:7318/hooks/dify/novo-pr", docker_url: "http://host.docker.internal:7318/hooks/dify/novo-pr" };
  });
  renderApp();

  const listener = within(await screen.findByLabelText("Escuta"));
  expect(listener.getByText("Ouvindo")).toBeTruthy();
  expect(listener.getAllByText("127.0.0.1:7318")).toHaveLength(2);
  expect(screen.getByText("2 recusados pelo limite")).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "Disparos recentes" })).getByText("HTTP 202")).toBeTruthy();

  const row = within(screen.getByRole("listitem", { name: "novo-pr" }));
  expect(row.getByText("desligado")).toBeTruthy();
  expect(row.getByText("Entradas: pr ← numero")).toBeTruthy();
  expect(row.getByText("Permissão máxima: Pode editar")).toBeTruthy();
  expect(row.getByText(/^Último disparo .* · HTTP 202 · execução run-1$/)).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Ligar novo-pr" }));
  await waitFor(() => expect(enable).toHaveBeenCalledWith("novo-pr", "p-api"));

  const dialog = within(await screen.findByRole("dialog", { name: "Token de novo-pr" }));
  expect(dialog.getByText(TOKEN)).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Copiar o token" })).toBeTruthy();
  expect(dialog.getByText(/curl -X POST http:\/\/127\.0\.0\.1:7318\/hooks\/dify\/novo-pr -H "Authorization: Bearer tok-/)).toBeTruthy();

  fireEvent.click(dialog.getByRole("button", { name: "Já copiei, fechar" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Token de novo-pr" })).toBeNull());
  const enabled = within(screen.getByRole("listitem", { name: "novo-pr" }));
  await enabled.findByText("ligado");
  // Fora do diálogo, o exemplo leva o marcador no lugar do token.
  expect(enabled.getByText(/Authorization: Bearer <token>/)).toBeTruthy();
  expect(enabled.getByRole("button", { name: "Trocar o token de novo-pr" })).toBeTruthy();
  expect(document.body.textContent).not.toContain(TOKEN);
});
