import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { api, type PluginInfo } from "@/api";
import { toolWindows } from "@/lib/tool-windows";
import { act } from "react";
import { renderApp, resetSettingsTest, setupDaemon } from "@/test/settings-app";

afterEach(() => {
  act(() => { toolWindows.hide("plugins"); toolWindows.hide("pluginsLeft"); });
  resetSettingsTest();
});

const plugin = (id: string): PluginInfo => ({
  id, dir: `/dados/plugins/${id}`, status: "enabled", enabled: true, has_settings: false, changes: [], runtime: "not_started",
  actions: [{ id: "tela", label: `Tela ${id}`, location: "screen", window: true }],
}) as unknown as PluginInfo;

async function openWindow(toolWindowStripes: boolean, more = {}) {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR", toolWindowStripes, ...more }));
  vi.spyOn(api, "plugins").mockResolvedValue([plugin("um"), plugin("dois")]);
  vi.spyOn(api, "pluginAction").mockImplementation(async (id) => ({ text: `Conteúdo ${id}`, fields: {} }));
  renderApp();
  await waitFor(() => expect(api.plugins).toHaveBeenCalled());
  act(() => toolWindows.show("plugins"));
  return (await screen.findByText("Conteúdo um")).closest<HTMLElement>("[data-tool-window]")!;
}

test("sem as barras das janelas, a troca entre plugins fica na própria janela", async () => {
  const view = within(await openWindow(false));
  expect(view.getByRole("button", { name: "Tela um" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(view.getByRole("button", { name: "Tela dois" }));
  expect(await view.findByText("Conteúdo dois")).toBeTruthy();
});

test("com as barras, que têm um botão por plugin, a janela não repete as abas", async () => {
  const view = within(await openWindow(true));
  expect(view.queryByRole("button", { name: "Tela dois" })).toBeNull();
});

test("uma tela com `side: left` abre na janela da esquerda, sem trocar a da direita", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR", toolWindowStripes: true }));
  const left = plugin("esquerda");
  left.actions![0]!.side = "left";
  vi.spyOn(api, "plugins").mockResolvedValue([plugin("um"), left]);
  vi.spyOn(api, "pluginAction").mockImplementation(async (id) => ({ text: `Conteúdo ${id}`, fields: {} }));
  renderApp();
  await waitFor(() => expect(api.plugins).toHaveBeenCalled());
  act(() => { toolWindows.show("plugins"); toolWindows.show("pluginsLeft"); });
  const at = async (text: string) => (await screen.findByText(text)).closest<HTMLElement>("[data-tool-window]")!;
  expect((await at("Conteúdo um")).dataset.toolWindow).toBe("plugins");
  expect((await at("Conteúdo esquerda")).dataset.toolWindow).toBe("pluginsLeft");
});

const button = (name: string) => document.querySelector<HTMLElement>(`[data-stripe-key="plugins/${name}/tela"]`)!;

test("as telas do mesmo lado empilham: cada botão da faixa abre e fecha a sua", async () => {
  const view = within(await openWindow(true));
  fireEvent.click(button("dois"));
  expect(await view.findByText("Conteúdo dois")).toBeTruthy();
  expect(view.getByText("Conteúdo um")).toBeTruthy();
  expect(view.getByRole("separator")).toBeTruthy();
  expect(button("um").getAttribute("aria-pressed")).toBe("true");
  expect(JSON.parse(localStorage.getItem("av.layout.pluginWindows")!)).toEqual({ plugins: ["um/tela", "dois/tela"] });

  fireEvent.click(button("um"));
  await waitFor(() => expect(view.queryByText("Conteúdo um")).toBeNull());
  expect(view.getByText("Conteúdo dois")).toBeTruthy();
  expect(view.queryByRole("separator")).toBeNull();

  // A última fecha a janela, e ela volta na próxima vez.
  fireEvent.click(button("dois"));
  await waitFor(() => expect(screen.queryByText("Conteúdo dois")).toBeNull());
  act(() => toolWindows.show("plugins"));
  expect(await screen.findByText("Conteúdo dois")).toBeTruthy();
  expect(screen.queryByText("Conteúdo um")).toBeNull();
});

test("abrir a segunda não remonta a primeira, e o cabeçalho fecha uma delas", async () => {
  const view = within(await openWindow(true));
  const first = view.getByText("Conteúdo um");
  fireEvent.click(button("dois"));
  await view.findByText("Conteúdo dois");
  expect(view.getByText("Conteúdo um")).toBe(first);
  fireEvent.click(view.getByRole("button", { name: "Fechar Tela dois" }));
  await waitFor(() => expect(view.queryByText("Conteúdo dois")).toBeNull());
  expect(view.getByText("Conteúdo um")).toBe(first);
});

test("com o empilhamento desligado, abrir uma fecha a outra", async () => {
  const view = within(await openWindow(true, { pluginWindowStack: false }));
  fireEvent.click(button("dois"));
  expect(await view.findByText("Conteúdo dois")).toBeTruthy();
  expect(view.queryByText("Conteúdo um")).toBeNull();
  expect(button("um").getAttribute("aria-pressed")).toBe("false");
});
