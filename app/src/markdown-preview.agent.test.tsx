// O Markdown formatado no editor de arquivos e no leitor do chamado: Formatado | Código, o Ctrl+Shift+V e os links
// relativos que abrem outro arquivo.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type CaseView, type Project } from "@/api";
import { resetCaseFileTabs } from "@/lib/case-files";
import { setFilesSource } from "@/lib/files-panel";
import { fileOrigin, linkedFile, resetMarkdownView } from "@/lib/markdown-view";
import { resetSidebarState } from "@/lib/sidebar-state";
import { toolWindows } from "@/lib/tool-windows";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const project: Project = { id: "p1", name: "app", path: "/home/dev/app", created_at: "2026-11-24T00:00:00Z" };
const README = "# Título do projeto\n\nVeja [a arquitetura](docs/arquitetura.md) e [o site](https://example.com).\n";

beforeEach(() => {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR", openFiles: false }));
  resetMarkdownView();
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
  vi.spyOn(api, "projectFileIndex").mockResolvedValue({ files: ["README.md", "docs/arquitetura.md", "src/main.ts"], truncated: false });
  vi.spyOn(api, "projectFile").mockImplementation(async (_id, path) => ({
    text: path === "README.md" ? README : path === "docs/arquitetura.md" ? "# Arquitetura\n" : "export {};\n",
    revision: `r-${path}`,
  }));
});

afterEach(() => {
  setFilesSource(null);
  resetCaseFileTabs();
  localStorage.clear();
  resetSidebarState();
  resetMarkdownView();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function app(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

async function openFromExplorer(name: string, folder?: string) {
  const panel = await screen.findByRole("region", { name: "Explorador" });
  const tree = await within(panel).findByRole("tree", { name: "Arquivos — app" });
  if (folder) fireEvent.click(within(tree).getByRole("treeitem", { name: folder }));
  const item = await within(tree).findByRole("treeitem", { name });
  item.focus();
  fireEvent.keyDown(item, { key: "Enter" });
  return screen.findByRole("region", { name: "Arquivos abertos" });
}

test("os links relativos saem resolvidos a partir da pasta do arquivo", () => {
  const base = fileOrigin("docs/guias/a.md");
  const resolve = (href: string) => linkedFile(new URL(href, base).href);
  expect(resolve("b.md")).toBe("docs/guias/b.md");
  expect(resolve("../c.md#secao")).toBe("docs/c.md");
  expect(resolve("./d%20e.md")).toBe("docs/guias/d e.md");
  expect(linkedFile("/raiz.md")).toBe("raiz.md");
  expect(linkedFile("https://example.com/x.md")).toBeNull();
  expect(linkedFile("#topo")).toBeNull();
});

test("o .md abre formatado, alterna para o código pelo botão e pelo Ctrl+Shift+V, e o link abre outro arquivo", async () => {
  toolWindows.show("files");
  app("/");
  const open = await openFromExplorer("README.md");
  // Formatado por padrão.
  expect(await within(open).findByRole("heading", { name: "Título do projeto" })).toBeTruthy();
  const toggle = within(open).getByRole("radiogroup", { name: "Como mostrar o Markdown" });
  expect(within(toggle).getByRole("radio", { name: "Formatado" }).getAttribute("aria-checked")).toBe("true");
  expect(within(open).queryByRole("textbox", { name: "Editar README.md" })).toBeNull();

  fireEvent.click(within(toggle).getByRole("radio", { name: "Código" }));
  const editor = await within(open).findByRole<HTMLTextAreaElement>("textbox", { name: "Editar README.md" });
  await waitFor(() => expect(editor.value).toBe(README));
  expect(within(open).queryByRole("heading", { name: "Título do projeto" })).toBeNull();
  expect(localStorage.getItem("av.markdownView")).toBe("code");

  // A prévia segue o texto do editor, mesmo antes de salvar.
  fireEvent.input(editor, { target: { value: "# Outro título\n" } });
  fireEvent.keyDown(editor, { key: "V", ctrlKey: true, shiftKey: true });
  expect(await within(open).findByRole("heading", { name: "Outro título" })).toBeTruthy();
  fireEvent.keyDown(within(open).getByRole("document", { name: "README.md formatado" }), { key: "v", ctrlKey: true, shiftKey: true });
  await within(open).findByRole("textbox", { name: "Editar README.md" });

  fireEvent.input(within(open).getByRole("textbox", { name: "Editar README.md" }), { target: { value: README } });
  fireEvent.click(within(open).getByRole("radio", { name: "Formatado" }));
  fireEvent.click(await within(open).findByRole("link", { name: "a arquitetura" }));
  expect(await within(open).findByRole("heading", { name: "Arquitetura" })).toBeTruthy();
  expect(api.projectFile).toHaveBeenCalledWith("p1", "docs/arquitetura.md");
});

test("arquivo que não é Markdown não tem o alternador", async () => {
  toolWindows.show("files");
  app("/");
  const open = await openFromExplorer("main.ts", "src");
  await within(open).findByRole("textbox", { name: "Editar src/main.ts" });
  expect(within(open).queryByRole("radiogroup", { name: "Como mostrar o Markdown" })).toBeNull();
});

test("o leitor do chamado alterna entre o Markdown formatado e o texto puro", async () => {
  const now = new Date().toISOString();
  const item: CaseView = {
    id: "c1", title: "Erro ao salvar", links: [], path: "/casos/123", stage: "analysis", checked: [], waiting: null,
    moves: [], kind: "case", goal: "", details: [], project_id: "p1", runs: [], memory: null, services: [],
    created_at: now, updated_at: now, folder_missing: false,
    stages: [{ id: "analysis", name: "Análise", description: "", folder: "1-analise", steps: [] }],
  };
  vi.spyOn(api, "cases").mockResolvedValue({ settings: { root: "/casos", memory: false, memory_project: "", kinds: [], stages: [] }, cases: [item] } as never);
  vi.spyOn(api, "caseFiles").mockResolvedValue(["1-analise/resumo.md"]);
  vi.spyOn(api, "caseFile").mockResolvedValue({ path: "1-analise/resumo.md", content: "# Causa\n\nTimeout no **gateway**." });
  for (const name of ["presets", "jobs", "bots", "botSummaries", "schedules", "workflows", "workflowTemplates"] as const) {
    vi.spyOn(api, name).mockResolvedValue([] as never);
  }
  app("/cases/c1");
  fireEvent.click(await screen.findByRole("button", { name: "Arquivos" }));
  const panel = await screen.findByRole("region", { name: "Explorador" });
  const resumo = await within(panel).findByRole("treeitem", { name: "resumo.md" });
  resumo.focus();
  fireEvent.keyDown(resumo, { key: "Enter" });
  expect(await screen.findByRole("heading", { name: "Causa" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Código" }));
  expect(await screen.findByText(/# Causa/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Causa" })).toBeNull();
  fireEvent.keyDown(screen.getByText(/# Causa/), { key: "V", ctrlKey: true, shiftKey: true });
  expect(await screen.findByRole("heading", { name: "Causa" })).toBeTruthy();
});
