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
import { allKeys, readKey, resolveStorage, removeKey, writeKey, type SettingsStorage } from "@/lib/settings-storage";
import {
  SETTINGS_PENDING_PREFIX,
  confirmPendingAccess,
  createPending,
  latestByField,
  removePendingRecords,
  scanPendings,
  type PendingRecord,
  type PendingScan,
} from "@/lib/settings-pending";
import {
  SETTINGS_BEFORE_FILE_KEY,
  allSharedFromText,
  migrationFields,
  parseBeforeFile,
  readInitialSettings,
  readPrefsMigrated,
  storePrefsMigrated,
  writeBeforeFile,
  type BeforeFile,
} from "@/lib/settings-migration";

export const SETTINGS_PENDING_LOCK = "av.settings.pending";
export const SYNC_INTERVAL_MS = 3000;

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

type FillResult = "applied" | "blocked" | "stale";
type FlushOutcome = "none" | "applied" | "failed" | "blocked" | { kind: "fill"; fields: Record<string, unknown> };
type BulkOutcome = Exclude<FlushOutcome, { kind: "fill" }> | { kind: "fill"; fields: Record<string, unknown> } | { kind: "send"; captured: PendingScan; latest: Map<SharedSettingKey, PendingRecord> };
type SendStep =
  | { kind: "done"; outcome: "applied" | "failed" | "blocked" }
  | { kind: "fill"; fields: Record<string, unknown>; remaining: [SharedSettingKey, PendingRecord][] };

function parseObjectText(text: string | null): Record<string, unknown> {
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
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
  /** Campos do `fill` devido: nenhuma outra resposta do arquivo vale até ele dar certo. */
  let dueFill: Record<string, unknown> | null = null;
  let writeSeq = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let listenersAttached = false;
  let currentCheck: Promise<void> | null = null;
  let currentCheckGen = -1;
  let currentCheckToken: object | null = null;
  let checkQueued = false;
  let flushChain: Promise<unknown> = Promise.resolve();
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
    if (!readPrefsMigrated(storage, beforeFile)) {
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
    return parseObjectText(readKey(storage, SETTINGS_STORAGE_KEY));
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
    if (!writeBeforeFile(storage, record)) reportStorage();
  }

  function markPrefsMigrated() {
    prefsMigrated = true;
    if (!storePrefsMigrated(storage)) reportStorage();
  }

  function removeRecords(records: readonly PendingRecord[]) {
    removePendingRecords(storage, memoryPendings, records);
    for (const record of records) pagePendingIds.delete(record.id);
  }

  function queuePending(field: SharedSettingKey, value: unknown) {
    if (!access || !accessUsable()) return;
    const record: PendingRecord = { id: newId(), at: now(), field, value, key: null };
    pagePendingIds.add(record.id);
    if (createPending(storage, memoryPendings, record)) clearStorage();
    else reportStorage();
  }

  function noneFields(beforeText: string | null): Record<string, unknown> {
    if (prefsMigrated) return allSharedFromText(storage, beforeText);
    ensureBeforeFile();
    return migrationFields(storage, beforeFile?.settings ?? null);
  }

  function applyResponse(state: SettingsState, gen: number) {
    if (gen !== generation) return;
    const pending = latestByField(scanPendings(storage, memoryPendings).entries);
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
    if (!writeBeforeFile(storage, beforeFile)) reportStorage();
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

  function serializeFlush<T>(run: () => Promise<T>): Promise<T> {
    const next = flushChain.then(run, run);
    flushChain = next.then(() => undefined, () => undefined);
    return next;
  }

  /** Um só laço de leitura: descarta a resposta se uma gravação terminou durante a espera. */
  async function readFresh(gen: number): Promise<SettingsState | null> {
    if (!access || !accessUsable()) return null;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (gen !== generation) return null;
      const seq = writeSeq;
      let state: SettingsState;
      try {
        state = await access.read();
      } catch (error) {
        if (gen === generation) handleOpError("read", error);
        return null;
      }
      if (gen !== generation) return null;
      confirmPendingAccess(storage, memoryPendings);
      if (seq === writeSeq) {
        clearRead();
        return state;
      }
    }
    return null;
  }

  /** Manda o `fill` pela fila da origem; se outra gravação terminou no meio, relê antes de aplicar. */
  async function fillAndApply(fields: Record<string, unknown>, gen: number): Promise<FillResult> {
    const outcome = await withOriginLock(async (): Promise<FillResult> => {
      if (!access || !accessUsable() || gen !== generation) return "blocked";
      const seq = writeSeq;
      let filled: SettingsState;
      try {
        filled = await access.fill(fields);
      } catch (error) {
        if (gen === generation) {
          handleOpError("write", error);
          dueFill = fields;
        }
        return "blocked";
      }
      if (gen !== generation) return "blocked";
      // O fill gravou; nada mais fica devendo antes de reler ou aplicar.
      dueFill = null;
      confirmPendingAccess(storage, memoryPendings);
      if (seq !== writeSeq) return "stale";
      writeSeq++;
      clearWrite();
      if (!prefsMigrated) migrationFillDone = true;
      applyResponse(filled, gen);
      return "applied";
    });
    if (outcome === "stale" && gen === generation) {
      if (!openDone) await runOpenFlow(gen);
      else await refreshFromFile(gen);
    }
    return outcome;
  }

  async function refreshFromFile(gen: number) {
    if (dueFill) return;
    const state = await readFresh(gen);
    if (!state) return;
    if (dueFill) return;
    if (state.found === "none") {
      dueFill = noneFields(readKey(storage, SETTINGS_STORAGE_KEY));
      await fillAndApply(dueFill, gen);
      return;
    }
    applyResponse(state, gen);
  }

  async function bulkMergeLocked(gen: number): Promise<BulkOutcome> {
    if (gen !== generation) return "none";
    if (!access || !accessUsable() || !openDone || dueFill) return "blocked";
    const captured = scanPendings(storage, memoryPendings);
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
        return { kind: "send", captured, latest };
      }
      reportWrite(error);
      return "failed";
    }
    if (gen !== generation) return "failed";
    removeRecords(captured.entries);
    confirmPendingAccess(storage, memoryPendings);
    writeSeq++;
    clearWrite();
    if (response.found === "none") {
      dueFill = noneFields(before);
      return { kind: "fill", fields: dueFill };
    }
    applyResponse(response, gen);
    return "applied";
  }

  async function sendStepLocked(
    captured: PendingScan,
    entries: [SharedSettingKey, PendingRecord][],
    gen: number,
    applied: boolean,
  ): Promise<SendStep> {
    for (let index = 0; index < entries.length; index++) {
      const [field, record] = entries[index]!;
      if (gen !== generation) return { kind: "done", outcome: "failed" };
      if (!access || !accessUsable()) return { kind: "done", outcome: applied ? "applied" : "failed" };
      const before = readKey(storage, SETTINGS_STORAGE_KEY);
      let response: SettingsState;
      try {
        response = await access.merge({ [field]: record.value });
      } catch (error) {
        if (gen !== generation) return { kind: "done", outcome: "failed" };
        if (isUnavailable(error)) {
          handleUnavailable();
          return { kind: "done", outcome: applied ? "applied" : "failed" };
        }
        if (error instanceof SettingsFileError && (error.code === "invalid" || error.code === "too_large")) {
          reportWrite(error);
          removeRecords(captured.entries.filter((entry) => entry.field === field));
          continue;
        }
        reportWrite(error);
        continue;
      }
      if (gen !== generation) return { kind: "done", outcome: "failed" };
      removeRecords(captured.entries.filter((entry) => entry.field === field));
      confirmPendingAccess(storage, memoryPendings);
      writeSeq++;
      clearWrite();
      if (response.found === "none") {
        dueFill = noneFields(before);
        return { kind: "fill", fields: dueFill, remaining: entries.slice(index + 1) };
      }
      applyResponse(response, gen);
      applied = true;
    }
    return { kind: "done", outcome: applied ? "applied" : "failed" };
  }

  async function sendOneByOne(captured: PendingScan, latest: Map<SharedSettingKey, PendingRecord>, gen: number): Promise<FlushOutcome> {
    let applied = false;
    let entries = [...latest];
    while (entries.length > 0) {
      const step = await withOriginLock(() => sendStepLocked(captured, entries, gen, applied));
      if (step.kind === "done") return step.outcome;
      const filled = await fillAndApply(step.fields, gen);
      if (gen !== generation) return "failed";
      if (filled !== "applied") return "blocked";
      applied = true;
      entries = step.remaining;
    }
    return applied ? "applied" : "failed";
  }

  async function flushPendings(gen: number): Promise<FlushOutcome> {
    return serializeFlush(async () => {
      const bulk = await withOriginLock(() => bulkMergeLocked(gen));
      if (bulk === "none" || bulk === "applied" || bulk === "failed" || bulk === "blocked") return bulk;
      if (bulk.kind === "send") return sendOneByOne(bulk.captured, bulk.latest, gen);
      const filled = await fillAndApply(bulk.fields, gen);
      if (gen !== generation) return "failed";
      return filled === "applied" ? "applied" : "blocked";
    });
  }

  function scheduleFlush() {
    if (!openDone || dueFill) return;
    if (!access || !accessUsable()) return;
    const gen = generation;
    void (async () => {
      if (gen !== generation || !accessUsable() || !openDone || dueFill) return;
      await flushPendings(gen);
    })().catch(() => undefined);
  }

  async function notifyWallpaper(version: string | null, gen: number) {
    if (!options.onWallpaper) return;
    const usesPhoto = settings.glassBackdrop === "image" && settings.preset.startsWith("glass");
    let photo: WallpaperData | null = null;
    if (usesPhoto && access && accessUsable()) {
      try {
        photo = await access.wallpaperRead();
        if (gen === generation) confirmPendingAccess(storage, memoryPendings);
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
    if (dueFill) return;
    const readState = await readFresh(gen);
    if (!readState) return;
    if (dueFill) return;
    prefsMigrated = readPrefsMigrated(storage, beforeFile);
    const hadPendings = scanPendings(storage, memoryPendings).entries.length > 0;
    let last: SettingsState | null = readState;
    if (!prefsMigrated || readState.found === "none") {
      dueFill = noneFields(readKey(storage, SETTINGS_STORAGE_KEY));
      const outcome = await fillAndApply(dueFill, gen);
      if (gen !== generation) return;
      if (outcome !== "applied") return;
      if (appliedVersion !== null) markPrefsMigrated();
      last = null;
    }
    openDone = true;
    const flushOutcome = await flushPendings(gen);
    if (gen !== generation) return;
    if (flushOutcome === "blocked") return;
    if (flushOutcome === "none" && hadPendings) {
      await refreshFromFile(gen);
      await finishMigration();
      return;
    }
    if (dueFill) return;
    if (flushOutcome !== "applied" && last) applyResponse(last, gen);
    await finishMigration();
  }

  async function performCheck(gen: number) {
    if (!access || !accessUsable()) return;
    if (dueFill) {
      const outcome = await fillAndApply(dueFill, gen);
      if (gen !== generation) return;
      if (outcome !== "applied") return;
      await finishMigration();
    }
    if (!openDone) {
      await runOpenFlow(gen);
      return;
    }
    if (dueFill) return;
    const outcome = await flushPendings(gen);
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
    confirmPendingAccess(storage, memoryPendings);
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
        for (const [field, value] of shared) queuePending(field, value);
        if (openDone && !dueFill) scheduleFlush();
        else triggerCheck();
      }
    },
    check() {
      return runCheck();
    },
  };
}
