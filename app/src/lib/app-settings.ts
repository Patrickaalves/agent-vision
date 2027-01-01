// Acesso ao arquivo de preferências compartilhadas (`app-settings.json`) e à foto (`app-wallpaper`), ADR 0119.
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

const isObject = (value: unknown): value is Record<string, unknown> =>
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

function messageOf(error: unknown): string {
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

/** O Tauri recusa um comando que o shell antigo não tem com um texto sem `code`. */
function isMissingCommand(error: unknown): boolean {
  const text = messageOf(error);
  return /not found|não existe|unknown command|command .* not/i.test(text);
}

function createTauriAccess(desktop: Desktop): SettingsAccess {
  let unavailable = false;
  let established = false;

  const markUnavailable = () => {
    unavailable = true;
  };

  async function invoke<T>(command: string, args: Record<string, unknown> | undefined, valid: (value: unknown) => value is T): Promise<T> {
    if (unavailable) throw new SettingsBackendUnavailable();
    let raw: unknown;
    try {
      raw = args === undefined
        ? await desktop.core.invoke<unknown>(command)
        : await desktop.core.invoke<unknown>(command, args);
    } catch (error) {
      const refusal = remoteRefusal(error);
      if (refusal) {
        if (isSettingsErrorCode(refusal.code)) {
          established = true;
          throw new SettingsFileError(refusal.code, refusal.message);
        }
        if (!established) {
          markUnavailable();
          throw new SettingsBackendUnavailable(refusal.message);
        }
        throw new SettingsFileError("invalid", refusal.message || `recusa desconhecida: ${refusal.code}`);
      }
      if (isMissingCommand(error)) {
        markUnavailable();
        throw new SettingsBackendUnavailable(messageOf(error));
      }
      // Uma recusa sem `code` (argumento que nem virou JSON) conta como `invalid`.
      established = true;
      throw new SettingsFileError("invalid", messageOf(error));
    }
    if (!valid(raw)) {
      if (!established) {
        markUnavailable();
        throw new SettingsBackendUnavailable(`resposta inválida de ${command}`);
      }
      throw new SettingsFileError("io", `resposta inválida de ${command}`);
    }
    established = true;
    return raw;
  }

  return {
    kind: "tauri",
    get unavailable() { return unavailable; },
    read: () => invoke("app_settings_read", undefined, isState),
    version: () => invoke("app_settings_version", undefined, isVersionState),
    merge: async (set) => {
      const state = await invoke("app_settings_merge", { set }, isState);
      return state;
    },
    fill: async (set) => {
      const state = await invoke("app_settings_fill", { set }, isState);
      return state;
    },
    wallpaperRead: () => invoke("app_wallpaper_read", undefined, isWallpaperData),
    wallpaperReplace: (data, onlyIfAbsent) => invoke(
      "app_wallpaper_replace",
      onlyIfAbsent === undefined ? { data } : { data, onlyIfAbsent },
      isWallpaperReplaceResult,
    ),
    wallpaperRemove: () => invoke("app_wallpaper_remove", undefined, isWallpaperRemoveResult),
  };
}

function createViteAccess(doFetch: typeof fetch): SettingsAccess {
  let unavailable = false;
  let established = false;

  const markUnavailable = () => {
    unavailable = true;
  };

  async function request<T>(path: string, init: RequestInit | undefined, valid: (value: unknown) => value is T): Promise<T> {
    if (unavailable) throw new SettingsBackendUnavailable();
    let response: Response;
    try {
      response = await doFetch(path, init);
    } catch (error) {
      if (!established) {
        markUnavailable();
        throw new SettingsBackendUnavailable(messageOf(error));
      }
      throw new SettingsFileError("io", messageOf(error) || "sem resposta do Vite");
    }
    let payload: unknown = null;
    let parsed = false;
    try {
      const text = await response.text();
      payload = text ? JSON.parse(text) : null;
      parsed = true;
    } catch {
      parsed = false;
    }
    if (!response.ok) {
      const refusal = parsed ? remoteRefusal(payload) : null;
      if (refusal && isSettingsErrorCode(refusal.code)) {
        established = true;
        throw new SettingsFileError(refusal.code, refusal.message);
      }
      // Sem corpo do contrato (rota ausente, HTML do preview, recusa de outro servidor): não há gravador aqui.
      if (!established) {
        markUnavailable();
        throw new SettingsBackendUnavailable(refusal?.message || `HTTP ${response.status}`);
      }
      throw new SettingsFileError("io", refusal?.message || `HTTP ${response.status}`);
    }
    if (!parsed || !valid(payload)) {
      if (!established) {
        markUnavailable();
        throw new SettingsBackendUnavailable("resposta fora do contrato de preferências");
      }
      throw new SettingsFileError("io", "resposta fora do contrato de preferências");
    }
    established = true;
    return payload;
  }

  const jsonRequest = (method: "POST" | "PUT", body: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  return {
    kind: "vite",
    get unavailable() { return unavailable; },
    read: () => request("/__av/app-settings", { method: "GET" }, isState),
    version: () => request("/__av/app-settings/version", { method: "GET" }, isVersionState),
    merge: async (set) => request("/__av/app-settings/merge", jsonRequest("POST", { set }), isState),
    fill: async (set) => request("/__av/app-settings/fill", jsonRequest("POST", { set }), isState),
    wallpaperRead: () => request("/__av/app-wallpaper", { method: "GET" }, isWallpaperData),
    wallpaperReplace: (data, onlyIfAbsent) => request(
      "/__av/app-wallpaper",
      jsonRequest("PUT", onlyIfAbsent === undefined ? { data } : { data, onlyIfAbsent }),
      isWallpaperReplaceResult,
    ),
    wallpaperRemove: () => request("/__av/app-wallpaper", { method: "DELETE" }, isWallpaperRemoveResult),
  };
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
