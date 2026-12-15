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

test("conectar: salva a ligação só com nomes do cofre e mostra o resultado do teste", async () => {
  setupDaemon();
  const save = vi.spyOn(api, "saveDifyConnection").mockResolvedValue(ready);
  const check = vi.spyOn(api, "testDifyConnection").mockResolvedValue({
    reachable: true,
    error: null,
    apps: [{ app: "app-1", ok: true, name: "Resumo", error: null }],
    console: { ok: false, apps: null, error: "o console recusou o login" },
  });
  renderApp();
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

  const saved = await agent.act({ steps: [{ ref: "Salvar", action: "press" }] });
  expect(saved.ok, saved.error?.message).toBe(true);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]![0]).toEqual({
    enabled: true,
    base_url: "http://127.0.0.1",
    apps: [{ app: "app-1", key: "dify/app-app-1/api-key" }],
    console: { email: "dify/console/email", password: "dify/console/password" },
  });
  expect(await form.findByText(/Pronto: os agents veem as ferramentas dify_\*/)).toBeTruthy();

  fireEvent.click(form.getByRole("button", { name: "Testar" }));
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  const report = within(await form.findByRole("status", { name: "Resultado do teste" }));
  expect(report.getByText("O Dify respondeu.")).toBeTruthy();
  expect(report.getByText("app-1: chave aceita · Resumo")).toBeTruthy();
  expect(report.getByText("Console: o console recusou o login")).toBeTruthy();
});

test("apps prontos: detalhes com entradas, saídas e versão; «Usar no agent-vision» no app sem chave", async () => {
  setupDaemon(ready);
  const apps = vi.spyOn(api, "difyApps").mockResolvedValue({
    apps: [
      { id: "app-1", name: "Resumo", mode: "workflow", description: "Resume um texto", has_key: true },
      { id: "app-2", name: "Tradutor", mode: "chat", description: null, has_key: false },
    ],
    from_console: true,
    notes: ["não deu para ler o app app-3"],
  });
  const detail = vi.spyOn(api, "difyApp").mockResolvedValue({
    id: "app-1",
    has_key: true,
    info: { name: "Resumo", description: "Resume um texto", mode: "workflow", tags: ["texto"], author: "ana" },
    inputs: [{ variable: "texto", label: "Texto", kind: "paragraph", required: true }],
    outputs: [{ variable: "resumo", kind: "string" }],
    version: "wf-123",
    notes: [],
  });
  const use = vi.spyOn(api, "useDifyApp").mockResolvedValue({ app: "app-2", key: "dify/app-app-2/api-key" });
  renderApp();

  const list = within(await screen.findByRole("list", { name: "Apps prontos" }));
  expect(screen.getByText("não deu para ler o app app-3")).toBeTruthy();
  const resumo = within(list.getByRole("listitem", { name: "Resumo" }));
  expect(resumo.getByText("com chave")).toBeTruthy();
  expect(resumo.queryByRole("button", { name: "Usar Resumo no agent-vision" })).toBeNull();
  fireEvent.click(resumo.getByRole("button", { name: "Detalhes de Resumo" }));
  await waitFor(() => expect(detail).toHaveBeenCalledWith("app-1"));
  expect(await resumo.findByText("wf-123")).toBeTruthy();
  expect(within(resumo.getByRole("list", { name: "Entradas" })).getByText("texto")).toBeTruthy();
  expect(within(resumo.getByRole("list", { name: "Saídas" })).getByText("resumo")).toBeTruthy();

  const tradutor = within(list.getByRole("listitem", { name: "Tradutor" }));
  expect(tradutor.getByText("sem chave")).toBeTruthy();
  const calls = apps.mock.calls.length;
  fireEvent.click(tradutor.getByRole("button", { name: "Usar Tradutor no agent-vision" }));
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
