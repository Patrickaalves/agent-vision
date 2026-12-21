import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type CaseView, type Project } from "@/api";
import { PathTree } from "@/components/PathTree";
import i18n from "@/lib/i18n";
import { resetCaseFileTabs } from "@/lib/case-files";
import { setFilesSource } from "@/lib/files-panel";
import { resetSidebarState } from "@/lib/sidebar-state";
import { toolWindows } from "@/lib/tool-windows";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const project: Project = { id: "p1", name: "app", path: "/home/dev/app", created_at: "2026-11-24T00:00:00Z" };

beforeEach(() => {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR", openFiles: false }));
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
  vi.spyOn(api, "agents").mockResolvedValue([]);
  vi.spyOn(api, "events").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "projects").mockResolvedValue([project]);
});

afterEach(() => {
  setFilesSource(null);
  resetCaseFileTabs();
  localStorage.clear();
  resetSidebarState();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("a árvore abre pastas pelo teclado, guarda as abertas e o Enter chama o arquivo", async () => {
  await i18n.changeLanguage("pt-BR");
  const open = vi.fn();
  const paths = ["src/main.ts", "src/lib/a.ts", "README.md"];
  const view = render(<PathTree paths={paths} label="Arquivos — app" storageKey="t" onOpen={open} />);
  const tree = screen.getByRole("tree", { name: "Arquivos — app" });
  const src = within(tree).getByRole("treeitem", { name: "src" });
  expect(src.getAttribute("aria-expanded")).toBe("false");
  // Pastas antes dos arquivos.
  expect(within(tree).getAllByRole("treeitem").map((item) => item.textContent)).toEqual(["src", "README.md"]);
  src.focus();
  fireEvent.keyDown(src, { key: "ArrowRight" });
  await waitFor(() => expect(src.getAttribute("aria-expanded")).toBe("true"));
  expect(JSON.parse(localStorage.getItem("av.fileTree.t") ?? "[]")).toEqual(["src"]);
  const main = await within(tree).findByRole("treeitem", { name: "main.ts" });
  main.focus();
  fireEvent.keyDown(main, { key: "Enter" });
  await waitFor(() => expect(open).toHaveBeenCalledWith("src/main.ts"));

  view.unmount();
  render(<PathTree paths={paths} label="Arquivos — app" storageKey="t" onOpen={open} />);
  const again = screen.getByRole("treeitem", { name: "src" });
  expect(again.getAttribute("aria-expanded")).toBe("true");
  // Pasta não é arquivo: o Enter só abre e fecha.
  open.mockClear();
  again.focus();
  fireEvent.keyDown(again, { key: "Enter" });
  await waitFor(() => expect(again.getAttribute("aria-expanded")).toBe("false"));
  expect(open).not.toHaveBeenCalled();
});

test("a busca mostra só os achados com as pastas abertas, sem mexer nas guardadas", async () => {
  await i18n.changeLanguage("pt-BR");
  render(<PathTree paths={["src/main.ts", "src/lib/a.ts", "README.md"]} truncated label="Arquivos" storageKey="busca" onOpen={() => {}} />);
  expect(screen.getByText(/limite do índice/)).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Filtrar arquivos" }), { target: { value: "A.TS" } });
  const tree = screen.getByRole("tree", { name: "Arquivos" });
  expect(await within(tree).findByRole("treeitem", { name: "a.ts" })).toBeTruthy();
  expect(within(tree).queryByRole("treeitem", { name: "README.md" })).toBeNull();
  expect(localStorage.getItem("av.fileTree.busca")).toBe("[]");
  fireEvent.change(screen.getByRole("searchbox", { name: "Filtrar arquivos" }), { target: { value: "nada" } });
  expect(screen.getByText("Nenhum arquivo encontrado.")).toBeTruthy();
});

test("a seta da pasta aponta para baixo, e o CSS do ui-sdk a gira para a direita só fechada", async () => {
  // O ui-sdk gira o indicador -90° com a pasta fechada e tira o giro aberta: a seta certa é a de baixo. Com a da
  // direita, a pasta fechada apontava para cima e a aberta, para a direita.
  render(<PathTree paths={["src/main.ts"]} label="Arquivos" storageKey="seta" onOpen={() => {}} />);
  const src = screen.getByRole("treeitem", { name: "src" });
  const indicator = src.querySelector('[data-slot="tree-indicator"]')!;
  expect(indicator.querySelector("svg.lucide-chevron-down")).toBeTruthy();
  expect(indicator.hasAttribute("data-expanded")).toBe(false);
  fireEvent.click(src.querySelector('[data-slot="tree-label"]')!);
  await waitFor(() => expect(indicator.hasAttribute("data-expanded")).toBe(true));
});

function app(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

test("a janela Arquivos mostra o projeto da tela e abre o arquivo no editor do projeto", async () => {
  const index = vi.spyOn(api, "projectFileIndex").mockResolvedValue({ files: ["src/main.ts", "README.md"], truncated: false });
  vi.spyOn(api, "projectFile").mockResolvedValue({ text: "olá\n", revision: "r1" });
  toolWindows.show("files");
  const router = app("/");
  const panel = await screen.findByRole("region", { name: "Explorador" });
  // Fora de um chamado não há alternador: só projetos.
  expect(within(panel).queryByRole("radiogroup", { name: "Quais arquivos mostrar" })).toBeNull();
  const tree = await within(panel).findByRole("tree", { name: "Arquivos — app" });
  expect(index).toHaveBeenCalledWith("p1");
  fireEvent.click(within(tree).getByRole("treeitem", { name: "src" }));
  const main = await within(tree).findByRole("treeitem", { name: "main.ts" });
  main.focus();
  fireEvent.keyDown(main, { key: "Enter" });
  await waitFor(() => expect(router.state.location.pathname).toBe("/projects/p1"));
  expect(await screen.findByRole("region", { name: "Arquivos abertos" })).toBeTruthy();
});

test("no chamado a janela começa nos arquivos dele, abre o Markdown numa aba e troca para o projeto", async () => {
  const now = new Date().toISOString();
  const item: CaseView = {
    id: "c1", title: "Erro ao salvar", links: [], path: "/casos/123", stage: "analysis", checked: [], waiting: null,
    moves: [], kind: "case", goal: "", details: [], project_id: "p1", runs: [], memory: null, services: [],
    created_at: now, updated_at: now, folder_missing: false,
    stages: [{ id: "analysis", name: "Análise", description: "", folder: "1-analise", steps: [] }],
  };
  vi.spyOn(api, "cases").mockResolvedValue({ settings: { root: "/casos", memory: false, memory_project: "", kinds: [], stages: [] }, cases: [item] } as never);
  vi.spyOn(api, "caseFiles").mockResolvedValue(["1-analise/resumo.md", "nota.txt"]);
  const read = vi.spyOn(api, "caseFile").mockResolvedValue({ path: "1-analise/resumo.md", content: "# Causa\n\nTimeout no gateway." });
  vi.spyOn(api, "projectFileIndex").mockResolvedValue({ files: ["README.md"], truncated: false });
  for (const name of ["presets", "jobs", "bots", "botSummaries", "schedules", "workflows", "workflowTemplates"] as const) {
    vi.spyOn(api, name).mockResolvedValue([] as never);
  }
  app("/cases/c1");
  // O botão do chamado abre a janela no modo Chamado.
  fireEvent.click(await screen.findByRole("button", { name: "Arquivos" }));
  const panel = await screen.findByRole("region", { name: "Explorador" });
  const tree = await within(panel).findByRole("tree", { name: "Arquivos de Erro ao salvar" });
  // A pasta da etapa atual já vem aberta.
  const resumo = await within(tree).findByRole("treeitem", { name: "resumo.md" });
  resumo.focus();
  fireEvent.keyDown(resumo, { key: "Enter" });
  expect(await screen.findByRole("heading", { name: "Causa" })).toBeTruthy();
  expect(read).toHaveBeenCalledWith("c1", "1-analise/resumo.md");
  // O arquivo abre numa aba ao lado do chamado; o X da aba fecha.
  expect(screen.getByRole("tab", { name: "resumo.md" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Fechar resumo.md" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Causa" })).toBeNull());

  fireEvent.click(within(panel).getByRole("radio", { name: "Projeto" }));
  expect(await within(panel).findByRole("tree", { name: "Arquivos — app" })).toBeTruthy();
});
