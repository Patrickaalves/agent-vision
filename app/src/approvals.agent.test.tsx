import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, test, vi } from "vitest";
import { ApiError, api, type Approval, type PluginInfo, type Project } from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const agent = createAgent();
const now = "2026-12-01T10:00:00Z";
const hash = `sha256:${"ab".repeat(32)}`;

const projects: Project[] = [{ id: "p-api", name: "api", path: "/src/api", created_at: now }];

const pending: Approval = {
  id: "a1",
  kind: "workflow",
  subject: ".agent-vision/workflows/revisar.yaml",
  scope: "repo",
  repo_key: "/src/api",
  project: "p-api",
  sha256: hash,
  summary: {
    title: "Revisar PR",
    steps: [
      { name: "ler", cli: "claude", autonomy: "read_only" },
      { name: "corrigir", cli: "codex", autonomy: "edit" },
    ],
    clis: ["claude", "codex"],
    max_autonomy: "edit",
    writes: ["src/"],
    secrets: ["GITHUB_TOKEN"],
  },
  state: "pending",
  requested_at: now,
};

const approved: Approval = {
  ...pending,
  id: "a2",
  kind: "app",
  subject: "loja/relatorios",
  scope: "global",
  repo_key: "",
  project: null,
  summary: { title: "Relatórios", steps: [], clis: [], writes: [], secrets: [] },
  state: "approved",
  approved_at: now,
};

const plugin = {
  id: "vigia",
  status: "needs_approval",
  dir: "/plugins/vigia",
  manifest: { name: "Vigia" },
  has_settings: false,
  enabled: true,
  changes: ["network"],
  runtime: "not_started",
} as unknown as PluginInfo;

function setupDaemon(list: Approval[] = [pending, approved]) {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue(projects);
  vi.spyOn(api, "presets").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([]);
  vi.spyOn(api, "approvals").mockResolvedValue(list);
  vi.spyOn(api, "plugins").mockResolvedValue([plugin, { ...plugin, id: "ligado", status: "enabled", manifest: { name: "Ligado" } } as unknown as PluginInfo]);
  vi.spyOn(api, "approvalPolicy").mockResolvedValue({ policy: "ask" });
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
}

function renderApp(path = "/approvals") {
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

test("pendentes mostram o resumo e o plugin esperando aprovação; aprovar pede confirmação", async () => {
  setupDaemon();
  const approve = vi.spyOn(api, "approve").mockResolvedValue({ ...pending, state: "approved", approved_at: now });
  renderApp();
  const list = within(await screen.findByRole("list", { name: "Pendentes" }));
  const row = within(list.getByRole("listitem", { name: "Revisar PR" }));
  expect(row.getByText("Workflow")).toBeTruthy();
  expect(row.getByText("· api")).toBeTruthy();
  expect(row.getByText("claude, codex")).toBeTruthy();
  // A autonomia de cada passo e a máxima (a do passo "corrigir").
  expect(row.getAllByText("Pode editar")).toHaveLength(2);
  expect(row.getByText("Somente leitura")).toBeTruthy();
  expect(row.getByText("src/")).toBeTruthy();
  expect(row.getByText("GITHUB_TOKEN")).toBeTruthy();
  expect(within(row.getByRole("list", { name: "Passos" })).getAllByRole("listitem")).toHaveLength(2);

  // O plugin em `needs_approval` aparece, com o caminho para o painel de plugins; o ligado não.
  const vigia = within(list.getByRole("listitem", { name: "Vigia" }));
  expect(vigia.getByText(/Esperando a aprovação das permissões em Plugins/)).toBeTruthy();
  expect(vigia.getByRole("button", { name: "Abrir Vigia em Plugins" })).toBeTruthy();
  expect(list.queryByRole("listitem", { name: "Ligado" })).toBeNull();

  // Cancelar a confirmação não aprova nada.
  fireEvent.click(row.getByRole("button", { name: "Aprovar Revisar PR" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Aprovar Revisar PR?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Cancelar" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(approve).not.toHaveBeenCalled();

  fireEvent.click(row.getByRole("button", { name: "Aprovar Revisar PR" }));
  const confirm = within(await screen.findByRole("alertdialog", { name: "Aprovar Revisar PR?" }));
  fireEvent.click(confirm.getByRole("button", { name: "Aprovar este conteúdo" }));
  await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
  expect(approve.mock.calls[0]![0]).toMatchObject({ kind: "workflow", subject: pending.subject, project: "p-api", sha256: hash });
});

test("conteúdo que mudou desde a tela mostra a recusa do daemon na linha", async () => {
  setupDaemon();
  vi.spyOn(api, "approve").mockRejectedValue(new ApiError("o conteúdo mudou desde que foi mostrado", 409, "conflict"));
  renderApp();
  const row = within(await screen.findByRole("listitem", { name: "Revisar PR" }));
  fireEvent.click(row.getByRole("button", { name: "Aprovar Revisar PR" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Aprovar este conteúdo" }));
  expect((await row.findByRole("alert")).textContent).toContain("o conteúdo mudou desde que foi mostrado");
});

test("aprovadas: revogar pede confirmação e chama o daemon", async () => {
  setupDaemon();
  const revoke = vi.spyOn(api, "revokeApproval").mockResolvedValue({ ...approved, state: "revoked", revoked_at: now });
  renderApp();
  await screen.findByRole("list", { name: "Pendentes" });
  fireEvent.click(screen.getByRole("tab", { name: /Aprovadas/ }));
  const row = within(await screen.findByRole("listitem", { name: "Relatórios" }));
  expect(row.getByText("· Todos os projetos")).toBeTruthy();
  expect(row.getByText("Sem passos, escritas ou segredos declarados.")).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Revogar Relatórios" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Revogar Relatórios?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Revogar" }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("a2"));
});

test("a política do projeto é editável", async () => {
  setupDaemon([]);
  vi.spyOn(api, "plugins").mockResolvedValue([]);
  const save = vi.spyOn(api, "setApprovalPolicy").mockResolvedValue({ policy: "never" });
  renderApp();
  expect(await screen.findByText("Nada esperando aprovação.", { exact: false })).toBeTruthy();
  await waitFor(() => expect(api.approvalPolicy).toHaveBeenCalledWith("p-api"));
  await waitFor(() => expect((screen.getByRole("combobox", { name: "Política de api" }) as HTMLButtonElement).disabled).toBe(false));
  const changed = await agent.act({ steps: [{ ref: "Política de api", action: "setValue", args: ["never"] }] });
  expect(changed.ok, changed.error?.message).toBe(true);
  await waitFor(() => expect(save).toHaveBeenCalledWith("p-api", "never"));
});
