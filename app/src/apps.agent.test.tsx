import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import {
  api, type AppCatalog, type AppManifest, type AppPlan, type AppSource, type InstalledApp, type Job, type PluginInfo,
  type Project, type StoreAppDetail,
} from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const now = "2026-12-01T10:00:00Z";
const hash = `sha256:${"ab".repeat(32)}`;

const projects: Project[] = [{ id: "p-api", name: "api", path: "/src/api", created_at: now }];

const catalog: AppCatalog = {
  apps: [
    { source: "official", trust: "official", app: "exemplo", summary: "Uma skill e um preset", tags: ["exemplo"], types: ["skill", "preset"], latest: "1.0.0", versions: ["1.0.0"] },
    {
      source: "empresa", trust: "community", app: "relatorios", summary: "Relatórios semanais", tags: [], types: ["workflow"],
      latest: "2.0.0", versions: ["2.0.0"], installed: { id: "i1", version: "2.0.0" },
    },
  ],
  sources: [
    { name: "official", trust: "official", warnings: [], from_cache: true },
    { name: "empresa", trust: "community", warnings: [], from_cache: false },
    { name: "fora", trust: "community", error: "sem resposta da fonte", warnings: [], from_cache: false },
  ],
};

const permissions = { agents: {}, folders: [], commands: [], network: [], external_writes: {}, mcp: [], env_pass: [] };

const manifest = {
  schema: "agent-vision/app@1", id: "exemplo", version: "1.0.0", name: "Exemplo", summary: "Uma skill e um preset",
  description: "Mostra como um app da loja chega.", tags: ["exemplo"],
  compat: { os: [], arch: [], clis: [], requires_programs: [] }, scope: ["user", "project"], requires: [],
  items: [
    { type: "skill", id: "exemplo", path: "skills/exemplo" },
    { type: "preset", id: "revisor", name: "Revisor (exemplo)", description: "", autonomy: "read_only" },
  ],
  permissions, secrets: [], config: [],
} as unknown as AppManifest;

const official: AppSource = { name: "official", location: "builtin", trust: "official", added_at: now };

const detail: StoreAppDetail = {
  source: official,
  store: { id: "official", name: "agent-vision", description: "", owner: "agent-vision", contact: "", homepage: "" },
  app: "exemplo",
  entry: {
    summary: "Uma skill e um preset", tags: ["exemplo"], types: ["skill", "preset"], latest: "1.0.0", provides: [], platforms: [],
    versions: [{ version: "1.0.0", manifest: "exemplo/app.yaml", sha256: "ab".repeat(32), files: [{ path: "exemplo/skills/exemplo/SKILL.md", sha256: "cd".repeat(32) }] }],
  },
  version: "1.0.0",
  manifest,
  manifest_sha256: "ab".repeat(32),
  warnings: [],
};

const plan: AppPlan = {
  plan_hash: hash, typed_id: "exemplo", source: "official", app: "exemplo", version: "1.0.0", warnings: [],
  apps: [{
    source: "official", app: "exemplo", version: "1.0.0", name: "Exemplo", summary: "", trust: "official", manifest_sha256: "ab".repeat(32),
    items: [
      { item: "skill/exemplo", becomes: "skill", target: "exemplo", state: "unmarked" },
      { item: "preset/revisor", becomes: "preset", target: "Revisor (exemplo)", state: "ceiling", autonomy: "read_only" },
    ],
    permissions, ceiling: "read_only", secrets: [], config: [], files: [],
  }],
};

const installed: InstalledApp = {
  id: "i1", source: "empresa", app: "relatorios", version: "2.0.0", name: "Relatórios", manifest_sha256: "ef".repeat(32),
  trust: "community", plan_hash: hash, installed_at: now, created: [], files: [],
};

const job = {
  id: "j1", kind: "apps.install", target: "official/exemplo", status: "done", started_at: now, cancellable: true, cancel_requested: false,
} as Job;

const todo = { id: "todo", status: "needs_approval", dir: "/plugins/todo", manifest: { name: "My TODO", contributes: {}, permissions: {} }, has_settings: false, enabled: true, changes: [], runtime: "not_started" } as unknown as PluginInfo;

function setupDaemon() {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue(projects);
  vi.spyOn(api, "presets").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([]);
  vi.spyOn(api, "plugins").mockResolvedValue([todo]);
  vi.spyOn(api, "pluginCatalog").mockResolvedValue({
    version: 1,
    plugins: [
      { id: "todo", name: "My TODO", version: "0.3.0", description: "Pendências pessoais", runtime: "TypeScript" },
      { id: "outro", name: "Outro", version: "1.0.0", description: "Outro plugin", runtime: "Rust" },
    ],
  });
  vi.spyOn(api, "appCatalog").mockResolvedValue(catalog);
  vi.spyOn(api, "installedApps").mockResolvedValue([installed]);
  vi.spyOn(api, "appSources").mockResolvedValue([official, { name: "empresa", location: "https://lojas.empresa/", trust: "community", added_at: now }]);
  vi.spyOn(api, "appDetail").mockResolvedValue(detail);
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
}

function renderApp(path = "/apps") {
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

test("descobrir: a grade com busca e filtros, a fonte que falhou e o catálogo de plugins", async () => {
  setupDaemon();
  renderApp();
  const grid = within(await screen.findByRole("list", { name: "Catálogo" }));
  expect(grid.getAllByRole("listitem")).toHaveLength(2);
  expect(within(grid.getByRole("listitem", { name: "exemplo" })).getByText("Oficial")).toBeTruthy();
  expect(within(grid.getByRole("listitem", { name: "relatorios" })).getByText("Instalado 2.0.0")).toBeTruthy();
  expect(screen.getByText(/A fonte fora não respondeu: sem resposta da fonte/)).toBeTruthy();

  fireEvent.change(screen.getByRole("textbox", { name: "Buscar apps" }), { target: { value: "relat" } });
  await waitFor(() => expect(grid.queryByRole("listitem", { name: "exemplo" })).toBeNull());
  expect(grid.getByRole("listitem", { name: "relatorios" })).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Buscar apps" }), { target: { value: "nada" } });
  expect(await screen.findByText("Nenhum app com essa busca e esses filtros.")).toBeTruthy();

  // O catálogo oficial de plugins aparece aqui, com instalar e o mesmo aprovar e ligar das Configurações.
  const plugins = within(await screen.findByRole("list", { name: "Plugins oficiais" }));
  const pending = within(await plugins.findByRole("listitem", { name: "My TODO" }));
  expect(pending.getByRole("button", { name: /Revisar e ligar/ })).toBeTruthy();
  expect(within(plugins.getByRole("listitem", { name: "Outro" })).getByRole("button", { name: /Instalar/ })).toBeTruthy();
});

test("detalhe: Sobre, O que vem, O que pede, Versões e Origem", async () => {
  setupDaemon();
  renderApp();
  fireEvent.click(await screen.findByRole("button", { name: "Detalhes de exemplo" }));
  expect(await screen.findByRole("heading", { name: "Exemplo" })).toBeTruthy();
  expect(api.appDetail).toHaveBeenCalledWith("official", "exemplo", undefined);
  expect(screen.getByText("Mostra como um app da loja chega.")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "O que vem" }));
  const items = within(await screen.findByRole("list", { name: "O que vem" }));
  expect(items.getByText("Revisor (exemplo)")).toBeTruthy();
  expect(items.getByText(/vai para a biblioteca de skills/)).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "O que pede" }));
  expect(await screen.findByText("Somente leitura")).toBeTruthy();
  expect(screen.getByText(/os valores ficam no cofre/)).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "Versões" }));
  expect(await screen.findByText("Mostrada")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "Origem" }));
  expect(await screen.findByText("Embutido no agent-vision (sem rede)")).toBeTruthy();
  expect(screen.getByText("exemplo/skills/exemplo/SKILL.md")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Voltar à loja" }));
  expect(await screen.findByRole("list", { name: "Catálogo" })).toBeTruthy();
});

test("instalar: o plano, o id digitado e o andamento pelo job", async () => {
  setupDaemon();
  const planned = vi.spyOn(api, "appPlan").mockResolvedValue(plan);
  const install = vi.spyOn(api, "installApp").mockResolvedValue(job);
  renderApp();
  fireEvent.click(await screen.findByRole("button", { name: "Detalhes de exemplo" }));
  fireEvent.click(await screen.findByRole("button", { name: "Instalar Exemplo" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Instalar exemplo" }));
  await waitFor(() => expect(planned).toHaveBeenCalledWith({ source: "official", app: "exemplo", version: "1.0.0", project: null }));
  const items = within(await dialog.findByRole("list", { name: "Itens de Exemplo" }));
  expect(items.getByText("→ Revisor (exemplo)")).toBeTruthy();
  expect(items.getByText(/sem valer em lugar nenhum/)).toBeTruthy();

  // Sem o id digitado (ou com outro), nada é instalado.
  const confirm = dialog.getByRole("button", { name: "Instalar" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  const typed = dialog.getByLabelText("Digite exemplo para confirmar");
  fireEvent.change(typed, { target: { value: "outro" } });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(typed, { target: { value: "exemplo" } });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await waitFor(() => expect(install).toHaveBeenCalledTimes(1));
  expect(install.mock.calls[0]![0]).toMatchObject({ source: "official", app: "exemplo", plan_hash: hash, typed_id: "exemplo" });
  expect(await dialog.findByText(/Instalado\. Nada foi ligado/)).toBeTruthy();
});

test("instalados: remover pede confirmação e chama o daemon", async () => {
  setupDaemon();
  const remove = vi.spyOn(api, "removeApp").mockResolvedValue({
    source: "empresa", app: "relatorios", removed: [], disabled: [], revoked: 1,
    kept: [{ item: { kind: "preset", item: "role/autor", target: "x", label: "Autor", sha256: "" }, reason: "edited" }],
  });
  renderApp();
  fireEvent.click(await screen.findByRole("tab", { name: /Instalados/ }));
  const row = within(await screen.findByRole("listitem", { name: "Relatórios" }));
  fireEvent.click(row.getByRole("button", { name: "Remover Relatórios" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Remover Relatórios?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Cancelar" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(remove).not.toHaveBeenCalled();

  fireEvent.click(row.getByRole("button", { name: "Remover Relatórios" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remover" }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith("i1"));
  expect(await screen.findByText("Autor (você editou)")).toBeTruthy();
});

test("fontes: a oficial fica, a cadastrada pode ser confiável, e adicionar entra como comunidade", async () => {
  setupDaemon();
  const add = vi.spyOn(api, "addAppSource").mockResolvedValue({ name: "time", location: "https://lojas.time/", trust: "community", added_at: now });
  const trust = vi.spyOn(api, "setAppSourceTrusted").mockResolvedValue({ name: "empresa", location: "https://lojas.empresa/", trust: "trusted", added_at: now });
  renderApp();
  fireEvent.click(await screen.findByRole("tab", { name: "Fontes" }));
  const list = within(await screen.findByRole("list", { name: "Fontes" }));
  const officialRow = within(list.getByRole("listitem", { name: "official" }));
  expect(officialRow.getByText("Embutido no agent-vision (sem rede)")).toBeTruthy();
  // A oficial só pode ser lida de novo: não se confia, não se remove.
  expect(officialRow.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Ler a fonte official agora"]);
  expect(officialRow.getByText(/1 app/)).toBeTruthy();
  const empresaRow = within(list.getByRole("listitem", { name: "empresa" }));
  expect(empresaRow.getByText(/1 app/)).toBeTruthy();

  // Confiar pede o nome digitado e diz que não aprova nada.
  fireEvent.click(empresaRow.getByRole("button", { name: "Confiar em empresa" }));
  const dialog = within(await screen.findByRole("alertdialog"));
  expect(dialog.getByText(/Não aprova nada/)).toBeTruthy();
  const confirm = dialog.getByRole("button", { name: "Confiar" });
  expect(confirm.hasAttribute("disabled") || confirm.getAttribute("aria-disabled") === "true").toBe(true);
  fireEvent.change(dialog.getByLabelText("Digite empresa para confirmar"), { target: { value: "empresa" } });
  fireEvent.click(dialog.getByRole("button", { name: "Confiar" }));
  await waitFor(() => expect(trust).toHaveBeenCalledWith("empresa", true));

  const form = within(screen.getByRole("form", { name: "Adicionar fonte" }));
  fireEvent.change(form.getByLabelText("Apelido"), { target: { value: "time" } });
  fireEvent.change(form.getByLabelText("Endereço ou pasta"), { target: { value: "https://lojas.time/" } });
  fireEvent.click(form.getByRole("button", { name: "Adicionar" }));
  await waitFor(() => expect(add).toHaveBeenCalledWith({ name: "time", location: "https://lojas.time/" }));
});

test("descobrir: ordem, filtro de confiança, lista e limpar filtros", async () => {
  setupDaemon();
  renderApp();
  const grid = within(await screen.findByRole("list", { name: "Catálogo" }));
  expect(screen.getByText(/2 apps de 3 fontes/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Lista" }));
  expect(grid.getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["exemplo", "relatorios"]);
  fireEvent.change(screen.getByRole("textbox", { name: "Buscar apps" }), { target: { value: "nada" } });
  fireEvent.click(await screen.findByRole("button", { name: "Limpar filtros" }));
  expect(await screen.findByRole("list", { name: "Catálogo" })).toBeTruthy();
});

test("instalados: versão nova aparece e Atualizar abre o plano de atualização", async () => {
  setupDaemon();
  vi.spyOn(api, "appCatalog").mockResolvedValue({
    ...catalog,
    apps: catalog.apps.map((a) => (a.app === "relatorios" ? { ...a, latest: "2.1.0", versions: ["2.1.0", "2.0.0"] } : a)),
  });
  const planned = vi.spyOn(api, "appPlan").mockResolvedValue({ ...plan, app: "relatorios", typed_id: "relatorios", version: "2.1.0", replaces: "2.0.0" });
  renderApp();
  fireEvent.click(await screen.findByRole("tab", { name: /Instalados/ }));
  const row = within(await screen.findByRole("listitem", { name: "Relatórios" }));
  expect(await row.findByText("2.1.0 disponível")).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Atualizar Relatórios para 2.1.0" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Atualizar relatorios" }));
  await waitFor(() => expect(planned).toHaveBeenCalledWith({ source: "empresa", app: "relatorios", version: "2.1.0", project: null, update: true }));
  expect(await dialog.findByText("Troca a versão 2.0.0 pela 2.1.0.")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Atualizar" })).toBeTruthy();
});

test("publicar: empacota o que foi escolhido e oferece a loja local como fonte", async () => {
  setupDaemon();
  vi.spyOn(api, "skills").mockResolvedValue([{ name: "revisar", description: "Revisa", everywhere: false } as never]);
  vi.spyOn(api, "templates").mockResolvedValue([]);
  vi.spyOn(api, "workflows").mockResolvedValue([]);
  const pack = vi.spyOn(api, "packageApp").mockResolvedValue({
    location: "/dados/apps/local", app: "meu-app", version: "1.0.0", manifest: "schema: agent-vision/app@1\n", files: ["skills/revisar/SKILL.md"], warnings: [],
  });
  const add = vi.spyOn(api, "addAppSource").mockResolvedValue({ name: "local", location: "/dados/apps/local", trust: "community", added_at: now });
  renderApp();
  fireEvent.click(await screen.findByRole("tab", { name: "Publicar" }));
  const form = within(await screen.findByRole("region", { name: "Empacotar um app" }));
  fireEvent.change(form.getByLabelText("Id do app"), { target: { value: "meu-app" } });
  fireEvent.change(form.getByLabelText("Nome"), { target: { value: "Meu app" } });
  fireEvent.change(form.getByLabelText("Resumo"), { target: { value: "Revisão" } });
  const confirm = form.getByRole("button", { name: "Empacotar" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.click(await form.findByRole("checkbox", { name: "revisar" }));
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await waitFor(() => expect(pack).toHaveBeenCalledWith(expect.objectContaining({ id: "meu-app", version: "1.0.0", skills: ["revisar"] })));
  expect(await form.findByText("meu-app 1.0.0 empacotado.")).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Adicionar a loja local como fonte" }));
  await waitFor(() => expect(add).toHaveBeenCalledWith({ name: "local", location: "/dados/apps/local" }));
});
