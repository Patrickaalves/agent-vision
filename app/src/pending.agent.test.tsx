import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";
import { api, type AssistantAction, type Pending, type Task } from "@/api";
import { createAppRouter } from "@/router";
import { taskCountsDefaults, taskDefaults } from "@/test/fixtures";

const now = new Date(Date.now() - 3600_000).toISOString();

const question: Pending = {
  seq: 12,
  id: "p12",
  project_id: null,
  task_id: "t1",
  kind: "question",
  state: "open",
  title: "Qual banco usar no cache?",
  context: "O cache precisa de um lugar para morar.",
  options: [
    { label: "SQLite", detail: "Sem servidor; o daemon já usa.", recommended: true },
    { label: "Postgres", detail: "Mais um serviço para manter.", recommended: false },
  ],
  recommendation_reason: "Já é o banco do daemon.",
  allow_other: true,
  attachments: [],
  due_at: null,
  dedupe_key: null,
  replaces: null,
  group: null,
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

const unrecommended: Pending = {
  ...question,
  seq: 13,
  id: "p13",
  title: "Que nome dar ao comando?",
  options: question.options.map((o) => ({ ...o, recommended: false })),
  recommendation_reason: null,
};

function answered(p: Pending, form: "option" | "other", option: string | null, text: string | null): Pending {
  return {
    ...p,
    state: "answered",
    answer: { form, option, text, by: "app", at: new Date().toISOString() },
    followed_recommendation: form === "option" && option === "A",
    delivery: { outcome: "sent", reason: null, at: new Date().toISOString() },
  };
}

function setupDaemon(list: Pending[] = [question, unrecommended]) {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  vi.spyOn(api, "tasks").mockResolvedValue([]);
  vi.spyOn(api, "taskCounts").mockResolvedValue(taskCountsDefaults);
  vi.spyOn(api, "projects").mockResolvedValue([]);
  vi.spyOn(api, "presets").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "agents").mockResolvedValue([]);
  vi.spyOn(api, "pendingList").mockResolvedValue(list);
  vi.spyOn(api, "assistantOpenActions").mockResolvedValue([]);
  const open = list.filter((p) => p.state === "open" || p.state === "expired");
  vi.spyOn(api, "pendingCount").mockResolvedValue({
    open: open.length,
    expired: open.filter((p) => p.state === "expired").length,
    questions: open.filter((p) => p.kind === "question").length,
    designs: open.filter((p) => p.kind === "design").length,
  });
  vi.stubGlobal("WebSocket", class {
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  });
}

function renderApp(path = "/decisions") {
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

test("a lista mostra quantas opções e a recomendada, e o contador da navegação", async () => {
  setupDaemon();
  renderApp();
  const row = within(await screen.findByRole("listitem", { name: "#12 Qual banco usar no cache?" }));
  expect(row.getByText("2 opções · recomenda A")).toBeTruthy();
  expect(row.getByRole("button", { name: "Seguir a recomendação" })).toBeTruthy();
  const other = within(screen.getByRole("listitem", { name: "#13 Que nome dar ao comando?" }));
  expect(other.getByText("2 opções · sem recomendação")).toBeTruthy();
  // Sem recomendação, só «Responder».
  expect(other.queryByRole("button", { name: "Seguir a recomendação" })).toBeNull();
  expect(await screen.findByLabelText("2 decisões esperando")).toBeTruthy();
});

test("seguir a recomendação passa pelo resumo e grava a letra recomendada", async () => {
  setupDaemon();
  const answer = vi.spyOn(api, "answerPending").mockImplementation(async (_id, input) => answered(question, "option", input.option ?? null, null));
  renderApp();
  const row = within(await screen.findByRole("listitem", { name: "#12 Qual banco usar no cache?" }));
  fireEvent.click(row.getByRole("button", { name: "Seguir a recomendação" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Confirmar a resposta" }));
  expect(dialog.getByText("Você vai responder A: SQLite")).toBeTruthy();
  expect(dialog.getByText("Segue a recomendação.")).toBeTruthy();
  // O resumo é a confirmação: nada foi gravado antes dele.
  expect(answer).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Enviar resposta" }));
  await waitFor(() => expect(answer).toHaveBeenCalledWith("p12", { form: "option", option: "A", text: null }));
});

test("responder «Outra» manda o texto livre, e o envio só liga com o texto escrito", async () => {
  setupDaemon();
  const answer = vi.spyOn(api, "answerPending").mockImplementation(async () => answered(question, "other", null, "Redis"));
  renderApp();
  const row = within(await screen.findByRole("listitem", { name: "#12 Qual banco usar no cache?" }));
  fireEvent.click(row.getByRole("button", { name: "Responder" }));
  const detail = within(await row.findByRole("region", { name: "Pendência #12" }));
  // O contexto vem primeiro, depois a recomendação com o motivo.
  expect(detail.getByText("O cache precisa de um lugar para morar.")).toBeTruthy();
  expect(detail.getByText("Recomendo a opção A: SQLite")).toBeTruthy();
  expect(detail.getByText("Já é o banco do daemon.")).toBeTruthy();
  expect(detail.getByText("Mais um serviço para manter.")).toBeTruthy();
  const send = detail.getByRole("button", { name: "Enviar escolha" });
  expect(send.hasAttribute("disabled")).toBe(true);
  fireEvent.click(detail.getByRole("radio", { name: "Outra" }));
  fireEvent.input(await detail.findByPlaceholderText("Escreva a sua resposta"), { target: { value: "Redis" } });
  await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
  fireEvent.click(send);
  const dialog = within(await screen.findByRole("dialog", { name: "Confirmar a resposta" }));
  expect(dialog.getByText("Você vai responder em texto livre:")).toBeTruthy();
  expect(dialog.getByText("Diferente da recomendação (A).")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Enviar resposta" }));
  await waitFor(() => expect(answer).toHaveBeenCalledWith("p12", { form: "other", option: null, text: "Redis" }));
});

test("a resposta leva a imagem colada no comentário", async () => {
  setupDaemon();
  const upload = vi.spyOn(api, "uploadPendingAttachment").mockResolvedValue({ name: "a".repeat(32) + "-tela.png", path: "/x/tela.png", mime: "image/png" });
  const answer = vi.spyOn(api, "answerPending").mockImplementation(async () => answered(question, "option", "A", "este botão"));
  renderApp();
  const row = within(await screen.findByRole("listitem", { name: "#12 Qual banco usar no cache?" }));
  fireEvent.click(row.getByRole("button", { name: "Responder" }));
  const detail = within(await row.findByRole("region", { name: "Pendência #12" }));
  fireEvent.click(detail.getByRole("radio", { name: /^A · SQLite/ }));
  const comment = detail.getByRole("textbox", { name: "Comentário (opcional)" });
  fireEvent.input(comment, { target: { value: "este botão" } });
  const file = new File(["png"], "tela.png", { type: "image/png" });
  fireEvent.paste(comment, { clipboardData: { files: [file] } });
  await waitFor(() => expect(upload).toHaveBeenCalled());
  expect(await detail.findByRole("list", { name: "Arquivos anexados" })).toBeTruthy();
  const send = detail.getByRole("button", { name: "Enviar escolha" });
  await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
  fireEvent.click(send);
  const dialog = within(await screen.findByRole("dialog", { name: "Confirmar a resposta" }));
  fireEvent.click(dialog.getByRole("button", { name: "Enviar resposta" }));
  await waitFor(() => expect(answer).toHaveBeenCalledWith("p12", { form: "option", option: "A", text: "este botão", attachments: ["a".repeat(32) + "-tela.png"] }));
});

test("respondida há pouco mostra a resposta e deixa corrigir", async () => {
  const done = answered(question, "option", "B", null);
  setupDaemon([done]);
  const correct = vi.spyOn(api, "correctPending").mockImplementation(async () => answered(question, "option", "A", null));
  renderApp();
  // Abre em «Abertas»: a respondida só aparece no filtro dela.
  expect(await screen.findByText("Nada espera você agora.")).toBeTruthy();
  fireEvent.click(screen.getByText("Respondidas"));
  const row = within(await screen.findByRole("listitem", { name: "#12 Qual banco usar no cache?" }));
  fireEvent.click(row.getByRole("button", { name: "Ver" }));
  const summary = within(await row.findByRole("group", { name: "Resposta" }));
  expect(summary.getByText("B · Postgres")).toBeTruthy();
  expect(summary.getByText("escolha diferente da recomendação (A)")).toBeTruthy();
  expect(summary.getByText("Entregue à tarefa num turno novo.")).toBeTruthy();
  expect(summary.getByText(/Dá para corrigir por mais \d+ s\./)).toBeTruthy();
  fireEvent.click(summary.getByRole("button", { name: "Corrigir a resposta" }));
  fireEvent.click(await row.findByRole("radio", { name: "A · SQLite" }));
  fireEvent.click(await row.findByRole("button", { name: "Corrigir a resposta" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Corrigir a resposta" }));
  fireEvent.click(dialog.getByRole("button", { name: "Enviar resposta" }));
  await waitFor(() => expect(correct).toHaveBeenCalledWith("p12", { form: "option", option: "A", text: null }));
});

test("sem nada aberto, a tela diz que nada espera e o contador some", async () => {
  setupDaemon([]);
  renderApp();
  expect(await screen.findByText("Nada espera você agora.")).toBeTruthy();
  await waitFor(() => expect(api.pendingCount).toHaveBeenCalled());
  expect(screen.queryByLabelText(/decis(ão|ões) esperando/)).toBeNull();
});

test("quem pediu, a origem e a decisão fechada: filtra pela tarefa, cancela com motivo e abre a rodada anterior", async () => {
  const other: Pending = { ...unrecommended, task_id: "t2", replaces: 5 };
  const old: Pending = {
    ...question,
    seq: 5,
    id: "p5",
    state: "answered",
    answer: { form: "option", option: "B", text: null, by: "app", at: new Date().toISOString() },
    followed_recommendation: false,
    read_at: new Date().toISOString(),
  };
  setupDaemon([question, other]);
  vi.spyOn(api, "task").mockImplementation(async (id) => ({ ...taskDefaults, id, title: id === "t1" ? "Migrar o cache" : "Renomear a CLI", prompt: "x", cwd: "/p", status: "completed", created_at: now } as Task));
  vi.spyOn(api, "pending").mockResolvedValue(old);
  const cancel = vi.spyOn(api, "cancelPending").mockImplementation(async () => ({ ...other, state: "cancelled", cancelled: { by: "user", reason: "duplicada", at: now } }));
  renderApp();
  const row = within(await screen.findByRole("listitem", { name: "#12 Qual banco usar no cache?" }));
  expect(await row.findByRole("link", { name: "pedida por Migrar o cache" })).toBeTruthy();
  expect(screen.getByText("2 decisões esperam você")).toBeTruthy();

  // O filtro «Pedida por» deixa só a da outra tarefa.
  fireEvent.click(screen.getByRole("combobox", { name: "Pedida por" }));
  fireEvent.click(await screen.findByRole("option", { name: "Renomear a CLI" }));
  await waitFor(() => expect(screen.queryByRole("listitem", { name: "#12 Qual banco usar no cache?" })).toBeNull());
  const second = within(screen.getByRole("listitem", { name: "#13 Que nome dar ao comando?" }));
  fireEvent.click(second.getByRole("button", { name: "Responder" }));
  const detail = within(await second.findByRole("region", { name: "Pendência #13" }));
  expect(detail.getByText("Esta é uma nova rodada: a anterior foi a #5.")).toBeTruthy();
  expect(detail.getByRole("complementary", { name: "Pedido" })).toBeTruthy();

  // «Ver a #5» abre a rodada anterior, que já saiu da lista, com a resposta e a leitura.
  fireEvent.click(detail.getByRole("link", { name: "Ver a #5" }));
  const opened = within(await screen.findByRole("region", { name: "Decisão #5" }));
  expect(await opened.findByText(/escolheu B · Postgres/)).toBeTruthy();
  expect(opened.getByText("a tarefa já leu")).toBeTruthy();
  expect(api.pending).toHaveBeenCalledWith("5");

  // Cancelar leva o motivo que a pessoa escreveu.
  fireEvent.click(detail.getByRole("button", { name: "Cancelar esta pendência" }));
  const confirm = within(await screen.findByRole("alertdialog"));
  fireEvent.input(confirm.getByPlaceholderText("Ex.: substituída pela #21"), { target: { value: "duplicada" } });
  fireEvent.click(confirm.getByRole("button", { name: "Cancelar a pendência" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith("p13", "duplicada"));
});

test("os pedidos do assistente que esperam o clique aparecem em Decisões, contam no menu e se respondem ali", async () => {
  setupDaemon([question]);
  const request: AssistantAction = {
    id: "a1", task_id: "conversa", tool: "project_pause", summary: "Pausar o projeto api", arguments: {},
    state: "pending", guarded: false, reason: "o nível da conversa pede o clique", created_at: now,
  };
  vi.spyOn(api, "assistantOpenActions").mockResolvedValue([request]);
  const decide = vi.spyOn(api, "decideAssistantAction").mockResolvedValue({ ...request, state: "done", decided_by: "user" });
  renderApp();
  const section = await screen.findByRole("region", { name: "Pedidos do assistente" });
  expect(within(section).getByText("Pausar o projeto api")).toBeTruthy();
  expect(within(section).getByRole("link", { name: "Abrir conversa" }).getAttribute("href")).toContain("/tasks/conversa");
  // A decisão da tarefa e o pedido do assistente somam no número do menu.
  expect(await screen.findByLabelText(/^2 /)).toBeTruthy();
  fireEvent.click(within(section).getByRole("button", { name: /Aprovar/ }));
  await waitFor(() => expect(decide).toHaveBeenCalledWith("conversa", "a1", true));
});
