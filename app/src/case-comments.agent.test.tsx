import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { api, type CaseView, type WorkItem } from "@/api";
import { CaseComments } from "@/components/cases/CaseComments";
import i18n from "@/lib/i18n";

const item = {
  id: "c1", title: "Api fora do portal", project_id: null,
  links: [{ provider: "azure_devops", id: "226425", url: "https://dev.azure.com/org/_workitems/edit/226425" }],
} as CaseView;

// Do mais antigo ao mais novo, como o daemon devolve.
const workItem = {
  id: "226425", title: "Api fora do portal", url: "https://dev.azure.com/org/_workitems/edit/226425",
  comments: ["Ana", "Bruno", "Carla", "Davi"].map((author, i) => ({ author, created_at: `2026-12-17T1${i}:00:00Z`, body: `Fala de ${author}.` })),
} as WorkItem;

const show = (value: CaseView = item) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CaseComments item={value} className="" /></QueryClientProvider>);

afterEach(() => vi.restoreAllMocks());

test("a coluna mostra só o último; o painel abre a conversa inteira e só publica depois de confirmar", async () => {
  await i18n.changeLanguage("pt-BR");
  const read = vi.spyOn(api, "caseItem").mockResolvedValue({ project_id: null, item: workItem });
  const publish = vi.spyOn(api, "commentOnCase").mockResolvedValue(undefined);
  show();
  await screen.findByText("Fala de Davi.");
  expect(read).toHaveBeenCalledWith("c1", "226425");
  expect(screen.queryByText("Fala de Ana.")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Ver os 4" }));
  const panel = await screen.findByRole("dialog");
  expect(within(panel).getAllByRole("article").map((c) => c.textContent)).toEqual(["Ana", "Bruno", "Carla", "Davi"].map((a) => expect.stringContaining(a)));

  fireEvent.change(within(panel).getByRole("textbox", { name: "Novo comentário" }), { target: { value: "Corrigido no catálogo." } });
  fireEvent.click(within(panel).getByRole("button", { name: "Publicar" }));
  expect(publish).not.toHaveBeenCalled();
  expect(within(panel).getByRole("alert").textContent).toContain("Publicar este comentário no #226425?");
  fireEvent.click(within(panel).getByRole("button", { name: "Publicar" }));
  await waitFor(() => expect(publish).toHaveBeenCalledWith("c1", "226425", "Corrigido no catálogo."));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
});

test("chamado sem item da fonte não mostra o bloco", async () => {
  await i18n.changeLanguage("pt-BR");
  const { container } = show({ ...item, links: [] });
  expect(container.textContent).toBe("");
});
