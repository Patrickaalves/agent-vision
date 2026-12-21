import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { api, type SystemInfo } from "@/api";
import { BridgeNotice } from "@/components/BridgeNotice";
import * as actions from "@/lib/actions";
import i18n from "@/lib/i18n";

const show = (ids: string[]) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><BridgeNotice ids={ids} /></QueryClientProvider>);

const system = (bridges: SystemInfo["bridges"]) => vi.spyOn(api, "system").mockResolvedValue({ bridges } as SystemInfo);

afterEach(() => vi.restoreAllMocks());

test("integração sem o plugin oficial avisa e leva aos plugins", async () => {
  await i18n.changeLanguage("pt-BR");
  system([{ id: "github", enabled: true }, { id: "azure-devops", enabled: false }]);
  const run = vi.spyOn(actions, "runAction").mockImplementation(() => true);
  show(["github", "azure-devops"]);
  const note = await screen.findByRole("note");
  expect(note.textContent).toContain("A integração Azure DevOps está desligada: instale e aprove o plugin oficial azure-devops");
  expect(note.textContent).not.toContain("GitHub");
  fireEvent.click(screen.getByRole("button", { name: "Abrir plugins" }));
  expect(run).toHaveBeenCalledWith("app.settings", { tab: "plugins" });
});

test("com o plugin aprovado, ou num daemon que não conhece pontes, nada aparece", async () => {
  await i18n.changeLanguage("pt-BR");
  const spy = system([{ id: "dify", enabled: true }]);
  const { unmount } = show(["dify"]);
  await vi.waitFor(() => expect(spy).toHaveBeenCalled());
  expect(screen.queryByRole("note")).toBeNull();
  unmount();
  system(undefined);
  show(["dify"]);
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole("note")).toBeNull();
});
