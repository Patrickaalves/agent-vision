import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/lib/i18n";
import {
  api,
  type AiMemoryDockerState,
  type AiMemorySettings,
  type AiMemoryStatus,
  type AiMemoryWiring,
  type Project,
} from "@/api";
import { MemoryPanel } from "@/components/settings/MemoryPanel";
import { createAppRouter } from "@/router";
import { finishedJob, taskCountsDefaults } from "@/test/fixtures";

const baseStatus: AiMemoryStatus = {
  state: "ready",
  path: "/usr/local/bin/ai-memory",
  version: "2.6.1",
  server_version: "2.6.2",
  counts: { sessions: 4, observations: 9, pages_latest: 2 },
  url: "http://127.0.0.1:49374",
  problem: "",
};

const baseSettings: AiMemorySettings = { enabled: true, handoff: true };

const dockerRunning: AiMemoryDockerState = {
  installed: true,
  running: true,
  server_os: "linux",
  version: "27.1.0",
  container: {
    running: true,
    status: "running",
    restart: "unless-stopped",
    image: "akitaonrails/ai-memory@sha256:699db63c4c26227a975d15d58ebccb91e7e03a0e3ff19d92986c79eb38d21dd2",
    pinned: true,
  },
  problem: "",
};

const dockerStopped: AiMemoryDockerState = {
  ...dockerRunning,
  container: { ...dockerRunning.container!, running: false, status: "exited" },
};

const baseWiring: AiMemoryWiring = {
  agents: [
    { agent: "claude_code", label: "Claude Code", name: "claude-code", supported: true, hooks: false, mcp: true },
    { agent: "codex", label: "Codex", name: "codex", supported: true, hooks: true, mcp: false },
    { agent: "agy", label: "Antigravity", name: "antigravity-cli", supported: true, hooks: false, mcp: false },
    {
      agent: "omp",
      label: "Oh My Pi",
      supported: false,
      hooks: false,
      mcp: false,
      problem: "o ai-memory não tem integração (hooks nem MCP) com o Oh My Pi",
    },
  ],
};

beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
  vi.spyOn(api, "jobs").mockResolvedValue([]);
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockMemory(status: AiMemoryStatus, options: {
  settings?: AiMemorySettings;
  docker?: AiMemoryDockerState;
  wiring?: AiMemoryWiring;
  projects?: Project[];
} = {}) {
  return {
    status: vi.spyOn(api, "aiMemoryStatus").mockResolvedValue(status),
    settings: vi.spyOn(api, "aiMemorySettings").mockResolvedValue(options.settings ?? baseSettings),
    docker: vi.spyOn(api, "aiMemoryDocker").mockResolvedValue(options.docker ?? dockerRunning),
    wiring: vi.spyOn(api, "aiMemoryWiring").mockResolvedValue(options.wiring ?? baseWiring),
    projects: vi.spyOn(api, "projects").mockResolvedValue(options.projects ?? []),
  };
}

async function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryPanel /></QueryClientProvider>);
  const heading = await screen.findByRole("heading", { name: "Memória", level: 3 });
  return within(heading.closest("section")!);
}

test("desligado mostra o motivo e liga a integração pelo botão", async () => {
  const save = vi.spyOn(api, "saveAiMemorySettings").mockResolvedValue({ enabled: true, handoff: true });
  const spies = mockMemory(
    { state: "off", url: baseStatus.url, problem: "o ai-memory está desligado nas Configurações; ligue a integração para usá-lo" },
    { settings: { enabled: false, handoff: true } },
  );
  const panel = await renderPanel();
  expect(await panel.findByText("Desligado")).toBeTruthy();
  expect(panel.getByText(/ligue a integração/)).toBeTruthy();
  expect(panel.getByRole("switch", { name: "Integração ligada" }).getAttribute("aria-checked")).toBe("false");
  expect(panel.queryByRole("button", { name: "Iniciar servidor" })).toBeNull();
  expect(panel.queryByRole("listitem", { name: "Claude Code" })).toBeNull();
  expect(spies.docker).not.toHaveBeenCalled();
  expect(spies.wiring).not.toHaveBeenCalled();

  fireEvent.click(panel.getByRole("button", { name: "Ligar integração" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ enabled: true, handoff: true }));
});

test("sem o programa mostra o que falta e não oferece servidor nem ligação", async () => {
  const spies = mockMemory({ state: "not_installed", url: baseStatus.url, problem: "o ai-memory não foi encontrado em AV_AI_MEMORY_BIN nem no PATH; instale o programa ou aponte a variável para ele" });
  const panel = await renderPanel();
  expect(await panel.findByText("Não instalado")).toBeTruthy();
  expect(panel.getByText(/AV_AI_MEMORY_BIN/)).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Ligar integração" })).toBeNull();
  expect(panel.queryByRole("button", { name: "Iniciar servidor" })).toBeNull();
  expect(panel.queryByRole("button", { name: /Ligar hooks/ })).toBeNull();
  expect(spies.docker).not.toHaveBeenCalled();
  expect(spies.wiring).not.toHaveBeenCalled();
});

test("servidor fora do ar com Docker oferece iniciar e manda a ação", async () => {
  const action = vi.spyOn(api, "aiMemoryDockerAction").mockResolvedValue(finishedJob("ai_memory.docker", { action: "start" }, "start"));
  mockMemory(
    { state: "server_down", url: baseStatus.url, path: baseStatus.path, version: baseStatus.version, problem: "o servidor do ai-memory não responde em http://127.0.0.1:49374 (sem conexão); inicie o servidor ou ajuste AV_AI_MEMORY_URL" },
    { docker: { installed: true, running: true, server_os: "linux", version: "27.1.0", problem: "" }, wiring: { agents: [] } },
  );
  const panel = await renderPanel();
  expect(await panel.findByText("Servidor fora do ar")).toBeTruthy();
  expect(panel.getByText(/não responde/)).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Parar servidor" })).toBeNull();
  fireEvent.click(await panel.findByRole("button", { name: "Iniciar servidor" }));
  await waitFor(() => expect(action).toHaveBeenCalledWith("start"));
});

test("sem Docker no servidor fora do ar não há botão de iniciar", async () => {
  mockMemory(
    { state: "server_down", url: baseStatus.url, path: baseStatus.path, version: baseStatus.version, problem: "o servidor do ai-memory não responde em http://127.0.0.1:49374 (sem conexão)" },
    { docker: { installed: false, running: false, problem: "o Docker não está instalado (ou não está no PATH)" }, wiring: { agents: [] } },
  );
  const panel = await renderPanel();
  expect(await panel.findByText("Servidor fora do ar")).toBeTruthy();
  expect(await panel.findByText(/Docker não está instalado/)).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Iniciar servidor" })).toBeNull();
  expect(panel.queryByRole("button", { name: "Parar servidor" })).toBeNull();
});

test("precisa de token mostra a orientação da CLI sem inventar botão de token", async () => {
  mockMemory(
    { state: "needs_token", url: baseStatus.url, path: baseStatus.path, version: baseStatus.version, problem: "o servidor do ai-memory pede um token; a CLI do ai-memory resolve o token (rode `ai-memory setup` ou configure-o nela)" },
    { wiring: { agents: [] } },
  );
  const panel = await renderPanel();
  expect(await panel.findByText("Precisa de token")).toBeTruthy();
  expect(panel.getByText(/ai-memory setup/)).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Iniciar servidor" })).toBeNull();
  expect(panel.queryByRole("button", { name: "Ligar integração" })).toBeNull();
  // O contêiner está de pé: dá para parar por aqui.
  expect(await panel.findByRole("button", { name: "Parar servidor" })).toBeTruthy();
});

test("pronto mostra versões e contagens e deixa parar o servidor", async () => {
  const action = vi.spyOn(api, "aiMemoryDockerAction").mockResolvedValue(finishedJob("ai_memory.docker", { action: "stop" }, "stop"));
  mockMemory(baseStatus);
  const panel = await renderPanel();
  expect(await panel.findByText("Pronto")).toBeTruthy();
  expect(panel.getByText("2.6.1")).toBeTruthy();
  expect(panel.getByText("2.6.2")).toBeTruthy();
  expect(panel.getByText("4 sessões · 9 observações · 2 páginas")).toBeTruthy();
  expect(panel.getByText("http://127.0.0.1:49374")).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Iniciar servidor" })).toBeNull();
  fireEvent.click(await panel.findByRole("button", { name: "Parar servidor" }));
  await waitFor(() => expect(action).toHaveBeenCalledWith("stop"));
});

test("o contêiner parado pode ser iniciado de novo", async () => {
  mockMemory(baseStatus, { docker: dockerStopped });
  const panel = await renderPanel();
  expect(await panel.findByText("Contêiner ai-memory: exited")).toBeTruthy();
  expect(await panel.findByRole("button", { name: "Iniciar servidor" })).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Parar servidor" })).toBeNull();
});

test("a matriz mostra a ligação por CLI e Ligar… mostra a prévia antes de aplicar", async () => {
  let applied = false;
  vi.spyOn(api, "aiMemoryWiring").mockImplementation(async () =>
    applied
      ? { agents: baseWiring.agents.map((item) => (item.agent === "claude_code" ? { ...item, hooks: true } : item)) }
      : baseWiring,
  );
  vi.spyOn(api, "aiMemoryStatus").mockResolvedValue(baseStatus);
  vi.spyOn(api, "aiMemorySettings").mockResolvedValue(baseSettings);
  vi.spyOn(api, "aiMemoryDocker").mockResolvedValue(dockerRunning);
  const preview = vi.spyOn(api, "previewAiMemoryCli").mockResolvedValue({
    agent: "claude_code",
    kind: "hooks",
    command: "ai-memory install-hooks --agent claude-code --server-url http://127.0.0.1:49374",
    stdout: "prévia ok",
    stderr: "",
    applied: false,
  });
  const apply = vi.spyOn(api, "applyAiMemoryCli").mockImplementation(async (input) => {
    applied = true;
    return finishedJob(
      "ai_memory.cli",
      { ...input, command: `${input.agent} ${input.kind} --apply`, stdout: "aplicado", stderr: "", applied: true },
      `${input.agent}.${input.kind}`,
    );
  });

  const panel = await renderPanel();
  await panel.findByText("Pronto");
  const claude = await panel.findByRole("listitem", { name: "Claude Code" });
  expect(within(claude).getByText("MCP")).toBeTruthy();
  expect(within(claude).getByText("Ligado")).toBeTruthy();
  expect(within(claude).getByText("hooks")).toBeTruthy();
  expect(within(claude).getByText("Não ligado")).toBeTruthy();
  expect(within(claude).queryByRole("button", { name: "Ligar MCP no Claude Code" })).toBeNull();
  const omp = panel.getByRole("listitem", { name: "Oh My Pi" });
  expect(within(omp).getByText("Sem suporte")).toBeTruthy();
  expect(within(omp).getByText(/não tem integração/)).toBeTruthy();
  expect(within(omp).queryByRole("button")).toBeNull();

  fireEvent.click(within(claude).getByRole("button", { name: "Ligar hooks no Claude Code" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Ligar hooks no Claude Code" }));
  expect(preview).toHaveBeenCalledWith({ agent: "claude_code", kind: "hooks" });
  expect(await dialog.findByText("ai-memory install-hooks --agent claude-code --server-url http://127.0.0.1:49374")).toBeTruthy();
  expect(dialog.getByText("prévia ok")).toBeTruthy();
  expect(dialog.getByText(/nada foi alterado ainda/)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();

  fireEvent.click(dialog.getByRole("button", { name: "Confirmar e ligar" }));
  await waitFor(() => expect(apply).toHaveBeenCalledWith({ agent: "claude_code", kind: "hooks", confirm: true }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Ligar hooks no Claude Code" })).toBeNull());
  await waitFor(() => expect(within(claude).getAllByText("Ligado").length).toBe(2));
  expect(within(claude).queryByRole("button", { name: "Ligar hooks no Claude Code" })).toBeNull();
});

test("erro na prévia aparece no diálogo e não deixa aplicar", async () => {
  mockMemory(baseStatus);
  const apply = vi.spyOn(api, "applyAiMemoryCli");
  vi.spyOn(api, "previewAiMemoryCli").mockRejectedValue(new Error("o ai-memory não foi encontrado em AV_AI_MEMORY_BIN nem no PATH"));
  const panel = await renderPanel();
  await panel.findByText("Pronto");
  const claude = await panel.findByRole("listitem", { name: "Claude Code" });
  fireEvent.click(within(claude).getByRole("button", { name: "Ligar hooks no Claude Code" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Ligar hooks no Claude Code" }));
  expect(await dialog.findByRole("alert")).toBeTruthy();
  expect(dialog.getByText(/AV_AI_MEMORY_BIN/)).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Confirmar e ligar" })).toBeNull();
  expect(apply).not.toHaveBeenCalled();
});

test("handoff liga e desliga nas preferências", async () => {
  mockMemory(baseStatus);
  let saved = baseSettings;
  vi.spyOn(api, "aiMemorySettings").mockImplementation(async () => saved);
  const save = vi.spyOn(api, "saveAiMemorySettings").mockImplementation(async (next) => {
    saved = next;
    return next;
  });
  const panel = await renderPanel();
  const toggle = await panel.findByRole("switch", { name: "Handoff no fim da tarefa" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ enabled: true, handoff: false }));
  await waitFor(() => expect(panel.getByRole("switch", { name: "Handoff no fim da tarefa" }).getAttribute("aria-checked")).toBe("false"));
});

test("Configurações → Memória abre o painel", async () => {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([
    { kind: "claude_code", label: "Claude Code", binary: "claude", path: "/bin/claude", available: true },
  ]);
  vi.spyOn(api, "resourceUsage").mockResolvedValue({ daemon: { rss_bytes: null, cpu_percent: null }, services: {}, sampled_at: "" });
  vi.spyOn(api, "connectionUsage").mockResolvedValue({ days: 7, usage: [], running: [] });
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
  mockMemory(baseStatus);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={createAppRouter(createMemoryHistory())} /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Configurações" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Configurações" }));
  fireEvent.click(dialog.getByRole("tab", { name: "Memória" }));
  expect(await dialog.findByRole("heading", { name: "Memória", level: 3 })).toBeTruthy();
  expect(await dialog.findByText("Pronto")).toBeTruthy();
});

test("cada CLI diz o que acontece no fim da tarefa, e o exemplo do handoff fica à mão", async () => {
  mockMemory(baseStatus);
  const panel = await renderPanel();
  const claude = within(await panel.findByRole("listitem", { name: "Claude Code" }));
  expect(claude.getByTestId("memory-end-of-task").textContent).toContain("o agent-vision deixa um handoff no fim da tarefa");
  // O Codex tem os hooks: o ai-memory já grava sozinho.
  expect(within(panel.getByRole("listitem", { name: "Codex" })).getByTestId("memory-end-of-task").textContent).toContain("os hooks já gravam");
  expect(panel.getByText("O que o handoff guarda")).toBeTruthy();
  expect(panel.getByText(/O prompt e a saída nunca vão para o ai-memory/)).toBeTruthy();
});

test("handoff desligado aparece em cada CLI", async () => {
  mockMemory(baseStatus, { settings: { enabled: true, handoff: false } });
  const panel = await renderPanel();
  const claude = within(await panel.findByRole("listitem", { name: "Claude Code" }));
  expect(claude.getByTestId("memory-end-of-task").textContent).toContain("handoff desligado");
});

test("marcador do projeto: mostra quem tem e cria só depois de confirmar", async () => {
  const projects: Project[] = [
    { id: "p1", name: "api", path: "/src/api", created_at: "2026-12-01T10:00:00Z" },
    { id: "p2", name: "web", path: "/src/web", created_at: "2026-12-01T10:00:00Z" },
  ];
  mockMemory(baseStatus, { projects });
  const marker = vi.spyOn(api, "aiMemoryMarker").mockImplementation(async (id) => ({ path: `/src/${id === "p1" ? "api" : "web"}/.ai-memory.toml`, exists: id === "p2" }));
  const create = vi.spyOn(api, "createAiMemoryMarker").mockResolvedValue({ path: "/src/api/.ai-memory.toml", workspace: "default", project: "api" });
  const panel = await renderPanel();
  const list = within(await panel.findByRole("list", { name: "Projetos" }));
  expect(await within(list.getByRole("listitem", { name: "web" })).findByText("tem .ai-memory.toml")).toBeTruthy();
  const api1 = within(list.getByRole("listitem", { name: "api" }));
  fireEvent.click(await api1.findByRole("button", { name: "Criar o marcador de api" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Criar .ai-memory.toml em api?" }));
  expect(dialog.getByText(/project = "api"/)).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  marker.mockImplementation(async (id) => ({ path: `/src/${id === "p1" ? "api" : "web"}/.ai-memory.toml`, exists: true }));
  fireEvent.click(dialog.getByRole("button", { name: "Criar arquivo" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith("p1"));
  expect(await api1.findByText("tem .ai-memory.toml")).toBeTruthy();
});
