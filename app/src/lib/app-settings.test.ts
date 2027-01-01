import { afterEach, describe, expect, test, vi } from "vitest";

// Este arquivo testa o acesso de verdade, não o acesso nulo padrão dos testes.
vi.unmock("@/lib/app-settings");

import {
  SettingsBackendUnavailable,
  SettingsFileError,
  createSettingsAccess,
  settingsAccess,
} from "@/lib/app-settings";

const state = { found: "ok" as const, settings: { theme: "dark" }, version: "v1", wallpaper: null };
const version = { version: "v1", wallpaper: "w1" };
const wallpaper = { version: "w1", type: "image/png", data: "AAAA" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function desktop(invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>) {
  return { core: { invoke: vi.fn(invoke) } };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("acesso pelo Tauri", () => {
  test("usa os comandos do shell e as chaves do contrato", async () => {
    const shell = desktop(async (command) => {
      if (command === "app_settings_read" || command === "app_settings_merge" || command === "app_settings_fill") {
        return command === "app_settings_fill" ? { ...state, added: ["accent"] } : state;
      }
      if (command === "app_settings_version") return version;
      if (command === "app_wallpaper_read") return wallpaper;
      if (command === "app_wallpaper_replace") return { version: "w2", written: true };
      if (command === "app_wallpaper_remove") return { version: null, written: true };
      throw new Error(`comando inesperado: ${command}`);
    });
    const access = createSettingsAccess({ desktop: shell as never, vite: false })!;
    expect(access.kind).toBe("tauri");
    expect(await access.read()).toMatchObject({ found: "ok", settings: { theme: "dark" } });
    expect(await access.version()).toEqual(version);
    expect(await access.merge({ theme: "light" })).toEqual(state);
    expect(await access.fill({ accent: "pink" })).toMatchObject({ added: ["accent"] });
    expect(await access.wallpaperRead()).toEqual(wallpaper);
    expect(await access.wallpaperReplace("AAAA", true)).toEqual({ version: "w2", written: true });
    expect(await access.wallpaperRemove()).toEqual({ version: null, written: true });
    expect(shell.core.invoke).toHaveBeenCalledWith("app_settings_merge", { set: { theme: "light" } });
    expect(shell.core.invoke).toHaveBeenCalledWith("app_settings_fill", { set: { accent: "pink" } });
    expect(shell.core.invoke).toHaveBeenCalledWith("app_wallpaper_replace", { data: "AAAA", onlyIfAbsent: true });
  });

  test("mantém o código do erro do contrato e trata recusa sem código como invalid", async () => {
    const busy = desktop(async () => { throw { code: "busy", message: "trava" }; });
    const access = createSettingsAccess({ desktop: busy as never, vite: false })!;
    await expect(access.merge({ theme: "dark" })).rejects.toMatchObject({ name: "SettingsFileError", code: "busy" });
    const raw = desktop(async () => { throw "argumento inválido"; });
    const accessRaw = createSettingsAccess({ desktop: raw as never, vite: false })!;
    await expect(accessRaw.read()).rejects.toBeInstanceOf(SettingsFileError);
    await expect(accessRaw.read()).rejects.toMatchObject({ code: "invalid" });
  });

  test("shell antigo sem os comandos deixa o acesso indisponível e não derruba a tela", async () => {
    const old = desktop(async () => { throw "Command app_settings_read not found"; });
    const access = createSettingsAccess({ desktop: old as never, vite: false })!;
    await expect(access.read()).rejects.toBeInstanceOf(SettingsBackendUnavailable);
    expect(access.unavailable).toBe(true);
    const malformed = createSettingsAccess({ desktop: desktop(async () => undefined) as never, vite: false })!;
    await expect(malformed.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "io" });
    expect(malformed.unavailable).toBe(false);
  });

  test("antes da primeira resposta boa, resposta quebrada no Tauri vira io e tenta de novo", async () => {
    let malformed = true;
    const shell = desktop(async (command) => {
      if (command !== "app_settings_read") throw new Error(`comando inesperado: ${command}`);
      return malformed ? undefined : state;
    });
    const access = createSettingsAccess({ desktop: shell as never, vite: false })!;
    await expect(access.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "io" });
    expect(access.unavailable).toBe(false);
    malformed = false;
    expect(await access.read()).toEqual(state);
  });

  test("só desliga o Tauri quando o comando chamado não existe", async () => {
    const wrong = createSettingsAccess({
      desktop: desktop(async () => { throw new Error("Command app_settings_merge not found"); }) as never,
      vite: false,
    })!;
    await expect(wrong.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "invalid" });
    expect(wrong.unavailable).toBe(false);

    const generic = createSettingsAccess({
      desktop: desktop(async () => { throw new Error("file not found"); }) as never,
      vite: false,
    })!;
    await expect(generic.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "invalid" });
    expect(generic.unavailable).toBe(false);

    const exact = createSettingsAccess({
      desktop: desktop(async (command) => { throw new Error(`Command ${command} not found`); }) as never,
      vite: false,
    })!;
    await expect(exact.read()).rejects.toBeInstanceOf(SettingsBackendUnavailable);
    expect(exact.unavailable).toBe(true);
  });
});

describe("acesso pelo Vite", () => {
  test("usa os caminhos e métodos HTTP do contrato", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push([url, init]);
      if (url === "/__av/app-settings") return jsonResponse(state);
      if (url === "/__av/app-settings/version") return jsonResponse(version);
      if (url === "/__av/app-settings/merge") return jsonResponse(state);
      if (url === "/__av/app-settings/fill") return jsonResponse({ ...state, added: ["accent"] });
      if (url === "/__av/app-wallpaper" && init?.method === "GET") return jsonResponse(wallpaper);
      if (url === "/__av/app-wallpaper" && init?.method === "PUT") return jsonResponse({ version: "w2", written: true });
      if (url === "/__av/app-wallpaper" && init?.method === "DELETE") return jsonResponse({ version: null, written: true });
      return jsonResponse({ code: "not_found", message: "?" }, 404);
    }) as unknown as typeof fetch;
    const access = createSettingsAccess({ desktop: null, fetch: fakeFetch })!;
    expect(access.kind).toBe("vite");
    expect(await access.read()).toEqual(state);
    expect(await access.version()).toEqual(version);
    expect(await access.merge({ theme: "light" })).toEqual(state);
    expect(await access.fill({ accent: "pink" })).toMatchObject({ added: ["accent"] });
    expect(await access.wallpaperRead()).toEqual(wallpaper);
    expect(await access.wallpaperReplace("AAAA", false)).toEqual({ version: "w2", written: true });
    expect(await access.wallpaperRemove()).toEqual({ version: null, written: true });
    const merge = calls.find(([url]) => url === "/__av/app-settings/merge");
    expect(merge?.[1]).toMatchObject({ method: "POST", headers: { "Content-Type": "application/json" } });
    expect(JSON.parse(String(merge?.[1]?.body))).toEqual({ set: { theme: "light" } });
    expect(calls.find(([url, init]) => url === "/__av/app-wallpaper" && init?.method === "PUT")?.[1]?.body)
      .toBe(JSON.stringify({ data: "AAAA", onlyIfAbsent: false }));
  });

  test("traduz os erros HTTP do contrato e some quando não há plugin", async () => {
    const busy = vi.fn(async () => jsonResponse({ code: "busy", message: "trava" }, 503)) as unknown as typeof fetch;
    const access = createSettingsAccess({ desktop: null, fetch: busy })!;
    await expect(access.read()).rejects.toMatchObject({ code: "busy" });
    expect((await createSettingsAccess({ desktop: null, fetch: busy })!.read().catch((e: unknown) => e)) instanceof SettingsFileError).toBe(true);

    const html = vi.fn(async () => new Response("<html>preview</html>", { status: 200, headers: { "Content-Type": "text/html" } })) as unknown as typeof fetch;
    const preview = createSettingsAccess({ desktop: null, fetch: html })!;
    await expect(preview.read()).rejects.toBeInstanceOf(SettingsBackendUnavailable);
    expect(preview.unavailable).toBe(true);

    const absent = vi.fn(async () => jsonResponse({ code: "forbidden", message: "host" }, 403)) as unknown as typeof fetch;
    const denied = createSettingsAccess({ desktop: null, fetch: absent })!;
    await expect(denied.read()).rejects.toBeInstanceOf(SettingsBackendUnavailable);

    const network = vi.fn(async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    const down = createSettingsAccess({ desktop: null, fetch: network })!;
    await expect(down.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "io" });
    expect(down.unavailable).toBe(false);
  });

  test("antes da primeira resposta boa, falhas que não são ausência viram io e a próxima conferência tenta de novo", async () => {
    let mode: "network" | "500" | "503" | "json" | "ok" = "network";
    const fakeFetch = vi.fn(async () => {
      if (mode === "network") throw new TypeError("Failed to fetch");
      if (mode === "500") return new Response("erro interno", { status: 500 });
      if (mode === "503") return new Response("ocupado", { status: 503 });
      if (mode === "json") return jsonResponse({ foo: "bar" });
      return jsonResponse(state);
    }) as unknown as typeof fetch;
    const access = createSettingsAccess({ desktop: null, fetch: fakeFetch })!;

    await expect(access.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "io" });
    expect(access.unavailable).toBe(false);
    for (const next of ["500", "503", "json"] as const) {
      mode = next;
      await expect(access.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "io" });
      expect(access.unavailable).toBe(false);
    }
    mode = "ok";
    expect(await access.read()).toEqual(state);
  });

  test("200 vazio ou JSON cortado vira io e não desliga o acesso", async () => {
    for (const makeBroken of [
      () => new Response("", { status: 200 }),
      () => new Response('{"found":"ok"', { status: 200, headers: { "Content-Type": "application/json" } }),
    ]) {
      let broken = true;
      const fakeFetch = vi.fn(async () => (broken ? makeBroken() : jsonResponse(state))) as unknown as typeof fetch;
      const access = createSettingsAccess({ desktop: null, fetch: fakeFetch })!;
      await expect(access.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "io" });
      expect(access.unavailable).toBe(false);
      broken = false;
      expect(await access.read()).toEqual(state);
    }
  });

  test("só 404, 405 e o 403 forbidden do plugin desligam o Vite; os outros 4xx viram io", async () => {
    for (const status of [400, 403, 408, 413, 415, 429]) {
      const refused = vi.fn(async () => new Response("recusa", { status })) as unknown as typeof fetch;
      const access = createSettingsAccess({ desktop: null, fetch: refused })!;
      await expect(access.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "io" });
      expect(access.unavailable).toBe(false);
    }
  });

  test("só desliga o Vite diante de ausência inequívoca", async () => {
    for (const status of [404, 405]) {
      const missing = vi.fn(async () => new Response("rota ausente", { status })) as unknown as typeof fetch;
      const access = createSettingsAccess({ desktop: null, fetch: missing })!;
      await expect(access.read()).rejects.toBeInstanceOf(SettingsBackendUnavailable);
      expect(access.unavailable).toBe(true);
    }
    const contract = vi.fn(async () => jsonResponse({ code: "busy", message: "trava" }, 404)) as unknown as typeof fetch;
    const withContract = createSettingsAccess({ desktop: null, fetch: contract })!;
    await expect(withContract.read()).rejects.toMatchObject({ name: "SettingsFileError", code: "busy" });
    expect(withContract.unavailable).toBe(false);
  });

  test("depois de conhecido, um erro de rede do Vite é io e mantém o acesso", async () => {
    let first = true;
    const flaky = vi.fn(async () => {
      if (first) { first = false; return jsonResponse(state); }
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const access = createSettingsAccess({ desktop: null, fetch: flaky })!;
    expect(await access.read()).toEqual(state);
    await expect(access.merge({ theme: "light" })).rejects.toMatchObject({ code: "io" });
    expect(access.unavailable).toBe(false);
  });
});

test("sem Tauri escolhe o Vite, e sem nenhum dos dois devolve null", () => {
  expect(settingsAccess()).not.toBeNull();
  expect(createSettingsAccess({ desktop: null, vite: false })).toBeNull();
  vi.stubGlobal("__TAURI__", desktop(async () => state));
  expect(settingsAccess()?.kind).toBe("tauri");
});
