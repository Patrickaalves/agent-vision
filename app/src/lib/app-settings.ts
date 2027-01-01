// Acesso ao arquivo de preferências compartilhadas (`app-settings.json`) e à foto (`app-wallpaper`), ADR 0127.
// Com o Tauri na página, fala pelos comandos do shell; sem ele, pelo `/__av/` do servidor do Vite.
// Sem nenhum dos dois (ou com um shell antigo sem os comandos), a origem segue só com a cópia local.
import { tauri } from "@/lib/tauri";

export type SettingsFound = "ok" | "copy" | "none";

/** Resposta das operações de preferências; `settings` é o conteúdo depois da operação. */
export interface SettingsState {
  found: SettingsFound;
  settings: Record<string, unknown>;
  version: string | null;
  wallpaper: string | null;
  added?: string[];
}

export interface SettingsVersion {
  version: string | null;
  wallpaper: string | null;
}

export interface WallpaperData {
  version: string | null;
  type: string | null;
  data: string | null;
}

export interface WallpaperReplaceResult {
  version: string | null;
  written: boolean;
}

export interface WallpaperRemoveResult {
  version: string | null;
  written: true;
}

/** Os códigos do contrato. `invalid`, `too_large`, `unsupported`, `busy` e `io`. */
export type SettingsErrorCode = "invalid" | "too_large" | "unsupported" | "busy" | "io";

const ERROR_CODES: readonly SettingsErrorCode[] = ["invalid", "too_large", "unsupported", "busy", "io"];
export function isSettingsErrorCode(value: unknown): value is SettingsErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

/** Recusa do gravador, com o código do contrato. `message` é para o log; a tela traduz pelo código. */
export class SettingsFileError extends Error {
  readonly code: SettingsErrorCode;
  constructor(code: SettingsErrorCode, message: string) {
    super(message);
    this.name = "SettingsFileError";
    this.code = code;
  }
}

/** Não há gravador atrás desta origem (shell antigo, Vite sem o plugin, página fora do servidor). */
export class SettingsBackendUnavailable extends Error {
  constructor(message = "gravador de preferências indisponível") {
    super(message);
    this.name = "SettingsBackendUnavailable";
  }
}

export interface SettingsAccess {
  readonly kind: "tauri" | "vite";
  /** Depois da primeira resposta inequívoca de ausência, a origem inteira fica só com a cópia local. */
  readonly unavailable: boolean;
  read(): Promise<SettingsState>;
  version(): Promise<SettingsVersion>;
  merge(set: Record<string, unknown>): Promise<SettingsState>;
  fill(set: Record<string, unknown>): Promise<SettingsState>;
  wallpaperRead(): Promise<WallpaperData>;
  wallpaperReplace(data: string, onlyIfAbsent?: boolean): Promise<WallpaperReplaceResult>;
  wallpaperRemove(): Promise<WallpaperRemoveResult>;
}

type Desktop = NonNullable<ReturnType<typeof tauri>>;

export interface SettingsAccessDeps {
  desktop?: Desktop | null;
  fetch?: typeof fetch;
  /** `false` desliga o caminho do Vite (usado para simular `vite preview`/sem servidor). */
  vite?: boolean;
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isVersion = (value: unknown) => value === null || typeof value === "string";

function isState(value: unknown): value is SettingsState {
  if (!isObject(value)) return false;
  return (value.found === "ok" || value.found === "copy" || value.found === "none")
    && isObject(value.settings)
    && isVersion(value.version)
    && isVersion(value.wallpaper)
    && (value.added === undefined || (Array.isArray(value.added) && value.added.every((entry) => typeof entry === "string")));
}

function isVersionState(value: unknown): value is SettingsVersion {
  return isObject(value) && isVersion(value.version) && isVersion(value.wallpaper);
}

function isWallpaperData(value: unknown): value is WallpaperData {
  return isObject(value) && isVersion(value.version)
    && (value.type === null || typeof value.type === "string")
    && (value.data === null || typeof value.data === "string");
}

function isWallpaperReplaceResult(value: unknown): value is WallpaperReplaceResult {
  return isObject(value) && isVersion(value.version) && typeof value.written === "boolean";
}

function isWallpaperRemoveResult(value: unknown): value is WallpaperRemoveResult {
  return isObject(value) && isVersion(value.version) && value.written === true;
}

export function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (isObject(error) && typeof error.message === "string") return error.message;
  return String(error ?? "");
}

/** `{ code, message }` devolvido pelo comando do Tauri ou pelo corpo HTTP do Vite. */
function remoteRefusal(error: unknown): { code: string; message: string } | null {
  if (!isObject(error) || typeof error.code !== "string") return null;
  return { code: error.code, message: typeof error.message === "string" ? error.message : "" };
}

/** O Tauri recusa um comando que o shell antigo não tem com o texto `Command <nome> not found`. */
function isMissingCommand(error: unknown, command: string): boolean {
  return messageOf(error).trim() === `Command ${command} not found`;
}

type SettingsCommand =
  | "app_settings_read"
  | "app_settings_version"
  | "app_settings_merge"
  | "app_settings_fill"
  | "app_wallpaper_read"
  | "app_wallpaper_replace"
  | "app_wallpaper_remove";

type SettingsCall = <T>(
  command: SettingsCommand,
  args: Record<string, unknown> | undefined,
  valid: (value: unknown) => value is T,
) => Promise<T>;

function accessFrom(kind: SettingsAccess["kind"], state: { unavailable: boolean }, call: SettingsCall): SettingsAccess {
  return {
    kind,
    get unavailable() { return state.unavailable; },
    read: () => call("app_settings_read", undefined, isState),
    version: () => call("app_settings_version", undefined, isVersionState),
    merge: (set) => call("app_settings_merge", { set }, isState),
    fill: (set) => call("app_settings_fill", { set }, isState),
    wallpaperRead: () => call("app_wallpaper_read", undefined, isWallpaperData),
    wallpaperReplace: (data, onlyIfAbsent) => call(
      "app_wallpaper_replace",
      onlyIfAbsent === undefined ? { data } : { data, onlyIfAbsent },
      isWallpaperReplaceResult,
    ),
    wallpaperRemove: () => call("app_wallpaper_remove", undefined, isWallpaperRemoveResult),
  };
}

function createTauriAccess(desktop: Desktop): SettingsAccess {
  const state = { unavailable: false };

  async function call<T>(command: SettingsCommand, args: Record<string, unknown> | undefined, valid: (value: unknown) => value is T): Promise<T> {
    if (state.unavailable) throw new SettingsBackendUnavailable();
    let raw: unknown;
    try {
      raw = args === undefined
        ? await desktop.core.invoke<unknown>(command)
        : await desktop.core.invoke<unknown>(command, args);
    } catch (error) {
      const refusal = remoteRefusal(error);
      if (refusal) {
        if (isSettingsErrorCode(refusal.code)) {
          throw new SettingsFileError(refusal.code, refusal.message);
        }
        throw new SettingsFileError("invalid", refusal.message || `recusa desconhecida: ${refusal.code}`);
      }
      if (isMissingCommand(error, command)) {
        state.unavailable = true;
        throw new SettingsBackendUnavailable(messageOf(error));
      }
      // Uma recusa sem `code` (argumento que nem virou JSON) conta como `invalid`.
      throw new SettingsFileError("invalid", messageOf(error));
    }
    if (!valid(raw)) {
      throw new SettingsFileError("io", `resposta inválida de ${command}`);
    }
    return raw;
  }

  return accessFrom("tauri", state, call);
}

const VITE_ROUTES: Record<SettingsCommand, { path: string; method: "GET" | "POST" | "PUT" | "DELETE" }> = {
  app_settings_read: { path: "/__av/app-settings", method: "GET" },
  app_settings_version: { path: "/__av/app-settings/version", method: "GET" },
  app_settings_merge: { path: "/__av/app-settings/merge", method: "POST" },
  app_settings_fill: { path: "/__av/app-settings/fill", method: "POST" },
  app_wallpaper_read: { path: "/__av/app-wallpaper", method: "GET" },
  app_wallpaper_replace: { path: "/__av/app-wallpaper", method: "PUT" },
  app_wallpaper_remove: { path: "/__av/app-wallpaper", method: "DELETE" },
};

function createViteAccess(doFetch: typeof fetch): SettingsAccess {
  const state = { unavailable: false };

  async function call<T>(command: SettingsCommand, args: Record<string, unknown> | undefined, valid: (value: unknown) => value is T): Promise<T> {
    if (state.unavailable) throw new SettingsBackendUnavailable();
    const route = VITE_ROUTES[command];
    const init: RequestInit = route.method === "GET" || route.method === "DELETE"
      ? { method: route.method }
      : { method: route.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(args ?? {}) };
    let response: Response;
    try {
      response = await doFetch(route.path, init);
    } catch (error) {
      throw new SettingsFileError("io", messageOf(error) || "sem resposta do Vite");
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new SettingsFileError("io", messageOf(error) || "sem resposta do Vite");
    }
    let payload: unknown = null;
    let parsed = false;
    try {
      payload = JSON.parse(text);
      parsed = true;
    } catch {
      parsed = false;
    }
    if (!response.ok) {
      const refusal = parsed ? remoteRefusal(payload) : null;
      if (refusal && isSettingsErrorCode(refusal.code)) {
        throw new SettingsFileError(refusal.code, refusal.message);
      }
      // Só rota ausente (404/405) e a recusa do plugin (403 `forbidden`) provam que não há gravador aqui.
      if (response.status === 404 || response.status === 405 || (response.status === 403 && refusal?.code === "forbidden")) {
        state.unavailable = true;
        throw new SettingsBackendUnavailable(refusal?.message || `HTTP ${response.status}`);
      }
      throw new SettingsFileError("io", refusal?.message || `HTTP ${response.status}`);
    }
    if (!parsed) {
      // 200 com HTML (o `vite preview`): não há plugin nem gravador atrás desta origem.
      if (/text\/html/i.test(response.headers.get("Content-Type") ?? "") || text.trimStart().startsWith("<")) {
        state.unavailable = true;
        throw new SettingsBackendUnavailable("resposta fora do contrato de preferências");
      }
      throw new SettingsFileError("io", "resposta fora do contrato de preferências");
    }
    if (!valid(payload)) {
      throw new SettingsFileError("io", "resposta fora do contrato de preferências");
    }
    return payload;
  }

  return accessFrom("vite", state, call);
}

/** Escolhe o gravador conforme a página: Tauri primeiro; sem ele, o servidor do Vite. */
export function createSettingsAccess(deps: SettingsAccessDeps = {}): SettingsAccess | null {
  const desktop = "desktop" in deps ? deps.desktop : tauri();
  if (desktop) return createTauriAccess(desktop);
  if (deps.vite === false) return null;
  const doFetch = deps.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  if (!doFetch) return null;
  return createViteAccess(doFetch);
}

export function settingsAccess(): SettingsAccess | null {
  return createSettingsAccess();
}
