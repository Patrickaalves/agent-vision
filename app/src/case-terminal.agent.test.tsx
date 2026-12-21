import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { api, type CaseBoard, type CaseView, type TerminalInfo } from "@/api";
import { terminalPlace } from "@/components/BottomPanel";
import { caseFolders } from "@/components/NewChatForm";
import { panel } from "@/lib/bottom-panel";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

// O xterm não roda no jsdom: a tela do terminal vira um marcador com o rótulo.
vi.mock("@/components/TerminalView", () => ({
  TerminalScreen: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
  TerminalPage: () => null,
}));

const now = new Date().toISOString();
const extras = { prompt: "", preset_id: null, skills: [], workflows: [], dify: [] };
const settings: CaseBoard["settings"] = {
  root: "/casos", memory: false, memory_project: "",
  kinds: [{ id: "case", name: "Chamado", stages: [], form: { items: true, goal: "", goal_hint: "", fields: [] } }],
  stages: [
    { id: "analysis", name: "Análise", description: "", folder: "1-analise", steps: [], ...extras },
    { id: "deploy", name: "Deploy", description: "", folder: "", steps: [], ...extras },
  ],
};
const item: CaseView = {
  id: "c1", title: "Erro ao salvar", links: [], path: "/casos/226425", stage: "analysis",
  checked: [], waiting: null, moves: [], kind: "case", goal: "", details: [], project_id: null, runs: [], memory: null,
  services: [], created_at: now, updated_at: now, folder_missing: false,
  stages: [{ id: "analysis", name: "Análise", description: "", folder: "1-analise", steps: [] }],
};
const project = { id: "p1", name: "meu app", path: "/projetos/meu app", created_at: now };

beforeEach(() => {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  for (const name of ["tasks", "presets", "jobs", "bots", "botSummaries", "schedules"] as const) {
    vi.spyOn(api, name).mockResolvedValue([] as never);
  }
  vi.spyOn(api, "projects").mockResolvedValue([project]);
  vi.spyOn(api, "agents").mockResolvedValue([
    { kind: "claude_code", label: "Claude Code", binary: "claude", path: "/bin/claude", available: true },
  ]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "cases").mockResolvedValue({ settings, cases: [item] });
  vi.spyOn(api, "caseContext").mockResolvedValue("");
  vi.spyOn(api, "workflows").mockResolvedValue([]);
  vi.spyOn(api, "workflowTemplates").mockResolvedValue([]);
  vi.spyOn(api, "difyStatus").mockRejectedValue(new Error("sem Dify"));
  vi.spyOn(api, "caseFiles").mockResolvedValue([]);
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  panel.reload();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} /></QueryClientProvider>);
}

const openMenu = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Chats e terminais" }));
  const region = await screen.findByRole("region", { name: "Painel" });
  fireEvent.click(within(region).getByRole("button", { name: "Novo terminal ou chat" }));
  return region;
};

test("as pastas do chamado: a dele e a da etapa, só na tela do chamado", () => {
  const board = { settings, cases: [item] };
  const label = (key: string, name: string) => `${key}:${name}`;
  expect(caseFolders("/cases/c1", board, label)).toEqual([
    { key: "case", label: "case:226425", path: "/casos/226425" },
    { key: "case-stage", label: "stage:1-analise", path: "/casos/226425/1-analise" },
  ]);
  expect(caseFolders("/cases/c1", { settings, cases: [{ ...item, stage: "deploy" }] }, label)).toHaveLength(1);
  expect(caseFolders("/cases/c1", { settings, cases: [{ ...item, folder_missing: true }] }, label)).toEqual([]);
  expect(caseFolders("/tasks/c1", board, label)).toEqual([]);
  expect(caseFolders("/cases/c1", undefined, label)).toEqual([]);
});

test("a aba do terminal diz de que chamado é a pasta", () => {
  expect(terminalPlace("/casos/226425", ["/casos/226425"])).toBe("226425");
  expect(terminalPlace("/casos/226425/1-analise/", ["/casos/226425/"])).toBe("226425/1-analise");
  expect(terminalPlace("C:\\casos\\226425\\1-analise", ["C:\\casos\\226425"])).toBe("226425/1-analise");
  expect(terminalPlace("/casos/2264250", ["/casos/226425"])).toBe("2264250");
  expect(terminalPlace("/projetos/meu app", ["/casos/226425"])).toBe("meu app");
});

test("com o chamado aberto, o terminal e o terminal do agent oferecem a pasta do chamado e a da etapa primeiro", async () => {
  const shell: TerminalInfo = { id: "t1", agent: null, cwd: "/casos/226425/1-analise", session_id: null, exit_code: null, task_id: null };
  let live: TerminalInfo[] = [];
  vi.spyOn(api, "terminals").mockImplementation(async () => live);
  const openTerminal = vi.spyOn(api, "openTerminal").mockImplementation(async () => {
    live = [shell];
    return shell;
  });
  open("/cases/c1");
  await screen.findByRole("heading", { name: "Erro ao salvar" });
  const region = await openMenu();

  fireEvent.click(await screen.findByRole("menuitem", { name: "Terminal do Claude Code" }));
  const agentItems = await screen.findAllByRole("menuitem", { name: /Pasta do chamado|Pasta da etapa|meu app/ });
  expect(agentItems.map((el) => el.textContent)).toEqual(["Pasta do chamado (226425)", "Pasta da etapa (1-analise)", "meu app"]);
  fireEvent.keyDown(agentItems[0]!, { key: "Escape" });

  fireEvent.click(await screen.findByRole("menuitem", { name: "Terminal" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pasta da etapa (1-analise)" }));
  await waitFor(() =>
    expect(openTerminal).toHaveBeenCalledWith({ agent: null, cwd: "/casos/226425/1-analise", session_id: null, cols: 120, rows: 24 }),
  );
  expect(await within(region).findByRole("tab", { name: "Terminal · 226425/1-analise" })).toBeTruthy();
});

test("fora de um chamado, o menu só mostra os projetos", async () => {
  vi.spyOn(api, "terminals").mockResolvedValue([]);
  open("/");
  await openMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Terminal" }));
  expect(await screen.findByRole("menuitem", { name: "meu app" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: /Pasta do chamado/ })).toBeNull();
});
