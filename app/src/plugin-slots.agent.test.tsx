import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/lib/i18n";
import { api, type PluginAction, type PluginInfo } from "@/api";
import { en, pt } from "@/locales/foundation";
import {
  MessageActions,
  PluginChatBanner,
  PluginChatHeader,
  PluginComposerChips,
  PluginComposerToolbar,
  PluginSettingsSection,
  PluginTaskDetails,
  TurnFooterButtons,
  useContributions,
} from "@/components/PluginSurfaces";
import { UserSettingsContext } from "@/lib/settings-context";
import { DEFAULT_SETTINGS } from "@/lib/user-settings";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <UserSettingsContext.Provider value={DEFAULT_SETTINGS}>{ui}</UserSettingsContext.Provider>
    </QueryClientProvider>,
  );
}

const DEMO_PLUGIN: PluginInfo = {
  id: "demo",
  status: "enabled",
  dir: "/plugins/demo",
  has_settings: false,
  enabled: true,
  changes: [],
  runtime: { state: "running" } as unknown as PluginInfo["runtime"],
  actions: [
    { id: "deploy", label: "Deploy", location: "task_details", icon: "globe", badge: true },
    { id: "prompts", label: "Prompts", location: "composer_toolbar", icon: "notebook" },
    { id: "env", label: "Ambiente", location: "composer_chip", icon: "globe", badge: true },
    { id: "export", label: "Exportar", location: "chat_header", icon: "pencil_ruler", badge: true },
    { id: "alert", label: "Alerta CI", location: "chat_banner", icon: "search" },
    { id: "memorize", label: "Salvar memória", location: "turn_footer", icon: "notebook" },
    { id: "sync", label: "Sincronização", location: "settings_section", icon: "puzzle" },
  ],
};

beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
  vi.spyOn(api, "plugins").mockResolvedValue([DEMO_PLUGIN]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("renderiza os 6 slots de conversa e envia surface correta ao daemon", async () => {
  const calls: { action: string; surface?: string; screen?: boolean }[] = [];
  vi.spyOn(api, "pluginAction").mockImplementation(async (_plugin, action, _taskId, isScreen, _interaction, context) => {
    calls.push({ action, surface: context && "surface" in context ? context.surface : undefined, screen: isScreen });
    if (action === "deploy") return { text: "Staging OK", fields: {}, badge: 2 };
    if (action === "env") return { text: "db: prod-ro", fields: {}, badge: 1 };
    if (action === "alert") return { text: "CI quebrado nesta branch", fields: {} };
    if (action === "export") return { text: "Pronto para exportar", fields: {}, badge: 3 };
    if (action === "prompts") return { text: "Escolha um prompt", fields: {} };
    if (action === "memorize") return { text: "Decisão salva", fields: {} };
    return { text: "", fields: {} };
  });

  const insert = vi.fn();
  wrap(
    <div>
      <PluginTaskDetails task="t1" />
      <PluginComposerToolbar task="t1" insert={insert} />
      <PluginComposerChips task="t1" insert={insert} />
      <PluginChatHeader task="t1" insert={insert} />
      <PluginChatBanner task="t1" insert={insert} />
      <MessageActions task="t1">
        <TurnFooterButtons text="Resumo do turno" />
      </MessageActions>
    </div>,
  );

  // task_details + composer_chip + chat_banner renderizam automaticamente
  expect(await screen.findByText("Staging OK")).toBeTruthy();
  expect(await screen.findByText("db: prod-ro")).toBeTruthy();
  expect(await screen.findByText("CI quebrado nesta branch")).toBeTruthy();

  // chat_header e composer_toolbar abrem o drawer ao clicar
  fireEvent.click(screen.getByRole("button", { name: "Prompts" }));
  expect(await screen.findByText("Escolha um prompt")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Exportar" }));
  expect(await screen.findByText("Pronto para exportar")).toBeTruthy();

  // turn_footer chama ui/action com surface: "turn_footer"
  fireEvent.click(screen.getByRole("button", { name: "Salvar memória" }));
  await waitFor(() => {
    expect(calls.some((c) => c.action === "memorize" && c.surface === "turn_footer" && c.screen === false)).toBe(true);
  });

  expect(calls.some((c) => c.action === "deploy" && c.surface === "task_details" && c.screen === true)).toBe(true);
  expect(calls.some((c) => c.action === "env" && c.surface === "composer_chip" && c.screen === true)).toBe(true);
  expect(calls.some((c) => c.action === "alert" && c.surface === "chat_banner" && c.screen === true)).toBe(true);
  expect(calls.some((c) => c.action === "prompts" && c.surface === "composer_toolbar" && c.screen === true)).toBe(true);
  expect(calls.some((c) => c.action === "export" && c.surface === "chat_header" && c.screen === true)).toBe(true);
});

test("settings_section consulta surface settings_section e renderiza conteúdo do plugin", async () => {
  const spy = vi.spyOn(api, "pluginAction").mockResolvedValue({ text: "Regras de sincronização ativas", fields: {} });
  function Host() {
    const sections = useContributions("settings_section");
    return <>{sections.map((item) => <PluginSettingsSection key={item.key} item={item} />)}</>;
  }
  wrap(<Host />);
  expect(await screen.findByText("Regras de sincronização ativas")).toBeTruthy();
  expect(spy).toHaveBeenCalledWith("demo", "sync", undefined, true, undefined, { surface: "settings_section" });
});

test("a pílula e a faixa sem conteúdo não ocupam lugar, e o que muda no plugin aparece sozinho", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let text = "";
    vi.spyOn(api, "pluginAction").mockImplementation(async () => ({ text, fields: {} }));
    const { container } = wrap(<>
      <PluginComposerChips task="t1" insert={vi.fn()} />
      <PluginChatBanner task="t1" insert={vi.fn()} />
    </>);
    await waitFor(() => expect(api.pluginAction).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "Ambiente" })).toBeNull();
    expect([...container.children].every((slot) => slot.childNodes.length === 0 && slot.classList.contains("empty:hidden"))).toBe(true);
    text = "CI quebrado";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await screen.findByRole("button", { name: "Ambiente" })).toBeTruthy();
    expect(screen.getByRole("status", { name: "Alerta CI" }).textContent).toContain("CI quebrado");
  } finally {
    vi.useRealTimers();
  }
});

test("turn_footer corta o texto pelo limite de bytes do daemon", async () => {
  const spy = vi.spyOn(api, "pluginAction").mockResolvedValue({ text: "ok", fields: {} });
  wrap(<MessageActions task="t1"><TurnFooterButtons text={"a" + "ção".repeat(2000)} /></MessageActions>);
  fireEvent.click(await screen.findByRole("button", { name: "Salvar memória" }));
  await waitFor(() => expect(spy).toHaveBeenCalled());
  const sent = spy.mock.calls[0][4]!.values.text;
  expect(new TextEncoder().encode(sent).length).toBeLessThanOrEqual(4096);
  expect(sent.length).toBeGreaterThan(2400);
  expect(sent).not.toContain("\uFFFD");
});

test("todo lugar em que um plugin aparece tem nome na aprovação e na loja", () => {
  // Uma `location` nova no daemon precisa de um rótulo aqui: sem ele, a tela mostraria a chave.
  const places: Record<PluginAction["location"], true> = {
    palette: true, task: true, screen: true, dashboard: true, chat: true, message: true, project: true, file: true, session: true,
    task_details: true, composer_toolbar: true, composer_chip: true, chat_header: true, chat_banner: true, turn_footer: true, settings_section: true,
  };
  for (const texts of [en, pt]) for (const place of Object.keys(places)) expect(texts).toHaveProperty([`plugins.approve.where.${place}`]);
});
