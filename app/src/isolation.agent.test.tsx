import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import i18n from "@/lib/i18n";
import { api, type AiJailStatus, type Isolation } from "@/api";
import { IsolationField, IsolationPanel } from "@/components/settings/IsolationPanel";

const unsupported: AiJailStatus = {
  state: "unsupported", path: null, exe: null, version: "", flags: [],
  problem: "o ai-jail só roda no Linux; no Windows use o WSL (WSL2)",
};
const ready: AiJailStatus = {
  state: "ready", path: "/usr/local/bin/ai-jail", exe: "/usr/local/bin/ai-jail", version: "2.8.1",
  flags: ["--no-save-config", "--private-home", "--agent-state", "--exec", "--mask", "--env"], problem: null,
};

beforeAll(async () => {
  await i18n.changeLanguage("pt-BR");
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderWithQuery(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

/** O campo do preset com o próprio estado, como no formulário. */
function Field({ initial }: { initial?: Isolation }) {
  const [value, setValue] = useState<Isolation | undefined>(initial);
  return (
    <>
      <IsolationField value={value} onChange={setValue} enabled />
      <output data-testid="valor">{value ?? "none"}</output>
    </>
  );
}

test("indisponível, o campo do preset fica desabilitado e mostra o motivo", async () => {
  vi.spyOn(api, "aiJailStatus").mockResolvedValue(unsupported);
  renderWithQuery(<Field />);
  expect(await screen.findByText(/Indisponível: o ai-jail só roda no Linux; no Windows use o WSL/)).toBeTruthy();
  const toggle = screen.getByRole("switch", { name: "Isolar com ai-jail" });
  expect(toggle.getAttribute("aria-disabled") === "true" || toggle.hasAttribute("disabled") || toggle.hasAttribute("data-disabled")).toBe(true);
  fireEvent.click(toggle);
  expect(screen.getByTestId("valor").textContent).toBe("none");
});

test("um preset que já isolava avisa que não vai começar e ainda pode desligar", async () => {
  vi.spyOn(api, "aiJailStatus").mockResolvedValue(unsupported);
  renderWithQuery(<Field initial="ai-jail" />);
  expect(await screen.findByText(/as tarefas deste preset não vão começar/)).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "Isolar com ai-jail" }));
  await waitFor(() => expect(screen.getByTestId("valor").textContent).toBe("none"));
});

test("pronto, o campo liga o isolamento do preset", async () => {
  vi.spyOn(api, "aiJailStatus").mockResolvedValue(ready);
  renderWithQuery(<Field />);
  const toggle = screen.getByRole("switch", { name: "Isolar com ai-jail" });
  await waitFor(() => expect(toggle.hasAttribute("data-disabled")).toBe(false));
  expect(screen.queryByText(/Indisponível:/)).toBeNull();
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.getByTestId("valor").textContent).toBe("ai-jail"));
});

test("o cartão Isolamento mostra o estado, o motivo e o que fazer, e faz o teste real", async () => {
  const status = vi.spyOn(api, "aiJailStatus").mockResolvedValue(unsupported);
  const { unmount } = renderWithQuery(<IsolationPanel />);
  expect(await screen.findByText("Indisponível neste sistema")).toBeTruthy();
  expect(screen.getByText(/o ai-jail só roda no Linux; no Windows use o WSL/)).toBeTruthy();
  expect(screen.getByText(/rode o agent-vision dentro do WSL/)).toBeTruthy();
  // Sem o ai-jail pronto, não há teste real a fazer.
  expect(screen.queryByRole("button", { name: "Fazer o teste real" })).toBeNull();
  unmount();

  status.mockResolvedValue(ready);
  renderWithQuery(<IsolationPanel />);
  expect(await screen.findByText("Pronto")).toBeTruthy();
  expect(screen.getByText("2.8.1")).toBeTruthy();
  status.mockResolvedValue({ ...ready, state: "blocked", problem: "o sistema não deixou criar o sandbox (AppArmor)" });
  fireEvent.click(screen.getByRole("button", { name: "Fazer o teste real" }));
  expect(await screen.findByText("Bloqueado")).toBeTruthy();
  expect(screen.getByText(/AppArmor/)).toBeTruthy();
  expect(status).toHaveBeenLastCalledWith(true);
});
