import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import { api, type AppScreenEntry, type AppScreenView, type ScreenDoc, type ScreenNode } from "@/api";
import { ScreenRenderer } from "@/components/apps/ScreenRenderer";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";
import * as links from "@/lib/links";

const entry: AppScreenEntry = {
  installed: "i1", source: "loja", app: "painel", app_name: "Painel", version: "1.0.0", trust: "community",
  id: "inicio", title: "Início", summary: "Como usar", order: 0,
};

const doc = (body: ScreenNode[], data: Record<string, unknown> = {}): ScreenDoc => ({
  schema: "agent-vision/screen@1", id: "inicio", title: "Início", order: 0, data, body,
});

const view = (body: ScreenNode[], data: Record<string, unknown> = {}): AppScreenView => ({
  entry,
  screen: doc(body, data),
  screens: [entry, { ...entry, id: "outra", title: "Outra" }],
  hosts: ["github.com"],
  context: {
    app: { name: "Painel", version: "1.0.0" },
    config: { org: "acme" },
    items: [{ item: "preset/revisor", kind: "preset", label: "Revisor do painel", target: "p1" }],
  },
});

function setupDaemon() {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue([]);
  vi.spyOn(api, "presets").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([]);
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

function renderScreen(v: AppScreenView, onOpenItem = vi.fn()) {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  const client = new QueryClient();
  const result = render(
    <QueryClientProvider client={client}>
      <ScreenRenderer screen={v.screen} hosts={v.hosts} context={v.context} onOpenItem={onOpenItem} />
    </QueryClientProvider>,
  );
  return { ...result, onOpenItem };
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("telas de apps: o seletor agrupa por app e abre a moldura", async () => {
  setupDaemon();
  vi.spyOn(api, "appScreens").mockResolvedValue([entry, { ...entry, id: "quebrada", title: "Quebrada", error: "o arquivo da tela não existe mais" }]);
  const opened = vi.spyOn(api, "appScreen").mockResolvedValue(view([{ kind: "text", value: "Organização {{config.org}}" }]));
  const router = renderApp("/app-screens");
  const card = within(await screen.findByRole("listitem", { name: "Painel" }));
  expect(card.getByText(/não abre: o arquivo da tela não existe mais/)).toBeTruthy();
  expect((card.getByRole("button", { name: "Abrir a tela Quebrada" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(card.getByRole("button", { name: "Abrir a tela Início" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/app-screens/loja/painel/inicio"));
  expect(await screen.findByText("Organização acme")).toBeTruthy();
  expect(opened).toHaveBeenCalledWith("loja", "painel", "inicio");
  expect(screen.getByText(/Os links abrem só: github.com/)).toBeTruthy();
  expect(screen.getByRole("navigation", { name: "Telas deste app" })).toBeTruthy();
});

test("telas de apps: sem app com telas, o caminho é a loja", async () => {
  setupDaemon();
  vi.spyOn(api, "appScreens").mockResolvedValue([]);
  const router = renderApp("/app-screens");
  fireEvent.click(await screen.findByRole("button", { name: "Abrir a loja" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/apps"));
});

test("renderizador: texto com marcação fica como texto, sem HTML nem script", async () => {
  const payload = "<script>window.__pwned = 1</script><img src=x onerror=\"window.__pwned = 2\">";
  const { container } = renderScreen(view([
    { kind: "text", value: payload },
    { kind: "notice", tone: "warn", title: "<b>título</b>", text: "{{data.x}}" },
    { kind: "kv", rows: [{ label: "<i>rótulo</i>", value: "{{data.x}}" }] },
    { kind: "table", rows: "data.rows", columns: [{ title: "Nome", value: "{{row.nome}}" }], page_size: 20 },
  ], { x: payload, rows: [{ nome: payload }] }));
  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("b, i, [onerror]")).toBeNull();
  expect(screen.getAllByText(payload).length).toBeGreaterThanOrEqual(3);
  expect(screen.getByText("<b>título</b>")).toBeTruthy();
  expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
});

test("renderizador: link só https para host declarado; o resto fica bloqueado", async () => {
  const opened = vi.spyOn(links, "openExternal").mockResolvedValue(undefined);
  const { container } = renderScreen(view([
    { kind: "link", label: "GitHub", url: "https://github.com/acme" },
    { kind: "link", label: "Script", url: "javascript:alert(1)" },
    { kind: "link", label: "Outro host", url: "https://evil.com/github.com" },
    { kind: "link", label: "Com senha", url: "https://user:pw@github.com/" },
    { kind: "link", label: "Dados", url: "data:text/html,<script>alert(1)</script>" },
  ]));
  expect(container.querySelector("a")).toBeNull();
  for (const label of ["Script", "Outro host", "Com senha", "Dados"]) {
    expect(screen.getByText(`${label} (link bloqueado: endereço não declarado pelo app)`)).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
  expect(opened).toHaveBeenCalledWith("https://github.com/acme");
  expect(opened).toHaveBeenCalledTimes(1);
});

test("renderizador: componente desconhecido recusa a tela inteira", () => {
  renderScreen(view([
    { kind: "text", value: "antes" },
    { kind: "html", value: "<script>alert(1)</script>" } as unknown as ScreenNode,
  ]));
  expect(screen.getByRole("alert").textContent).toMatch(/não foi desenhada.*html/);
  expect(screen.queryByText("antes")).toBeNull();
});

test("renderizador: caminho fora das regras e protótipo viram vazio; condição esconde", () => {
  renderScreen(view([
    { kind: "text", value: "[{{data.__proto__}}][{{data.constructor}}][{{window.location}}]" },
    { kind: "text", value: "escondido", when: "!config.org" },
    { kind: "text", value: "visível", when: "config.org == 'acme'" },
  ]));
  expect(screen.getByText("[][][]")).toBeTruthy();
  expect(screen.queryByText("escondido")).toBeNull();
  expect(screen.getByText("visível")).toBeTruthy();
});

test("renderizador: abrir só o que o app criou, passos com texto para copiar e seções", () => {
  const { onOpenItem } = renderScreen(view([
    { kind: "open", label: "Abrir o revisor", item: "preset/revisor" },
    { kind: "open", label: "Sumiu", item: "preset/outro" },
    { kind: "steps", title: "Passos", items: [{ text: "Entre", copy: "gh auth login" }] },
    { kind: "section", title: "Detalhes", collapsed: true, body: [{ kind: "text", value: "dentro" }] },
    { kind: "items" },
  ]));
  fireEvent.click(screen.getByRole("button", { name: "Abrir o revisor" }));
  expect(onOpenItem).toHaveBeenCalledWith(expect.objectContaining({ item: "preset/revisor", target: "p1" }));
  expect((screen.getByRole("button", { name: "Sumiu" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("gh auth login")).toBeTruthy();
  expect(screen.queryByText("dentro")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Detalhes" }));
  expect(screen.getByText("dentro")).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "O que o app instalou" })).getByText("Revisor do painel")).toBeTruthy();
});
