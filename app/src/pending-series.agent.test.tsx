import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import { api, type Pending } from "@/api";
import { nextToAnswer } from "@/components/pending/PendingSeries";
import { planPendingNotification } from "@/lib/notify";
import { DEFAULT_SETTINGS } from "@/lib/user-settings";
import { createAppRouter } from "@/router";
import { taskCountsDefaults } from "@/test/fixtures";

const now = new Date(Date.now() - 3600_000).toISOString();

function question(seq: number, order: number, recommended: number | null): Pending {
  return {
    seq,
    id: `p${seq}`,
    project_id: null,
    task_id: "t1",
    kind: "question",
    state: "open",
    title: `Pergunta ${order}`,
    context: `Contexto da pergunta ${order}.`,
    options: ["Sim", "Não"].map((label, i) => ({ label, detail: null, recommended: i === recommended })),
    recommendation_reason: recommended === null ? null : "Motivo curto.",
    allow_other: true,
    attachments: [],
    due_at: null,
    dedupe_key: null,
    replaces: null,
    group: { key: "cache", title: "Cache novo", order },
    answer: null,
    followed_recommendation: null,
    answer_history: [],
    warnings: [],
    cancelled: null,
    delivery: null,
    read_at: null,
    created_at: now,
    updated_at: now,
  };
}

function answer(p: Pending, option: string): Pending {
  return { ...p, state: "answered", answer: { form: "option", option, text: null, by: "app", at: new Date().toISOString() } };
}

let series: Pending[] = [];

function setupDaemon(list: Pending[]) {
  series = list;
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue([]);
  vi.spyOn(api, "presets").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([]);
  vi.spyOn(api, "pendingList").mockImplementation(async () => series);
  vi.spyOn(api, "pendingSeries").mockImplementation(async () => series);
  vi.spyOn(api, "pendingCount").mockResolvedValue({ open: 0, expired: 0, questions: 0, designs: 0 });
  vi.spyOn(api, "answerPending").mockImplementation(async (id, input) => {
    series = series.map((p) => (p.id === id ? answer(p, input.option ?? "") : p));
    return series.find((p) => p.id === id)!;
  });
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

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("a série abre na primeira que falta, envia dizendo para onde vai e segue para a próxima", async () => {
  setupDaemon([answer(question(47, 1, 0), "A"), question(48, 2, 1), question(49, 3, null)]);
  const router = renderApp("/decisions/series/cache");
  const card = within(await screen.findByRole("region", { name: "Pergunta 2 de 3" }));
  expect(card.getByText("Contexto da pergunta 2.")).toBeTruthy();
  const side = within(screen.getByRole("navigation", { name: "Nesta série · 3" }));
  expect(side.getByText("respondida")).toBeTruthy();
  fireEvent.click(card.getByRole("radio", { name: "A · Sim" }));
  // O botão diz o que grava e para onde vai: é ele a confirmação.
  fireEvent.click(await card.findByRole("button", { name: "Enviar A e ir para a #49" }));
  await waitFor(() => expect(api.answerPending).toHaveBeenCalledWith("p48", { form: "option", option: "A", text: null }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ n: 49 }));
  const next = within(await screen.findByRole("region", { name: "Pergunta 3 de 3" }));
  expect(next.getByText("Contexto da pergunta 3.")).toBeTruthy();
  // A última envia e vai ao resumo.
  fireEvent.click(next.getByRole("radio", { name: "B · Não" }));
  fireEvent.click(await next.findByRole("button", { name: "Enviar B e ver o resumo" }));
  const summary = within(await screen.findByRole("region", { name: "Resumo" }));
  expect(await summary.findByText("3 respondidas")).toBeTruthy();
  expect(summary.getByText(/^0 ainda falta/)).toBeTruthy();
});

test("pular por agora não chama o daemon e a pulada fica para o fim", async () => {
  setupDaemon([question(50, 1, 0), question(51, 2, 0)]);
  renderApp("/decisions/series/cache");
  const card = within(await screen.findByRole("region", { name: "Pergunta 1 de 2" }));
  fireEvent.click(await screen.findByRole("button", { name: "Pular por agora" }));
  expect(await screen.findByRole("region", { name: "Pergunta 2 de 2" })).toBeTruthy();
  expect(card).toBeTruthy();
  expect(api.answerPending).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem("av.pending.skipped.cache")!)).toEqual([50]);
  const side = within(screen.getByRole("navigation", { name: "Nesta série · 2" }));
  expect(side.getByText("pulada · continua aberta")).toBeTruthy();
  // A próxima que falta não é a pulada.
  expect(nextToAnswer(series, [50])?.seq).toBe(51);
  expect(nextToAnswer(series, [50, 51])).toBeNull();
});

test("seguir todas as recomendações lista o que entra e o que fica de fora, e manda as letras vistas", async () => {
  setupDaemon([question(60, 1, 0), question(61, 2, 1), question(62, 3, null)]);
  const follow = vi.spyOn(api, "followRecommendations").mockResolvedValue([
    { id: "p60", outcome: "answered" },
    { id: "p61", outcome: "recommendation_changed" },
  ]);
  renderApp("/decisions");
  fireEvent.click(await screen.findByRole("button", { name: "Seguir todas as recomendações (2)" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Seguir todas as recomendações" }));
  const items = within(dialog.getByRole("list", { name: "Respostas que serão enviadas" }));
  expect(items.getByText("Você vai responder A: Sim")).toBeTruthy();
  expect(items.getByText("Você vai responder B: Não")).toBeTruthy();
  const left = within(dialog.getByRole("list", { name: "Decisões que ficam de fora" }));
  expect(left.getByText("sem recomendação")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Seguir 2 recomendações" }));
  await waitFor(() => expect(follow).toHaveBeenCalledWith([{ id: "p60", option: "A" }, { id: "p61", option: "B" }]));
});

test("na lista, a série vira um cartão: o que falta, a barra e o seguir só do grupo sem a pulada", async () => {
  setupDaemon([answer(question(70, 1, 0), "A"), question(71, 2, 0), question(72, 3, 1), question(73, 4, null)]);
  localStorage.setItem("av.pending.skipped.cache", JSON.stringify([72]));
  const follow = vi.spyOn(api, "followRecommendations").mockResolvedValue([{ id: "p71", outcome: "answered" }]);
  renderApp("/decisions");
  const card = within(await screen.findByRole("listitem", { name: "Série Cache novo" }));
  expect(card.getByText("#71–#73")).toBeTruthy();
  expect(await card.findByText("1 de 4 respondidas · faltam 3")).toBeTruthy();
  expect(card.getByText("Começa pela #71, a primeira que falta.")).toBeTruthy();
  const missing = within(card.getByRole("region", { name: "Faltam" }));
  expect(missing.getByText("pulada · continua aberta")).toBeTruthy();
  expect(card.getByRole("link", { name: /Responder em sequência/ }).getAttribute("href")).toContain("/decisions/series/cache");
  // A pulada e a sem recomendação ficam de fora do seguir do grupo.
  fireEvent.click(card.getByRole("button", { name: "Seguir a recomendação do grupo (1)" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Seguir as recomendações de Cache novo" }));
  const left = within(dialog.getByRole("list", { name: "Decisões que ficam de fora" }));
  expect(left.getByText("pulada na série: fica para depois")).toBeTruthy();
  expect(left.getByText("sem recomendação")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Seguir 1 recomendação" }));
  await waitFor(() => expect(follow).toHaveBeenCalledWith([{ id: "p71", option: "A" }]));
});

test("o aviso de decisão nova vem desligado e, ligado, não usa o texto do agent", () => {
  const view = { focused: false, viewing: false };
  expect(DEFAULT_SETTINGS.notifyPending).toBe(false);
  expect(planPendingNotification(DEFAULT_SETTINGS, view)).toBeNull();
  const on = { ...DEFAULT_SETTINGS, notifications: true, notifyPending: true };
  expect(planPendingNotification(on, view)).toMatchObject({ system: true, toast: false });
  // Com a tela das decisões em foco, não avisa.
  expect(planPendingNotification(on, { focused: true, viewing: true })).toBeNull();
});
