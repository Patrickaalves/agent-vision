import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

// Este arquivo exercita o gravador de verdade (Tauri e Vite), não o acesso nulo padrão dos testes.
vi.unmock("@/lib/app-settings");
import { toast } from "@ui-sdk/react/toast";
import { openTab, renderApp, resetSettingsTest, setupDaemon } from "@/test/settings-app";
import { loadUserSettings } from "@/lib/user-settings";
import { SETTINGS_PENDING_PREFIX } from "@/lib/settings-pending";
import { SETTINGS_BEFORE_FILE_KEY, SETTINGS_PREFS_MIGRATED_KEY } from "@/lib/settings-migration";
import { defaultLayout, placesOf, toolWindows } from "@/lib/tool-windows";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface SettingsSnapshot {
  found: "ok" | "copy" | "none";
  settings: Record<string, unknown>;
  version: string | null;
  wallpaper: string | null;
}

interface SettingsFile {
  read(): SettingsSnapshot;
  versionState(): { version: string | null; wallpaper: string | null };
  merge(set: Record<string, unknown>): SettingsSnapshot;
  fill(set: Record<string, unknown>): SettingsSnapshot & { added: string[] };
  readonly settings: Record<string, unknown>;
  readonly version: string | null;
  readonly wallpaper: string | null;
  setExternal(next: Record<string, unknown>): void;
  setWallpaper(next: string | null): void;
}

function makeFile(initial?: Record<string, unknown>): SettingsFile {
  let settings: Record<string, unknown> = initial ? clone(initial) : {};
  let present = initial !== undefined;
  let version: string | null = present ? "v1" : null;
  let wallpaper: string | null = null;
  let seq = present ? 1 : 0;
  const nextVersion = () => `v${++seq}`;
  const snapshot = (found: SettingsSnapshot["found"]): SettingsSnapshot => ({
    found, settings: clone(settings), version, wallpaper,
  });
  return {
    read: () => snapshot(present ? "ok" : "none"),
    versionState: () => ({ version, wallpaper }),
    merge(set: Record<string, unknown>) {
      const found = present ? "ok" : "none";
      let changed = false;
      for (const [key, value] of Object.entries(set)) {
        if (JSON.stringify(settings[key]) !== JSON.stringify(value)) {
          settings[key] = clone(value);
          changed = true;
        }
      }
      if (!present && Object.keys(set).length > 0) { present = true; changed = true; }
      if (changed) version = nextVersion();
      return snapshot(found);
    },
    fill(set: Record<string, unknown>) {
      const found = present ? "ok" : "none";
      const added: string[] = [];
      for (const [key, value] of Object.entries(set)) {
        if (!(key in settings)) { settings[key] = clone(value); added.push(key); }
      }
      if (added.length > 0) { present = true; version = nextVersion(); }
      return { ...snapshot(found), added };
    },
    get settings() { return settings; },
    get version() { return version; },
    get wallpaper() { return wallpaper; },
    setExternal(next: Record<string, unknown>) {
      settings = clone(next);
      present = true;
      version = nextVersion();
    },
    setWallpaper(next: string | null) { wallpaper = next; },
  };
}

function resolveFile(input?: Record<string, unknown> | SettingsFile): SettingsFile {
  return input && typeof (input as SettingsFile).read === "function"
    ? (input as SettingsFile)
    : makeFile(input as Record<string, unknown> | undefined);
}

function setupTauri(initial?: Record<string, unknown> | SettingsFile) {
  const file = resolveFile(initial);
  let mergeFailure: { code: string; message: string } | null = null;
  let readFailure: { code: string; message: string } | null = null;
  const calls: { command: string; args?: Record<string, unknown> }[] = [];
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "app_settings_read" && readFailure) throw readFailure;
    if (command === "app_settings_merge" && mergeFailure) throw mergeFailure;
    switch (command) {
      case "daemon_token": return "segredo";
      case "daemon_embedded": return false;
      case "tray_set": return false;
      case "app_settings_read": return file.read();
      case "app_settings_version": return file.versionState();
      case "app_settings_merge": return file.merge((args?.set ?? {}) as Record<string, unknown>);
      case "app_settings_fill": return file.fill((args?.set ?? {}) as Record<string, unknown>);
      case "app_wallpaper_read": return { version: file.wallpaper, type: file.wallpaper ? "image/png" : null, data: file.wallpaper ? "AAAA" : null };
      default: return undefined;
    }
  });
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  // Daemon parado: nenhum pedido HTTP da interface chega ao daemon.
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
  return {
    file,
    calls,
    invoke,
    failMerge(code = "io") { mergeFailure = { code, message: "falha simulada" }; },
    recoverMerge() { mergeFailure = null; },
    failRead(code = "io") { readFailure = { code, message: "falha simulada" }; },
    recoverRead() { readFailure = null; },
  };
}

function setupVite(initial?: Record<string, unknown> | SettingsFile) {
  const file = resolveFile(initial);
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("__TAURI__", undefined);
  const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (!url.startsWith("/__av/")) throw new TypeError("Failed to fetch");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as { set?: Record<string, unknown>; data?: string; onlyIfAbsent?: boolean } : null;
    calls.push({ url, method, body });
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url === "/__av/app-settings" && method === "GET") return json(file.read());
    if (url === "/__av/app-settings/version" && method === "GET") return json(file.versionState());
    if (url === "/__av/app-settings/merge" && method === "POST") return json(file.merge(body?.set ?? {}));
    if (url === "/__av/app-settings/fill" && method === "POST") return json(file.fill(body?.set ?? {}));
    if (url === "/__av/app-wallpaper" && method === "GET") return json({ version: file.wallpaper, type: null, data: null });
    return json({ code: "not_found", message: "?" });
  });
  vi.stubGlobal("fetch", fakeFetch);
  return { file, calls, fetch: fakeFetch };
}

afterEach(resetSettingsTest);

test("sem av.settings local, o app monta com os valores do arquivo", async () => {
  setupDaemon();
  localStorage.removeItem("av.settings");
  setupTauri({ theme: "dark", language: "pt-BR", accent: "pink" });
  renderApp();
  await waitFor(() => expect(document.documentElement.getAttribute("data-av-theme")).toBe("dark"));
  expect(document.documentElement.getAttribute("data-av-accent")).toBe("pink");
  expect(await screen.findByRole("button", { name: "Configurações" })).toBeTruthy();
  expect(document.documentElement.lang).toBe("pt-BR");
  expect(JSON.parse(localStorage.getItem("av.settings")!)).toMatchObject({ theme: "dark", language: "pt-BR", accent: "pink" });
});

test("uma mudança no arquivo atualiza tema e idioma na tela sem recarregar", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR", theme: "light" }));
  const daemon = setupTauri({ language: "pt-BR", theme: "light" });
  renderApp();
  await screen.findByRole("button", { name: "Configurações" });
  await waitFor(() => expect(localStorage.getItem(SETTINGS_PREFS_MIGRATED_KEY)).toBe("true"));
  expect(document.documentElement.getAttribute("data-av-theme")).toBe("light");

  daemon.file.setExternal({ language: "en", theme: "dark" });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(document.documentElement.getAttribute("data-av-theme")).toBe("dark"));
  expect(await screen.findByRole("button", { name: "Settings" })).toBeTruthy();
  expect(document.documentElement.lang).toBe("en");
});

test("leitura e gravação funcionam com o daemon parado", async () => {
  setupDaemon();
  localStorage.removeItem("av.settings");
  const daemon = setupTauri({ theme: "light", language: "pt-BR" });
  renderApp();
  expect(await screen.findByRole("button", { name: "Configurações" })).toBeTruthy();
  await waitFor(() => expect(document.documentElement.getAttribute("data-av-theme")).toBe("light"));
  expect(daemon.calls.some((call) => call.command === "app_settings_read")).toBe(true);
  // Abre as Configurações e muda uma preferência só com o arquivo.
  fireEvent.click(screen.getByRole("button", { name: "Configurações" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Configurações" }));
  openTab("Aparência");
  fireEvent.click(within(dialog.getByRole("radiogroup", { name: "Modo" })).getByRole("radio", { name: "Escuro" }));
  await waitFor(() => expect(document.documentElement.getAttribute("data-av-theme")).toBe("dark"));
  await waitFor(() => expect(daemon.calls.some((call) => call.command === "app_settings_merge")).toBe(true));
  await waitFor(() => expect(daemon.file.settings.theme).toBe("dark"));
});

test("falha ao salvar avisa uma vez em português e a mudança não se perde ao recarregar", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  const daemon = setupTauri({ language: "pt-BR", theme: "system" });
  const failed = vi.spyOn(toast, "error");
  const app = renderApp();
  fireEvent.click(await screen.findByRole("button", { name: "Configurações" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Configurações" }));
  openTab("Aparência");
  daemon.failMerge("io");
  failed.mockClear();
  const theme = within(dialog.getByRole("radiogroup", { name: "Modo" }));
  fireEvent.click(theme.getByRole("radio", { name: "Escuro" }));
  await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(failed.mock.calls[0]![0]).toBe("Não foi possível salvar as preferências");
  expect(document.documentElement.getAttribute("data-av-theme")).toBe("dark");
  expect([...Array(localStorage.length).keys()].map((index) => localStorage.key(index)))
    .toContainEqual(expect.stringMatching(new RegExp(`^${SETTINGS_PENDING_PREFIX}`)));

  // Recarrega: o pendente continua guardado e é gravado quando o arquivo volta a responder.
  app.unmount();
  daemon.recoverMerge();
  renderApp();
  expect(await screen.findByRole("button", { name: "Configurações" })).toBeTruthy();
  await waitFor(() => expect(daemon.file.settings.theme).toBe("dark"));
  await waitFor(() => expect(loadUserSettings().theme).toBe("dark"));
  const pending = [...Array(localStorage.length).keys()].map((index) => localStorage.key(index))
    .filter((key): key is string => !!key && key.startsWith(SETTINGS_PENDING_PREFIX));
  expect(pending).toEqual([]);
});

test("falha ao ler avisa sem falar em salvar", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  const daemon = setupTauri({ language: "pt-BR" });
  daemon.failRead();
  const failed = vi.spyOn(toast, "error");
  renderApp();
  await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(failed.mock.calls[0]![0]).toBe("Não foi possível ler as preferências");
  expect(failed.mock.calls[0]![1]).toMatchObject({ description: "O app segue com a cópia desta janela e tenta de novo em instantes." });
});

test("falha ao ler avisa em inglês", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "en" }));
  const daemon = setupTauri({ language: "en" });
  daemon.failRead();
  const failed = vi.spyOn(toast, "error");
  renderApp();
  await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(failed.mock.calls[0]![0]).toBe("Could not read your preferences");
});

test("campo recusado avisa que não será tentado de novo", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  const daemon = setupTauri({ language: "pt-BR", theme: "system" });
  const failed = vi.spyOn(toast, "error");
  renderApp();
  fireEvent.click(await screen.findByRole("button", { name: "Configurações" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Configurações" }));
  openTab("Aparência");
  daemon.failMerge("invalid");
  failed.mockClear();
  fireEvent.click(within(dialog.getByRole("radiogroup", { name: "Modo" })).getByRole("radio", { name: "Escuro" }));
  await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(failed.mock.calls[0]![0]).toBe("Esta mudança não foi salva");
  expect(failed.mock.calls[0]![1]).toMatchObject({ description: "O valor escolhido não foi aceito e não será tentado de novo. Escolha outro ou restaure o padrão." });
});

test("falha ao salvar avisa em inglês", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "en" }));
  const daemon = setupTauri({ language: "en", theme: "system" });
  const failed = vi.spyOn(toast, "error");
  renderApp();
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Settings" }));
  fireEvent.click(dialog.getByRole("tab", { name: "Appearance" }));
  daemon.failMerge("busy");
  failed.mockClear();
  fireEvent.click(within(dialog.getByRole("radiogroup", { name: "Mode" })).getByRole("radio", { name: "Dark" }));
  await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(failed.mock.calls[0]![0]).toBe("Could not save your preferences");
});

test("voltar um campo ao padrão grava o valor padrão pelo caminho do Vite", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  const vite = setupVite({ language: "pt-BR", theme: "system" });
  renderApp();
  fireEvent.click(await screen.findByRole("button", { name: "Configurações" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Configurações" }));
  openTab("Aparência");
  const theme = within(dialog.getByRole("radiogroup", { name: "Modo" }));
  fireEvent.click(theme.getByRole("radio", { name: "Escuro" }));
  await waitFor(() => expect(vite.file.settings.theme).toBe("dark"));
  fireEvent.click(dialog.getByRole("button", { name: "Restaurar o padrão: Modo" }));
  await waitFor(() => expect(vite.file.settings.theme).toBe("system"));
  const merges = vite.calls.filter((call) => call.url === "/__av/app-settings/merge");
  expect(merges.at(-1)?.body).toEqual({ set: { theme: "system" } });
  expect(document.documentElement.getAttribute("data-av-theme")).toBe("system");
});

test("voltar ao padrão pelo Vite vence a cópia local antiga já migrada no caminho do Tauri", async () => {
  setupDaemon();
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR" }));
  const vite = setupVite({ language: "pt-BR", theme: "system" });
  const app = renderApp();
  fireEvent.click(await screen.findByRole("button", { name: "Configurações" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Configurações" }));
  openTab("Aparência");
  const theme = within(dialog.getByRole("radiogroup", { name: "Modo" }));
  fireEvent.click(theme.getByRole("radio", { name: "Escuro" }));
  await waitFor(() => expect(vite.file.settings.theme).toBe("dark"));
  fireEvent.click(dialog.getByRole("button", { name: "Restaurar o padrão: Modo" }));
  await waitFor(() => expect(vite.file.settings.theme).toBe("system"));
  expect(document.documentElement.getAttribute("data-av-theme")).toBe("system");
  const file = vite.file;
  app.unmount();

  // Outra origem: localStorage limpo e a cópia local antiga da janela, já migrada, com "dark".
  localStorage.clear();
  const old = JSON.stringify({ language: "pt-BR", theme: "dark" });
  localStorage.setItem("av.settings", old);
  localStorage.setItem(SETTINGS_PREFS_MIGRATED_KEY, "true");
  localStorage.setItem(SETTINGS_BEFORE_FILE_KEY, JSON.stringify({ settings: old, done: true }));

  const daemon = setupTauri(file);
  renderApp();
  expect(await screen.findByRole("button", { name: "Configurações" })).toBeTruthy();
  await waitFor(() => expect(document.documentElement.getAttribute("data-av-theme")).toBe("system"));
  await waitFor(() => expect(JSON.parse(localStorage.getItem("av.settings")!)).toMatchObject({ theme: "system", language: "pt-BR" }));
  expect(daemon.file.settings.theme).toBe("system");
  expect(daemon.calls.filter((call) => call.command === "app_settings_merge")).toEqual([]);
});

test("a migração deixa a cópia antiga e a marca separada sem a foto", async () => {
  setupDaemon();
  const old = JSON.stringify({ language: "pt-BR", theme: "dark" });
  localStorage.setItem("av.settings", old);
  const daemon = setupTauri({ theme: "light" });
  renderApp();
  await waitFor(() => expect(daemon.file.settings).toMatchObject({ language: "pt-BR", theme: "light" }));
  expect(JSON.parse(localStorage.getItem(SETTINGS_BEFORE_FILE_KEY)!)).toEqual({ settings: old, done: false });
  expect(localStorage.getItem(SETTINGS_PREFS_MIGRATED_KEY)).toBe("true");
});

const stripe = (name: string) => within(screen.getByRole("group", { name }));

async function moveProjectTo(anchor: string) {
  fireEvent.click(screen.getByRole("button", { name: "Opções da janela Projetos" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Mover para" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: anchor }));
}

test("mover um ícone manda stripePlaces no merge", async () => {
  setupDaemon();
  const daemon = setupTauri({ language: "pt-BR" });
  renderApp();
  await screen.findByRole("button", { name: "Configurações" });
  await waitFor(() => expect(localStorage.getItem(SETTINGS_PREFS_MIGRATED_KEY)).toBe("true"));
  await moveProjectTo("Direita");
  const merges = () => daemon.calls.filter((call) => call.command === "app_settings_merge");
  await waitFor(() => expect(merges().some((call) => {
    const set = call.args?.set as Record<string, unknown> | undefined;
    return !!set && "stripePlaces" in set;
  })).toBe(true));
  const set = merges().at(-1)!.args?.set as Record<string, unknown>;
  expect(set.stripePlaces).toMatchObject({ windows: { projects: { anchor: "right" } } });
  expect(daemon.file.settings.stripePlaces).toMatchObject({ windows: { projects: { anchor: "right" } } });
});

test("um lugar novo vindo do arquivo muda o ícone de faixa sem recarregar e sem fechar o painel aberto", async () => {
  setupDaemon();
  const initial = placesOf(defaultLayout());
  const daemon = setupTauri({ language: "pt-BR", stripePlaces: initial });
  renderApp();
  await screen.findByRole("button", { name: "Configurações" });
  await waitFor(() => expect(localStorage.getItem(SETTINGS_PREFS_MIGRATED_KEY)).toBe("true"));
  const panel = screen.getByRole("complementary", { name: "Projetos" });
  const main = document.querySelector("[data-workbench-main]");
  expect(stripe("Esquerda").getByRole("button", { name: "Projetos" }).getAttribute("aria-pressed")).toBe("true");

  const next = {
    ...initial,
    windows: { ...initial.windows, projects: { ...initial.windows.projects!, anchor: "right" as const, order: 0 } },
  };
  daemon.file.setExternal({ language: "pt-BR", stripePlaces: next });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(stripe("Direita").getByRole("button", { name: "Projetos" })).toBeTruthy());
  expect(stripe("Esquerda").queryByRole("button", { name: "Projetos" })).toBeNull();
  expect(stripe("Direita").getByRole("button", { name: "Projetos" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("complementary", { name: "Projetos" })).toBe(panel);
  expect(document.querySelector("[data-workbench-main]")).toBe(main);
});

test("arquivo sem stripePlaces e lugar local mexido publica o lugar local", async () => {
  setupDaemon();
  toolWindows.reload();
  toolWindows.move("projects", "right", 0);
  const daemon = setupTauri({ language: "pt-BR" });
  renderApp();
  await waitFor(() => expect(daemon.file.settings.stripePlaces).toMatchObject({
    windows: { projects: { anchor: "right" } },
  }));
});

test("arquivo com stripePlaces ganha do lugar local e nada é publicado", async () => {
  setupDaemon();
  toolWindows.reload();
  toolWindows.move("projects", "right", 0);
  const daemon = setupTauri({ language: "pt-BR", stripePlaces: placesOf(defaultLayout()) });
  renderApp();
  await screen.findByRole("button", { name: "Configurações" });
  await waitFor(() => expect(stripe("Esquerda").getByRole("button", { name: "Projetos" })).toBeTruthy());
  expect(stripe("Direita").queryByRole("button", { name: "Projetos" })).toBeNull();
  expect(JSON.parse(localStorage.getItem("av.layout.windows")!).windows.projects.anchor).toBe("left");
  await waitFor(() => expect(localStorage.getItem(SETTINGS_PREFS_MIGRATED_KEY)).toBe("true"));
  // Deixa a abertura terminar (a pronta vem depois da foto) e uma conferência rodar.
  await act(async () => {
    for (let index = 0; index < 20; index++) await Promise.resolve();
  });
  const versions = () => daemon.calls.filter((call) => call.command === "app_settings_version").length;
  const before = versions();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(versions()).toBeGreaterThan(before));
  expect(daemon.calls.filter((call) => call.command === "app_settings_merge")).toEqual([]);
  const pending = [...Array(localStorage.length).keys()].map((index) => localStorage.key(index))
    .filter((key): key is string => !!key && key.startsWith(SETTINGS_PENDING_PREFIX));
  expect(pending).toEqual([]);
});
