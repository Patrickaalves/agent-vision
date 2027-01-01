// Sincronização das preferências do app (ADR 0119): separa o que é só desta origem do arquivo
// compartilhado, migra a cópia antiga uma vez e mantém o arquivo e as janelas em dia.
//
// Não depende do React: recebe o acesso (`SettingsAccess`), o armazenamento local e os retornos de
// mudança/erro. Fica testável com um acesso e um armazenamento falsos.
import {
  DEFAULT_SETTINGS,
  MASCOTS_FROM,
  SETTINGS_STORAGE_KEY,
  SHARED_KEYS,
  isLocalSettingKey,
  isSharedSettingKey,
  parseUserSettings,
  type LocalSettingKey,
  type SharedSettingKey,
  type UserSettings,
} from "@/lib/user-settings";
import {
  SettingsBackendUnavailable,
  SettingsFileError,
  isObject,
  messageOf,
  type SettingsAccess,
  type SettingsErrorCode,
  type SettingsState,
  type SettingsVersion,
  type WallpaperData,
} from "@/lib/app-settings";

export const SETTINGS_PENDING_PREFIX = "av.settings.pending.";
export const SETTINGS_BEFORE_FILE_KEY = "av.settings.before-file";
/** Marca separada de que as preferências já migraram; `done` no before-file só vira true com a foto migrada (próxima tarefa). */
export const SETTINGS_PREFS_MIGRATED_KEY = "av.settings.prefs-migrated";
export const SETTINGS_PENDING_LOCK = "av.settings.pending";
export const SYNC_INTERVAL_MS = 3000;

export interface SettingsStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SettingsLocks {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface SettingsSyncFailure {
  code: SettingsErrorCode | "storage";
  /** Onde a falha aconteceu: ao ler o arquivo ou ao gravar. */
  operation: "read" | "write";
  message: string;
}

export interface WallpaperChange {
  version: string | null;
  /** A foto lida quando o tema em uso pede a foto; `null` quando não foi preciso ler ou a leitura falhou. */
  photo: WallpaperData | null;
}

export interface SettingsSyncOptions {
  access: SettingsAccess | null;
  storage?: SettingsStorage | null;
  now?: () => number;
  newId?: () => string;
  locks?: SettingsLocks | null;
  intervalMs?: number;
  onSettings: (settings: UserSettings) => void;
  /** Aviso para a tela; o módulo lembra de avisar uma vez por falha até a operação seguinte dar certo. */
  onError?: (failure: SettingsSyncFailure) => void;
  /** Chamado quando a versão da foto muda na conferência. */
  onWallpaper?: (change: WallpaperChange) => void;
  /**
   * Ponto de extensão da migração da foto (próxima tarefa). Devolve `true` quando não há mais foto
   * desta origem para migrar. Sem ele, `done` jamais vira `true`.
   */
  migrateWallpaper?: () => Promise<boolean> | boolean;
}

export interface SettingsSync {
  readonly settings: UserSettings;
  start(): void;
  stop(): void;
  change(patch: Partial<UserSettings>): void;
  check(): Promise<void>;
}

interface PendingRecord {
  id: string;
  at: number;
  field: SharedSettingKey;
  value: unknown;
  /** Chave no `localStorage` (`av.settings.pending.<id>`), ou `null` quando só existe na memória. */
  key: string | null;
}

interface PendingScan {
  entries: PendingRecord[];
  /** Só as chaves que existiam no `localStorage` na hora da leitura (incluindo as superadas). */
  keys: string[];
}

interface BeforeFile {
  settings: string | null;
  done: boolean;
}

function memoryStorage(): SettingsStorage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

function resolveStorage(given?: SettingsStorage | null): SettingsStorage {
  if (given === null) return memoryStorage();
  if (given) return given;
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // janela privada / armazenamento bloqueado
  }
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // idem
  }
  return memoryStorage();
}

function readKey(storage: SettingsStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeKey(storage: SettingsStorage, key: string, value: string): boolean {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeKey(storage: SettingsStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // nada a fazer: sem armazenamento local
  }
}

function allKeys(storage: SettingsStorage): string[] {
  const keys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key) keys.push(key);
    }
  } catch {
    // sem listagem
  }
  return keys;
}

function parseObjectText(text: string | null): Record<string, unknown> {
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function parseBeforeFile(text: string | null): BeforeFile | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed)) return null;
    const settings = typeof parsed.settings === "string" || parsed.settings === null ? parsed.settings : null;
    return { settings, done: parsed.done === true };
  } catch {
    return null;
  }
}

function parsePending(text: string, id: string, key: string): PendingRecord | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed)) return null;
    if (typeof parsed.field !== "string" || !isSharedSettingKey(parsed.field)) return null;
    if (typeof parsed.at !== "number" || !Number.isFinite(parsed.at)) return null;
    if (!Object.prototype.hasOwnProperty.call(parsed, "value")) return null;
    return { id, at: parsed.at, field: parsed.field, value: parsed.value, key };
  } catch {
    return null;
  }
}

function latestByField(entries: readonly PendingRecord[]): Map<SharedSettingKey, PendingRecord> {
  const latest = new Map<SharedSettingKey, PendingRecord>();
  for (const entry of entries) {
    const current = latest.get(entry.field);
    if (!current || entry.at > current.at || (entry.at === current.at && entry.id > current.id)) {
      latest.set(entry.field, entry);
    }
  }
  return latest;
}

function readStoredJson(storage: SettingsStorage, key: string): unknown {
  const raw = readKey(storage, key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** O objeto de onde as preferências antigas saem: `av.settings` ou, se ele não existir, as chaves `av.agent`/`av.autonomy`. */
function oldSettingsSource(storage: SettingsStorage, text: string | null): Record<string, unknown> {
  if (text !== null) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isObject(parsed)) return parsed;
    } catch {
      // cai no legado abaixo
    }
  }
  return { agent: readStoredJson(storage, "av.agent"), autonomy: readStoredJson(storage, "av.autonomy") };
}

/** Lê av.settings (ou as chaves antigas) e completa com os padrões o que faltar. */
function readInitialSettings(storage: SettingsStorage): UserSettings {
  return parseUserSettings(oldSettingsSource(storage, readKey(storage, SETTINGS_STORAGE_KEY)) as Partial<Record<keyof UserSettings, unknown>>);
}

let localLockChain: Promise<unknown> = Promise.resolve();
let idCounter = 0;

function defaultId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    // sem crypto.randomUUID
  }
  idCounter += 1;
  return `${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isUnavailable(error: unknown): boolean {
  return error instanceof SettingsBackendUnavailable || (error instanceof Error && error.name === "SettingsBackendUnavailable");
}

export function createSettingsSync(options: SettingsSyncOptions): SettingsSync {
  const storage = resolveStorage(options.storage);
  const now = options.now ?? (() => Date.now());
  const newId = options.newId ?? defaultId;
  const intervalMs = options.intervalMs ?? SYNC_INTERVAL_MS;
  const access = options.access;

  let settings = readInitialSettings(storage);
  let started = false;
  let generation = 0;
  let accessDisabled = false;
  let initialTextCaptured = false;
  let capturedBeforeText: string | null = null;
  let beforeFile: BeforeFile | null = null;
  let beforeFileLoaded = false;
  let prefsMigrated = false;
  let appliedVersion: string | null = null;
  let wallpaperKnown = false;
  let knownWallpaper: string | null = null;
  let openDone = false;
  let migrationFillDone = false;
  let retryFill: Record<string, unknown> | null = null;
  let writeSeq = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let listenersAttached = false;
  let currentCheck: Promise<void> | null = null;
  let currentCheckGen = -1;
  let currentCheckToken: object | null = null;
  let checkQueued = false;
  const pagePendingIds = new Set<string>();
  let readFailureReported = false;
  let writeFailureReported = false;
  let storageFailureReported = false;
  const memoryPendings = new Map<string, PendingRecord>();
  /** Campos locais que não couberam no armazenamento e valem só nesta janela. */
  const memoryLocal = new Map<LocalSettingKey, unknown>();

  const accessUsable = () => !!access && !accessDisabled && !access.unavailable;

  const report = (operation: SettingsSyncFailure["operation"], code: SettingsSyncFailure["code"], message: string) => {
    options.onError?.({ code, operation, message });
  };

  const reportRead = (error: unknown) => {
    if (readFailureReported) return;
    readFailureReported = true;
    report("read", error instanceof SettingsFileError ? error.code : "io", messageOf(error));
  };
  const clearRead = () => { readFailureReported = false; };

  const reportWrite = (error: unknown) => {
    if (writeFailureReported) return;
    writeFailureReported = true;
    report("write", error instanceof SettingsFileError ? error.code : "io", messageOf(error));
  };
  const clearWrite = () => { writeFailureReported = false; };

  const reportStorage = () => {
    if (storageFailureReported) return;
    storageFailureReported = true;
    report("write", "storage", "não foi possível guardar a cópia local das preferências");
  };
  const clearStorage = () => { storageFailureReported = false; };

  const handleUnavailable = () => {
    accessDisabled = true;
    if (!readPrefsMigrated()) {
      // Sempre que a origem nunca migrou, av.settings é a verdade: cópia antiga e pendentes de qualquer página saem.
      for (const key of allKeys(storage)) {
        if (key.startsWith(SETTINGS_PENDING_PREFIX)) removeKey(storage, key);
      }
      memoryPendings.clear();
      removeKey(storage, SETTINGS_BEFORE_FILE_KEY);
      beforeFile = null;
      beforeFileLoaded = false;
    }
    pagePendingIds.clear();
    stopTicker();
  };

  const handleOpError = (kind: "read" | "write", error: unknown) => {
    if (isUnavailable(error)) {
      handleUnavailable();
      return;
    }
    if (kind === "read") reportRead(error);
    else reportWrite(error);
  };

  function readRaw(): Record<string, unknown> {
    const raw = parseObjectText(readKey(storage, SETTINGS_STORAGE_KEY));
    return raw;
  }

  function writeRaw(raw: Record<string, unknown>): boolean {
    const ok = writeKey(storage, SETTINGS_STORAGE_KEY, JSON.stringify(raw));
    if (ok) clearStorage();
    else reportStorage();
    return ok;
  }

  function adopt(raw: Record<string, unknown>) {
    settings = parseUserSettings(raw as Partial<Record<keyof UserSettings, unknown>>);
    options.onSettings(settings);
  }

  function ensureInitialCapture() {
    if (initialTextCaptured) return;
    capturedBeforeText = readKey(storage, SETTINGS_STORAGE_KEY);
    initialTextCaptured = true;
  }

  function ensureBeforeFile() {
    if (beforeFileLoaded) return;
    ensureInitialCapture();
    const text = readKey(storage, SETTINGS_BEFORE_FILE_KEY);
    if (text !== null) {
      beforeFile = parseBeforeFile(text);
      beforeFileLoaded = true;
      return;
    }
    const record: BeforeFile = { settings: capturedBeforeText, done: false };
    beforeFile = record;
    beforeFileLoaded = true;
    if (!writeKey(storage, SETTINGS_BEFORE_FILE_KEY, JSON.stringify(record))) reportStorage();
  }

  function readPrefsMigrated(): boolean {
    if (beforeFile?.done === true) return true;
    return readKey(storage, SETTINGS_PREFS_MIGRATED_KEY) === "true";
  }

  function markPrefsMigrated() {
    prefsMigrated = true;
    if (readKey(storage, SETTINGS_PREFS_MIGRATED_KEY) === "true") return;
    if (!writeKey(storage, SETTINGS_PREFS_MIGRATED_KEY, "true")) reportStorage();
  }

  function scanPendings(): PendingScan {
    const entries: PendingRecord[] = [];
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const key of allKeys(storage)) {
      if (!key.startsWith(SETTINGS_PENDING_PREFIX)) continue;
      const id = key.slice(SETTINGS_PENDING_PREFIX.length);
      const text = readKey(storage, key);
      if (text === null) continue;
      const record = parsePending(text, id, key);
      if (!record) continue;
      entries.push(record);
      keys.push(key);
      seen.add(id);
    }
    for (const record of memoryPendings.values()) {
      if (seen.has(record.id)) continue;
      entries.push(record);
    }
    return { entries, keys };
  }

  function removeRecords(records: readonly PendingRecord[]) {
    for (const record of records) {
      if (record.key) removeKey(storage, record.key);
      memoryPendings.delete(record.id);
      pagePendingIds.delete(record.id);
    }
  }

  function confirmAccess() {
    for (const record of [...memoryPendings.values()]) {
      if (record.key !== null) continue;
      const key = SETTINGS_PENDING_PREFIX + record.id;
      if (writeKey(storage, key, JSON.stringify({ at: record.at, field: record.field, value: record.value }))) {
        memoryPendings.delete(record.id);
      }
    }
  }

  function createPending(field: SharedSettingKey, value: unknown) {
    if (!access || !accessUsable()) return;
    const id = newId();
    const record: PendingRecord = { id, at: now(), field, value, key: null };
    const key = SETTINGS_PENDING_PREFIX + id;
    const text = JSON.stringify({ at: record.at, field: record.field, value: record.value });
    pagePendingIds.add(id);
    if (writeKey(storage, key, text)) {
      clearStorage();
    } else {
      memoryPendings.set(id, record);
      reportStorage();
    }
  }

  function allSharedFromParsed(parsed: UserSettings): Record<string, unknown> {
    const fields: Record<string, unknown> = {};
    for (const key of SHARED_KEYS) fields[key] = parsed[key];
    return fields;
  }

  function allSharedFromText(text: string | null): Record<string, unknown> {
    return allSharedFromParsed(parseUserSettings(oldSettingsSource(storage, text) as Partial<Record<keyof UserSettings, unknown>>));
  }

  function migrationFields(): Record<string, unknown> {
    ensureBeforeFile();
    const oldText = beforeFile?.settings ?? null;
    const parsed = parseUserSettings(oldSettingsSource(storage, oldText) as Partial<Record<keyof UserSettings, unknown>>);
    const fields: Record<string, unknown> = {};
    for (const key of SHARED_KEYS) {
      if (JSON.stringify(parsed[key]) !== JSON.stringify(DEFAULT_SETTINGS[key])) fields[key] = parsed[key];
    }
    return fields;
  }

  function applyResponse(state: SettingsState, gen: number) {
    if (gen !== generation) return;
    const pending = latestByField(scanPendings().entries);
    const raw = readRaw();
    const requested: Record<string, unknown> = { ...raw };
    for (const key of SHARED_KEYS) {
      const record = pending.get(key);
      if (record) requested[key] = record.value;
      else if (Object.prototype.hasOwnProperty.call(state.settings, key)) requested[key] = state.settings[key];
      else requested[key] = DEFAULT_SETTINGS[key];
    }
    requested.mascotsFrom = MASCOTS_FROM;
    const parsed = parseUserSettings(requested as Partial<Record<keyof UserSettings, unknown>>);

    // Relê antes de gravar: outra aba da mesma origem pode ter mudado um campo local ou desconhecido.
    const latestRaw = readRaw();
    const nextRaw: Record<string, unknown> = { ...latestRaw };
    for (const key of SHARED_KEYS) nextRaw[key] = parsed[key];
    for (const [key, value] of memoryLocal) nextRaw[key] = value;
    nextRaw.mascotsFrom = MASCOTS_FROM;
    if (writeRaw(nextRaw)) memoryLocal.clear();
    adopt(nextRaw);
    appliedVersion = state.version;
    knownWallpaper = state.wallpaper;
    wallpaperKnown = true;
    if (migrationFillDone && !prefsMigrated && state.version !== null) markPrefsMigrated();
  }

  async function finishMigration() {
    ensureBeforeFile();
    if (!beforeFile || beforeFile.done) return;
    if (!prefsMigrated || appliedVersion === null) return;
    if (!options.migrateWallpaper) return;
    let wallpaperDone = false;
    try {
      wallpaperDone = await options.migrateWallpaper();
    } catch {
      wallpaperDone = false;
    }
    if (!wallpaperDone) return;
    beforeFile = { ...beforeFile, done: true };
    if (!writeKey(storage, SETTINGS_BEFORE_FILE_KEY, JSON.stringify(beforeFile))) reportStorage();
  }

  type FillOutcome =
    | { kind: "filled"; state: SettingsState }
    | { kind: "blocked" }
    | { kind: "stale" };

  /** Deve ser chamado com a trava da origem na mão (`withOriginLock`). */
  async function fillLocked(fields: Record<string, unknown>, gen: number): Promise<FillOutcome> {
    if (!access || !accessUsable() || gen !== generation) return { kind: "blocked" };
    const seq = writeSeq;
    let filled: SettingsState;
    try {
      filled = await access.fill(fields);
    } catch (error) {
      if (gen === generation) {
        handleOpError("write", error);
        retryFill = fields;
      }
      return { kind: "blocked" };
    }
    if (gen !== generation) return { kind: "blocked" };
    confirmAccess();
    if (seq !== writeSeq) {
      // Outra gravação terminou durante o fill: a resposta guardada é anterior; relê.
      retryFill = null;
      return { kind: "stale" };
    }
    writeSeq++;
    clearWrite();
    retryFill = null;
    if (!prefsMigrated) migrationFillDone = true;
    return { kind: "filled", state: filled };
  }

  async function fillAfterNone(fields: Record<string, unknown>, gen: number): Promise<"applied" | "blocked"> {
    const outcome = await fillLocked(fields, gen);
    if (outcome.kind === "stale") {
      triggerCheck();
      return "blocked";
    }
    if (outcome.kind !== "filled") return "blocked";
    applyResponse(outcome.state, gen);
    return "applied";
  }

  async function sendOneByOne(
    captured: PendingScan,
    latest: Map<SharedSettingKey, PendingRecord>,
    gen: number,
  ): Promise<"applied" | "failed" | "blocked"> {
    let applied = false;
    for (const [field, record] of latest) {
      if (gen !== generation) return "failed";
      if (!access || !accessUsable()) return applied ? "applied" : "failed";
      const before = readKey(storage, SETTINGS_STORAGE_KEY);
      let response: SettingsState;
      try {
        response = await access.merge({ [field]: record.value });
      } catch (error) {
        if (gen !== generation) return "failed";
        if (isUnavailable(error)) {
          handleUnavailable();
          return applied ? "applied" : "failed";
        }
        if (error instanceof SettingsFileError && (error.code === "invalid" || error.code === "too_large")) {
          reportWrite(error);
          removeRecords(captured.entries.filter((entry) => entry.field === field));
          continue;
        }
        reportWrite(error);
        continue;
      }
      if (gen !== generation) return "failed";
      removeRecords(captured.entries.filter((entry) => entry.field === field));
      confirmAccess();
      writeSeq++;
      clearWrite();
      if (response.found === "none") {
        const fields = prefsMigrated ? allSharedFromText(before) : migrationFields();
        const outcome = await fillAfterNone(fields, gen);
        if (outcome === "blocked") return "blocked";
        applied = true;
      } else {
        applyResponse(response, gen);
        applied = true;
      }
    }
    return applied ? "applied" : "failed";
  }

  async function flushPendingsLocked(gen: number): Promise<"none" | "applied" | "failed" | "blocked"> {
    if (gen !== generation) return "none";
    if (!access || !accessUsable() || !openDone) return "blocked";
    if (retryFill) return "blocked";
    const captured = scanPendings();
    if (captured.entries.length === 0) return "none";
    const latest = latestByField(captured.entries);
    const set: Record<string, unknown> = {};
    for (const [field, record] of latest) set[field] = record.value;
    if (Object.keys(set).length === 0) return "none";
    const before = readKey(storage, SETTINGS_STORAGE_KEY);
    let response: SettingsState;
    try {
      response = await access.merge(set);
    } catch (error) {
      if (gen !== generation) return "failed";
      if (isUnavailable(error)) {
        handleUnavailable();
        return "failed";
      }
      if (error instanceof SettingsFileError && (error.code === "invalid" || error.code === "too_large")) {
        reportWrite(error);
        return sendOneByOne(captured, latest, gen);
      }
      reportWrite(error);
      return "failed";
    }
    if (gen !== generation) return "failed";
    removeRecords(captured.entries);
    confirmAccess();
    writeSeq++;
    clearWrite();
    if (response.found === "none") {
      const fields = prefsMigrated ? allSharedFromText(before) : migrationFields();
      return fillAfterNone(fields, gen);
    }
    applyResponse(response, gen);
    return "applied";
  }

  function withOriginLock<T>(run: () => Promise<T>): Promise<T> {
    const locks = options.locks !== undefined
      ? options.locks
      : (typeof navigator !== "undefined" ? (navigator.locks as SettingsLocks | undefined) ?? null : null);
    if (locks && typeof locks.request === "function") {
      return locks.request(SETTINGS_PENDING_LOCK, () => run());
    }
    const next = localLockChain.then(run, run);
    localLockChain = next.then(() => undefined, () => undefined);
    return next;
  }

  function scheduleFlush() {
    if (!openDone || retryFill) return;
    if (!access || !accessUsable()) return;
    const gen = generation;
    void withOriginLock(async () => {
      if (gen !== generation || !accessUsable() || !openDone || retryFill) return;
      await flushPendingsLocked(gen);
    }).catch(() => undefined);
  }

  async function refreshFromFile(gen: number) {
    if (!access || !accessUsable()) return;
    let state: SettingsState | null = null;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (gen !== generation) return;
      const seq = writeSeq;
      try {
        state = await access.read();
      } catch (error) {
        if (gen === generation) handleOpError("read", error);
        return;
      }
      if (gen !== generation) return;
      confirmAccess();
      if (seq === writeSeq) break;
      state = null;
    }
    if (!state) return;
    clearRead();
    if (state.found === "none") {
      const fields = prefsMigrated
        ? allSharedFromText(readKey(storage, SETTINGS_STORAGE_KEY))
        : migrationFields();
      const outcome = await withOriginLock(async (): Promise<FillOutcome | "done"> => {
        const result = await fillLocked(fields, gen);
        if (gen !== generation) return { kind: "blocked" };
        if (result.kind !== "filled") return result;
        applyResponse(result.state, gen);
        return "done";
      });
      if (gen !== generation) return;
      if (outcome === "done") return;
      if (outcome.kind === "stale") {
        await refreshFromFile(gen);
        return;
      }
      return;
    }
    applyResponse(state, gen);
  }

  async function notifyWallpaper(version: string | null, gen: number) {
    if (!options.onWallpaper) return;
    const usesPhoto = settings.glassBackdrop === "image" && settings.preset.startsWith("glass");
    let photo: WallpaperData | null = null;
    if (usesPhoto && access && accessUsable()) {
      try {
        photo = await access.wallpaperRead();
        if (gen === generation) confirmAccess();
      } catch (error) {
        if (gen === generation) handleOpError("read", error);
        photo = null;
      }
    }
    if (gen !== generation) return;
    options.onWallpaper({ version, photo });
  }

  async function runOpenFlow(gen: number) {
    if (!access || !accessUsable()) return;
    ensureBeforeFile();
    let readState: SettingsState | null = null;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (gen !== generation) return;
      const seq = writeSeq;
      try {
        readState = await access.read();
      } catch (error) {
        if (gen === generation) handleOpError("read", error);
        return;
      }
      if (gen !== generation) return;
      confirmAccess();
      if (seq === writeSeq) break;
      readState = null;
    }
    if (!readState) return;
    clearRead();
    prefsMigrated = readPrefsMigrated();
    const hadPendings = scanPendings().entries.length > 0;
    const opened = await withOriginLock(async (): Promise<"done" | "blocked" | "stale" | "reread"> => {
      if (gen !== generation || !accessUsable()) return "blocked";
      let last: SettingsState = readState;
      if (!prefsMigrated || readState.found === "none") {
        const fields = !prefsMigrated
          ? migrationFields()
          : allSharedFromText(readKey(storage, SETTINGS_STORAGE_KEY));
        const outcome = await fillLocked(fields, gen);
        if (gen !== generation) return "blocked";
        if (outcome.kind === "stale") return "stale";
        if (outcome.kind !== "filled") return "blocked";
        last = outcome.state;
        if (last.version !== null) markPrefsMigrated();
      }
      openDone = true;
      const flushOutcome = await flushPendingsLocked(gen);
      if (gen !== generation) return "blocked";
      if (flushOutcome === "blocked") return "blocked";
      if (flushOutcome === "none" && hadPendings) return "reread";
      if (flushOutcome !== "applied") applyResponse(last, gen);
      return "done";
    });
    if (gen !== generation) return;
    if (opened === "stale") {
      await runOpenFlow(gen);
      return;
    }
    if (opened === "reread") {
      await refreshFromFile(gen);
      await finishMigration();
      return;
    }
    if (opened !== "done") return;
    await finishMigration();
  }

  async function performCheck(gen: number) {
    if (!access || !accessUsable()) return;
    if (retryFill) {
      const fields = retryFill;
      const outcome = await withOriginLock(async (): Promise<FillOutcome | "done"> => {
        const result = await fillLocked(fields, gen);
        if (gen !== generation) return { kind: "blocked" };
        if (result.kind !== "filled") return result;
        applyResponse(result.state, gen);
        return "done";
      });
      if (gen !== generation) return;
      if (outcome !== "done") {
        if (outcome.kind === "stale") {
          if (!openDone) await runOpenFlow(gen);
          else await refreshFromFile(gen);
        }
        return;
      }
      await finishMigration();
    }
    if (!openDone) {
      await runOpenFlow(gen);
      return;
    }
    if (retryFill) return;
    const outcome = await withOriginLock(() => flushPendingsLocked(gen));
    if (gen !== generation) return;
    if (outcome === "blocked") return;
    let version: SettingsVersion;
    try {
      version = await access.version();
    } catch (error) {
      if (gen === generation) handleOpError("read", error);
      return;
    }
    if (gen !== generation) return;
    confirmAccess();
    if (version.version === appliedVersion) clearRead();
    if (wallpaperKnown) {
      if (version.wallpaper !== knownWallpaper) {
        knownWallpaper = version.wallpaper;
        await notifyWallpaper(version.wallpaper, gen);
        if (gen !== generation) return;
      }
    } else {
      knownWallpaper = version.wallpaper;
      wallpaperKnown = true;
    }
    if (version.version !== appliedVersion) await refreshFromFile(gen);
  }

  function runCheck(): Promise<void> {
    if (!started || !accessUsable()) return Promise.resolve();
    if (currentCheck && currentCheckGen === generation) return currentCheck;
    const gen = generation;
    const token = {};
    currentCheckToken = token;
    const check = (async () => {
      try {
        await performCheck(gen);
      } catch (error) {
        if (gen === generation) reportRead(error);
      } finally {
        if (currentCheckToken === token) {
          currentCheck = null;
          currentCheckGen = -1;
          currentCheckToken = null;
          if (checkQueued && started) {
            checkQueued = false;
            void runCheck();
          }
        }
      }
    })();
    currentCheck = check;
    currentCheckGen = gen;
    return check;
  }

  /** Foco, visibilidade e o relógio pedem uma conferência; se já houver uma em curso, ela terá outra depois. */
  function triggerCheck() {
    if (!started || !accessUsable()) return;
    if (currentCheck) {
      checkQueued = true;
      return;
    }
    void runCheck();
  }

  function isVisible(): boolean {
    if (typeof document === "undefined") return true;
    return document.visibilityState !== "hidden" && !document.hidden;
  }

  function stopTicker() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function startTicker() {
    if (!started || !accessUsable() || !isVisible() || timer !== null) return;
    timer = setInterval(() => {
      if (started && accessUsable() && isVisible()) triggerCheck();
    }, intervalMs);
  }

  const onFocus = () => {
    if (!started || !accessUsable() || !isVisible()) return;
    triggerCheck();
  };

  const onVisibility = () => {
    if (!started) return;
    if (isVisible()) {
      startTicker();
      if (accessUsable()) triggerCheck();
    } else {
      stopTicker();
    }
  };

  function attachListeners() {
    if (listenersAttached || typeof window === "undefined" || typeof document === "undefined") return;
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    listenersAttached = true;
  }

  function detachListeners() {
    if (!listenersAttached || typeof window === "undefined" || typeof document === "undefined") return;
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisibility);
    listenersAttached = false;
  }

  return {
    get settings() { return settings; },
    start() {
      if (started) return;
      started = true;
      ensureInitialCapture();
      if (accessUsable()) ensureBeforeFile();
      attachListeners();
      startTicker();
      void runCheck();
    },
    stop() {
      if (!started) return;
      started = false;
      generation++;
      stopTicker();
      detachListeners();
    },
    change(patch: Partial<UserSettings>) {
      const local: [LocalSettingKey, unknown][] = [];
      const shared: [SharedSettingKey, unknown][] = [];
      for (const [key, value] of Object.entries(patch)) {
        if (isLocalSettingKey(key)) local.push([key, value]);
        else if (isSharedSettingKey(key)) shared.push([key, value]);
        // `agent`, `defaultModels`, `claudeAccount` (e desconhecidos) nunca entram no arquivo.
      }
      if (local.length === 0 && shared.length === 0) return;

      if (accessUsable()) ensureBeforeFile();
      const next: Record<string, unknown> = { ...settings };
      for (const [key, value] of [...local, ...shared]) next[key] = value;
      settings = next as unknown as UserSettings;
      options.onSettings(settings);

      // Relê a chave para trocar só os campos mudados: várias abas dividem o mesmo `av.settings`.
      const raw = readRaw();
      for (const [key, value] of local) raw[key] = value;
      if (shared.length > 0) {
        const missingMarker = raw.mascotsFrom !== MASCOTS_FROM;
        for (const [key, value] of shared) raw[key] = value;
        raw.mascotsFrom = MASCOTS_FROM;
        // Preserva o comportamento de readCliMascots: quem ainda não tinha a marca precisa
        // gravar o time expandido junto, senão a próxima leitura o perderia.
        if (missingMarker) raw.cliMascots = settings.cliMascots;
      }
      const rawSaved = writeRaw(raw);
      for (const [key, value] of local) {
        if (rawSaved) memoryLocal.delete(key);
        else memoryLocal.set(key, value);
      }

      if (shared.length > 0) {
        for (const [field, value] of shared) createPending(field, value);
        if (openDone && !retryFill) scheduleFlush();
        else triggerCheck();
      }
    },
    check() {
      return runCheck();
    },
  };
}
