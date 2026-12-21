// Os arquivos do chamado abrem em abas ao lado do chamado, como no VS Code, e a imagem tem zoom e tela cheia.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type CaseView, type Project } from "@/api";
import { stepZoom } from "@/components/ImageViewer";
import { openCaseFile, resetCaseFileTabs } from "@/lib/case-files";
import { setFilesSource } from "@/lib/files-panel";
import { resetMarkdownView } from "@/lib/markdown-view";
import { resetSidebarState } from "@/lib/sidebar-state";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const project: Project = { id: "p1", name: "app", path: "/home/dev/app", created_at: "2026-11-24T00:00:00Z" };
const now = new Date().toISOString();
const item: CaseView = {
  id: "c1", title: "Erro ao salvar", links: [], path: "/casos/123", stage: "analysis", checked: [], waiting: null,
  moves: [], kind: "case", goal: "", details: [], project_id: "p1", runs: [], memory: null, services: [],
  created_at: now, updated_at: now, folder_missing: false,
  stages: [{ id: "analysis", name: "Análise", description: "", folder: "1-analise", steps: [] }],
};

beforeEach(() => {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR", openFiles: false }));
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:tela", revokeObjectURL: () => {} }));
  vi.spyOn(api, "agents").mockResolvedValue([]);
  vi.spyOn(api, "events").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "projects").mockResolvedValue([project]);
  vi.spyOn(api, "projectFileIndex").mockResolvedValue({ files: ["README.md"], truncated: false });
  vi.spyOn(api, "cases").mockResolvedValue({ settings: { root: "/casos", memory: false, memory_project: "", kinds: [], stages: [] }, cases: [item] } as never);
  vi.spyOn(api, "caseFiles").mockResolvedValue(["1-analise/resumo.md", "1-analise/nota.txt", "1-analise/anexos/tela.png"]);
  vi.spyOn(api, "caseFile").mockImplementation(async (_id, path) => ({
    path, content: path.endsWith(".md") ? "# Causa\n\nTimeout no gateway." : "texto puro",
  }));
  vi.spyOn(api, "caseFileImage").mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  for (const name of ["presets", "jobs", "bots", "botSummaries", "schedules", "workflows", "workflowTemplates"] as const) {
    vi.spyOn(api, name).mockResolvedValue([] as never);
  }
});

afterEach(() => {
  setFilesSource(null);
  localStorage.clear();
  resetCaseFileTabs();
  resetSidebarState();
  resetMarkdownView();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function app(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
}

async function openFromExplorer(name: string) {
  const panel = await screen.findByRole("region", { name: "Explorador" });
  const file = await within(panel).findByRole("treeitem", { name });
  file.focus();
  fireEvent.keyDown(file, { key: "Enter" });
}

const tabNames = () => within(screen.getByRole("tablist", { name: "Arquivos do chamado abertos" }))
  .getAllByRole("tab").map((tab) => tab.textContent);

test("cada arquivo abre numa aba; reabrir só ativa, fechar passa para a vizinha e as abas voltam ao reabrir o app", async () => {
  app("/cases/c1");
  // Sem aba aberta, a tela do chamado fica como sempre.
  await screen.findByRole("heading", { name: "Erro ao salvar" });
  expect(screen.queryByRole("region", { name: "Arquivos do chamado" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Arquivos" }));
  await openFromExplorer("resumo.md");
  expect(await screen.findByRole("heading", { name: "Causa" })).toBeTruthy();
  await openFromExplorer("nota.txt");
  expect(await screen.findByText("texto puro")).toBeTruthy();
  expect(tabNames()).toEqual(["resumo.md", "nota.txt"]);
  expect(screen.getByRole("tab", { name: "nota.txt" }).getAttribute("aria-selected")).toBe("true");

  // Abrir de novo não repete a aba: só a ativa.
  await openFromExplorer("resumo.md");
  expect(tabNames()).toEqual(["resumo.md", "nota.txt"]);
  await waitFor(() => expect(screen.getByRole("tab", { name: "resumo.md" }).getAttribute("aria-selected")).toBe("true"));

  // Lembradas por chamado: fechar o app e abrir de novo traz as abas e a ativa.
  cleanup();
  resetCaseFileTabs();
  app("/cases/c1");
  expect(await screen.findByRole("heading", { name: "Causa" })).toBeTruthy();
  expect(tabNames()).toEqual(["resumo.md", "nota.txt"]);

  // Fechar a ativa passa para a vizinha; fechar a última some com a área dos arquivos.
  fireEvent.click(screen.getByRole("button", { name: "Fechar resumo.md" }));
  await waitFor(() => expect(tabNames()).toEqual(["nota.txt"]));
  expect(await screen.findByText("texto puro")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Fechar nota.txt" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Arquivos do chamado" })).toBeNull());
  expect(localStorage.getItem("av.caseFiles.c1")).toBeNull();
});

test("a imagem abre ajustada, vai para 100% e para a tela cheia, que o Esc fecha", async () => {
  openCaseFile("c1", "1-analise/anexos/tela.png");
  app("/cases/c1");
  const image = await screen.findByRole("img", { name: "1-analise/anexos/tela.png" });
  const tools = screen.getByRole("toolbar", { name: "Zoom da imagem" });
  const fit = within(tools).getByRole("button", { name: "Ajustar" });
  const actual = within(tools).getByRole("button", { name: "100%" });
  expect(fit.getAttribute("aria-pressed")).toBe("true");
  Object.defineProperty(image, "naturalWidth", { value: 2400 });
  Object.defineProperty(image, "naturalHeight", { value: 1200 });
  fireEvent.load(image);
  expect(await within(tools).findByText("2400×1200")).toBeTruthy();

  fireEvent.click(actual);
  expect(actual.getAttribute("aria-pressed")).toBe("true");
  expect(image.style.width).toBe("2400px");
  fireEvent.click(within(tools).getByRole("button", { name: "Aumentar" }));
  await waitFor(() => expect(image.style.width).toBe("3000px"));
  fireEvent.keyDown(screen.getByLabelText(/^Imagem 1-analise\/anexos\/tela\.png/), { key: "0" });
  await waitFor(() => expect(fit.getAttribute("aria-pressed")).toBe("true"));

  fireEvent.click(within(tools).getByRole("button", { name: "Tela cheia" }));
  const dialog = await screen.findByRole("dialog", { name: "1-analise/anexos/tela.png" });
  expect(within(dialog).getByRole("img", { name: "1-analise/anexos/tela.png" })).toBeTruthy();
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "1-analise/anexos/tela.png" })).toBeNull());
});

test("o zoom anda em passos de 25%, parte da escala ajustada e fica entre 10% e 800%", () => {
  expect(stepZoom(1, 0.5, 1)).toBe(1.25);
  expect(stepZoom(1, 0.5, -1)).toBe(0.8);
  expect(stepZoom("fit", 0.4, 1)).toBe(0.5);
  expect(stepZoom(8, 1, 1)).toBe(8);
  expect(stepZoom(0.1, 1, -1)).toBe(0.1);
});
