import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import { api, type Project, type WorkflowDiagnostic, type WorkflowEntry, type WorkflowYaml } from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const now = "2026-12-01T10:00:00Z";
const hash = `sha256:${"ab".repeat(32)}`;
const projects: Project[] = [{ id: "p-api", name: "api", path: "/src/api", created_at: now }];

const SOURCE = `version: 3
name: revisar
title: Revisar PR
steps:
  - id: ler
    agent: claude
    prompt: Leia o diff.
  - id: ok
    type: confirm
    message: Seguir?
  - id: corrigir
    agent: codex
    permission: edit
    prompt: |
      Corrija.
      Rode os testes.
`;

const revisar: WorkflowEntry = {
  name: "revisar",
  scope: "project",
  title: "Revisar PR",
  inputs: [],
  steps: 3,
  errors: [],
  approval: { state: "approved", hash },
};

const view: WorkflowYaml = {
  name: "revisar",
  scope: "project",
  subject: ".agent-vision/workflows/revisar.yaml",
  source: SOURCE,
  diagnostics: [],
  approval: { state: "approved", hash },
};

const messageProblem: WorkflowDiagnostic = {
  code: "unknown_value",
  severity: "error",
  message: "referência a um passo que não existe",
  fix: "Cite um passo deste workflow.",
  path: "steps[1].message",
  line: 10,
  col: 14,
};

function setupDaemon() {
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
  vi.spyOn(api, "workflowRuns").mockResolvedValue([]);
  vi.spyOn(api, "workflowYaml").mockResolvedValue(view);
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

const yamlField = () => screen.findByRole("textbox", { name: "YAML do workflow" }) as Promise<HTMLTextAreaElement>;

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("Editar na Biblioteca abre o editor com os passos no canvas", async () => {
  setupDaemon();
  const router = renderApp("/workflows?project=p-api");
  const row = within(await screen.findByRole("listitem", { name: "Revisar PR" }));
  fireEvent.click(row.getByRole("button", { name: "Editar Revisar PR" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/workflows/revisar/edit"));
  expect(router.state.location.search).toMatchObject({ project: "p-api" });

  const canvas = within(await screen.findByRole("region", { name: "Passos do workflow" }));
  expect(api.workflowYaml).toHaveBeenCalledWith("revisar", "p-api");
  expect(canvas.getByRole("button", { name: "Passo ler" })).toBeTruthy();
  expect(canvas.getByRole("button", { name: "Passo ok" })).toBeTruthy();
  expect(canvas.getByRole("button", { name: "Passo corrigir" })).toBeTruthy();
  expect((await yamlField()).value).toBe(SOURCE);
  // O YAML é validado no daemon enquanto se edita.
  await waitFor(() => expect(api.validateWorkflow).toHaveBeenCalledWith(SOURCE, "revisar"));
});

test("editar o passo no inspector reescreve o YAML; editar o YAML muda o inspector", async () => {
  setupDaemon();
  renderApp("/workflows/revisar/edit?project=p-api");
  const canvas = within(await screen.findByRole("region", { name: "Passos do workflow" }));
  fireEvent.click(canvas.getByRole("button", { name: "Passo corrigir" }));
  const inspector = within(await screen.findByRole("complementary", { name: "Inspector do passo" }));
  const prompt = inspector.getByRole("textbox", { name: "Pedido" }) as HTMLTextAreaElement;
  expect(prompt.value).toBe("Corrija.\nRode os testes.");

  fireEvent.change(prompt, { target: { value: "Corrija só o que falhou." } });
  const yaml = await yamlField();
  await waitFor(() => expect(yaml.value).toContain("    prompt: Corrija só o que falhou.\n"));
  expect(yaml.value).not.toContain("Rode os testes.");
  expect(yaml.value.split("\n").slice(0, 10)).toEqual(SOURCE.split("\n").slice(0, 10));
  expect(screen.getByText("· Não salvo")).toBeTruthy();

  // O caminho de volta: o YAML é a fonte da verdade.
  fireEvent.change(yaml, { target: { value: yaml.value.replace("agent: codex", "agent: claude\n    model: opus") } });
  await waitFor(() => expect((inspector.getByRole("textbox", { name: "Modelo" }) as HTMLInputElement).value).toBe("opus"));

  // Sem needs, marcar uma dependência escreve a ordem em todos os passos.
  fireEvent.click(inspector.getByRole("checkbox", { name: "Depende de ler" }));
  await waitFor(() => expect(yaml.value).toContain("    message: Seguir?\n    needs: [ler]\n"));
  expect(yaml.value).toContain("    needs: [ok, ler]\n");
});

test("problema com linha aparece e leva à linha e ao passo", async () => {
  setupDaemon();
  vi.mocked(api.validateWorkflow).mockResolvedValue({ ok: false, diagnostics: [messageProblem] });
  renderApp("/workflows/revisar/edit?project=p-api");
  const panel = within(await screen.findByRole("region", { name: "Problemas" }));
  expect(await panel.findByText("referência a um passo que não existe")).toBeTruthy();
  expect(panel.getByText("Cite um passo deste workflow.", { exact: false })).toBeTruthy();
  // O passo com problema leva a marca no canvas.
  const canvas = within(screen.getByRole("region", { name: "Passos do workflow" }));
  expect(canvas.getByRole("button", { name: "Passo ok" }).textContent).toContain("1");

  fireEvent.click(panel.getByRole("button", { name: "Linha 10:14" }));
  const inspector = within(await screen.findByRole("complementary", { name: "Inspector do passo" }));
  await waitFor(() => expect(inspector.getByRole("heading", { name: "ok" })).toBeTruthy());
  const yaml = await yamlField();
  const line10 = SOURCE.split("\n").slice(0, 9).join("\n").length + 1;
  await waitFor(() => expect(yaml.selectionStart).toBe(line10));
});

test("salvar grava o YAML e avisa que precisa de nova aprovação", async () => {
  setupDaemon();
  const save = vi.spyOn(api, "saveWorkflowYaml").mockImplementation(async (_name, _project, _scope, source) => ({
    ...view,
    source,
    approval: { state: "needs_approval", hash },
  }));
  renderApp("/workflows/revisar/edit?project=p-api");
  const saveButton = await screen.findByRole("button", { name: "Salvar" }) as HTMLButtonElement;
  expect(saveButton.disabled, "nada mudou").toBe(true);
  expect(screen.getByText(/volta a pedir aprovação antes de rodar/)).toBeTruthy();

  const yaml = await yamlField();
  const edited = SOURCE.replace("message: Seguir?", "message: Pode corrigir?");
  fireEvent.change(yaml, { target: { value: edited } });
  await waitFor(() => expect(saveButton.disabled).toBe(false));
  fireEvent.click(saveButton);
  await waitFor(() => expect(save).toHaveBeenCalledWith("revisar", "p-api", "project", edited));
  const status = await screen.findByText(/precisa de nova aprovação antes de rodar/);
  expect(status.closest("[role=status]")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Pedir aprovação" })).toBeTruthy();
  expect(screen.getByText("· Salvo")).toBeTruthy();
});

test("o nível do modelo e a CLI são alternativas no inspector", async () => {
  setupDaemon();
  renderApp("/workflows/revisar/edit?project=p-api");
  const canvas = within(await screen.findByRole("region", { name: "Passos do workflow" }));
  fireEvent.click(canvas.getByRole("button", { name: "Passo corrigir" }));
  const inspector = within(await screen.findByRole("complementary", { name: "Inspector do passo" }));
  fireEvent.click(inspector.getByRole("combobox", { name: "Nível do modelo" }));
  fireEvent.click(await screen.findByRole("option", { name: "Leve" }));
  const yaml = await yamlField();
  await waitFor(() => expect(yaml.value).toContain("level: light"));
  expect(yaml.value).not.toContain("agent: codex");
  expect(inspector.queryByRole("textbox", { name: "Modelo" })).toBeNull();
  expect(inspector.getByText("Roda no nível de modelo leve.")).toBeTruthy();
});
