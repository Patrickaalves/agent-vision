import { afterEach, describe, expect, test, vi } from "vitest";
import {
  SettingsBackendUnavailable,
  SettingsFileError,
  type SettingsAccess,
  type SettingsState,
  type WallpaperData,
} from "@/lib/app-settings";
import { SETTINGS_PENDING_LOCK, createSettingsSync, type SettingsSyncFailure, type SettingsSyncOptions } from "@/lib/settings-sync";
import { SETTINGS_PENDING_PREFIX } from "@/lib/settings-pending";
import { SETTINGS_BEFORE_FILE_KEY, SETTINGS_PREFS_MIGRATED_KEY } from "@/lib/settings-migration";
import type { SettingsStorage } from "@/lib/settings-storage";
import {
  LOCAL_KEYS,
  MASCOTS_FROM,
  RUN_KEYS,
  SETTINGS_STORAGE_KEY,
  SHARED_KEYS,
  parseUserSettings,
  type UserSettings,
} from "@/lib/user-settings";

class FakeStorage implements SettingsStorage {
  readonly map = new Map<string, string>();
  get length() { return this.map.size; }
  key(index: number) { return [...this.map.keys()][index] ?? null; }
  getItem(key: string) { return this.map.get(key) ?? null; }
  setItem(key: string, value: string) { this.map.set(key, value); }
  removeItem(key: string) { this.map.delete(key); }
  rawSettings(): Record<string, unknown> {
    const text = this.getItem(SETTINGS_STORAGE_KEY);
    return text ? JSON.parse(text) as Record<string, unknown> : {};
  }
  pendingKeys() {
    return [...this.map.keys()].filter((key) => key.startsWith(SETTINGS_PENDING_PREFIX));
  }
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function createBackend(initial?: Record<string, unknown>) {
  let settings: Record<string, unknown> = initial ? clone(initial) : {};
  let present = initial !== undefined;
  let version: string | null = present ? "v1" : null;
  let wallpaper: string | null = null;
  let seq = present ? 1 : 0;
  const nextVersion = () => `v${++seq}`;
  const snapshot = (found: SettingsState["found"]): SettingsState => ({
    found, settings: clone(settings), version, wallpaper,
  });

  const file = {
    get settings() { return settings; },
    get version() { return version; },
    get present() { return present; },
    get wallpaper() { return wallpaper; },
    setWallpaper(next: string | null) { wallpaper = next; },
    setExternal(next: Record<string, unknown>) {
      settings = clone(next);
      present = true;
      version = nextVersion();
    },
    deleteFile() {
      settings = {};
      present = false;
      version = null;
    },
  };

  function makeAccess() {
    const read = vi.fn(async (): Promise<SettingsState> => snapshot(present ? "ok" : "none"));
    const versionCall = vi.fn(async () => ({ version, wallpaper }));
    const merge = vi.fn(async (set: Record<string, unknown>): Promise<SettingsState> => {
      const found: SettingsState["found"] = present ? "ok" : "none";
      let changed = false;
      for (const [key, value] of Object.entries(set)) {
        if (JSON.stringify(settings[key]) !== JSON.stringify(value)) {
          settings[key] = clone(value);
          changed = true;
        }
      }
      if (!present && Object.keys(set).length > 0) {
        present = true;
        changed = true;
      }
      if (changed) version = nextVersion();
      return snapshot(found);
    });
    const fill = vi.fn(async (set: Record<string, unknown>) => {
      const found: SettingsState["found"] = present ? "ok" : "none";
      const added: string[] = [];
      for (const [key, value] of Object.entries(set)) {
        if (!(key in settings)) {
          settings[key] = clone(value);
          added.push(key);
        }
      }
      if (added.length > 0) {
        present = true;
        version = nextVersion();
      }
      return { ...snapshot(found), added };
    });
    const wallpaperRead = vi.fn(async (): Promise<WallpaperData> => ({
      version: wallpaper,
      type: wallpaper ? "image/png" : null,
      data: wallpaper ? "AAAA" : null,
    }));
    const access = {
      kind: "tauri" as const,
      get unavailable() { return false; },
      read,
      version: versionCall,
      merge,
      fill,
      wallpaperRead,
      wallpaperReplace: vi.fn(async () => ({ version: nextVersion(), written: true })),
      wallpaperRemove: vi.fn(async () => { wallpaper = null; return { version: null, written: true as const }; }),
    } satisfies SettingsAccess;
    return { access, mocks: { read, version: versionCall, merge, fill, wallpaperRead } };
  }

  return { file, makeAccess, initialSettings: initial };
}

function migrated(storage: FakeStorage, settings: Record<string, unknown>) {
  storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  storage.setItem(SETTINGS_BEFORE_FILE_KEY, JSON.stringify({ settings: JSON.stringify(settings), done: false }));
  storage.setItem(SETTINGS_PREFS_MIGRATED_KEY, "true");
}

async function settle() {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

function manualLocks() {
  let active = false;
  const queue: (() => void)[] = [];
  const runNext = () => {
    const next = queue.shift();
    if (!next) {
      active = false;
      return;
    }
    active = true;
    next();
  };
  const request = <T,>(_name: string, callback: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const start = () => {
        Promise.resolve().then(callback).then(resolve, reject).finally(() => {
          active = false;
          runNext();
        });
      };
      if (active) queue.push(start);
      else {
        active = true;
        start();
      }
    });
  return { request };
}

const cleanups: (() => void)[] = [];

function open(options: Omit<SettingsSyncOptions, "onSettings"> & { onSettings?: (s: UserSettings) => void }) {
  const applied: UserSettings[] = [];
  const errors: SettingsSyncFailure[] = [];
  const wallpaper: (string | null)[] = [];
  const sync = createSettingsSync({
    ...options,
    onSettings: (next) => {
      applied.push(next);
      options.onSettings?.(next);
    },
    onError: (failure) => errors.push(failure),
    onWallpaper: options.onWallpaper ?? ((version) => wallpaper.push(version)),
  });
  cleanups.push(() => sync.stop());
  return { sync, applied, errors, wallpaper };
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("abertura e arquivo", () => {
  test("sem av.settings local, monta com os valores do arquivo e guarda a cópia", async () => {
    const backend = createBackend({ theme: "dark", language: "pt-BR" });
    const { access, mocks } = backend.makeAccess();
    const storage = new FakeStorage();
    const { sync, applied } = open({ access, storage });
    sync.start();
    await sync.check();
    expect(sync.settings).toMatchObject({ theme: "dark", language: "pt-BR" });
    expect(applied.at(-1)).toMatchObject({ theme: "dark", language: "pt-BR" });
    expect(storage.rawSettings()).toMatchObject({ theme: "dark", language: "pt-BR", mascotsFrom: MASCOTS_FROM });
    expect(mocks.fill).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.getItem(SETTINGS_BEFORE_FILE_KEY)!)).toEqual({ settings: null, done: false });
    expect(storage.getItem(SETTINGS_PREFS_MIGRATED_KEY)).toBe("true");
  });

  test("onReady é chamado uma vez depois de aplicar o arquivo", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    const { access } = backend.makeAccess();
    const order: string[] = [];
    const ready = vi.fn(() => { order.push("ready"); });
    const { sync } = open({ access, storage, onReady: ready, onSettings: () => order.push("settings") });
    sync.start();
    await sync.check();
    await sync.check();
    expect(ready).toHaveBeenCalledTimes(1);
    expect(order.at(-1)).toBe("ready");
    expect(order.slice(0, -1)).toContain("settings");
  });

  test("onReady não dispara quando a leitura do arquivo falha", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access, mocks } = backend.makeAccess();
    mocks.read.mockRejectedValue(new SettingsFileError("busy", "trava"));
    const ready = vi.fn();
    const { sync } = open({ access, storage, onReady: ready });
    sync.start();
    await sync.check();
    expect(ready).not.toHaveBeenCalled();
  });

  test("sem armazenamento local, monta com o arquivo e segue em memória", async () => {
    const backend = createBackend({ theme: "dark", language: "pt-BR" });
    const { access } = backend.makeAccess();
    const { sync } = open({ access, storage: null });
    sync.start();
    await sync.check();
    expect(sync.settings).toMatchObject({ theme: "dark", language: "pt-BR" });
    sync.change({ accent: "pink" });
    expect(sync.settings.accent).toBe("pink");
  });

  test("muda o arquivo no disco e a tela recebe a mudança sem recarregar", async () => {
    const backend = createBackend({ theme: "system", language: "en" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "system", language: "en" });
    const { access } = backend.makeAccess();
    const { sync, applied } = open({ access, storage });
    sync.start();
    await sync.check();
    const before = applied.length;
    backend.file.setExternal({ theme: "dark", language: "pt-BR" });
    window.dispatchEvent(new Event("focus"));
    await settle();
    await sync.check();
    expect(applied.length).toBeGreaterThan(before);
    expect(sync.settings).toMatchObject({ theme: "dark", language: "pt-BR" });
    expect(storage.rawSettings()).toMatchObject({ theme: "dark", language: "pt-BR" });
  });

  test("grava só o campo mudado, cria o pendente e o apaga quando o merge dá certo", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", campoFuturo: 7, terminalGpu: true });
    const { access, mocks } = backend.makeAccess();
    const { sync } = open({ access, storage });
    sync.start();
    await sync.check();

    sync.change({ accent: "pink" });
    expect(sync.settings.accent).toBe("pink");
    expect(storage.pendingKeys()).toHaveLength(1);
    await settle();
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(mocks.merge.mock.calls[0]![0]).toEqual({ accent: "pink" });
    expect(backend.file.settings).toEqual({ theme: "dark", accent: "pink" });
    expect(storage.pendingKeys()).toEqual([]);
    expect(storage.rawSettings()).toMatchObject({ theme: "dark", accent: "pink", campoFuturo: 7, terminalGpu: true });
  });

  test("campo local vai só para av.settings, relendo a chave e preservando o resto", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", campoFuturo: 7 });
    const { access, mocks } = backend.makeAccess();
    const { sync } = open({ access, storage });
    sync.start();
    await sync.check();

    // Outra aba da mesma origem gravou no meio do caminho.
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: "light", accent: "pink", campoFuturo: 9, detailsOpen: true }));
    sync.change({ terminalGpu: false, detailsOpen: false });
    expect(mocks.merge).not.toHaveBeenCalled();
    expect(storage.pendingKeys()).toEqual([]);
    expect(storage.rawSettings()).toEqual({
      theme: "light", accent: "pink", campoFuturo: 9, detailsOpen: false, terminalGpu: false,
    });
  });
});

describe("falha ao salvar e recarga", () => {
  test("leitura do arquivo com pendente não desfaz a mudança local ainda sendo gravada", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access, mocks } = backend.makeAccess();
    const { sync } = open({ access, storage });
    sync.start();
    await sync.check();
    mocks.merge.mockRejectedValue(new SettingsFileError("busy", "trava"));
    sync.change({ accent: "pink" });
    await settle();
    expect(storage.pendingKeys()).toHaveLength(1);
    backend.file.setExternal({ theme: "light" });
    window.dispatchEvent(new Event("focus"));
    await settle();
    await sync.check();
    expect(sync.settings).toMatchObject({ theme: "light", accent: "pink" });
    expect(storage.rawSettings()).toMatchObject({ theme: "light", accent: "pink" });
    expect(storage.pendingKeys()).toHaveLength(1);
  });

  test("falha ao salvar avisa uma vez, mantém o pendente e a mudança sobrevive ao recarregar", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const first = backend.makeAccess();
    const a = open({ access: first.access, storage });
    a.sync.start();
    await a.sync.check();

    first.mocks.merge.mockRejectedValueOnce(new SettingsFileError("busy", "trava"));
    a.sync.change({ accent: "pink" });
    await settle();
    first.mocks.merge.mockRejectedValueOnce(new SettingsFileError("io", "disco"));
    a.sync.change({ theme: "light" });
    await settle();
    expect(a.errors).toHaveLength(1);
    expect(a.errors[0]!.code).toBe("busy");
    expect(storage.pendingKeys()).toHaveLength(2);
    expect(a.sync.settings).toMatchObject({ accent: "pink", theme: "light" });
    a.sync.stop();

    // Recarregou: as pendências continuam e a nova janela manda tudo junto.
    const second = backend.makeAccess();
    const b = open({ access: second.access, storage });
    b.sync.start();
    await b.sync.check();
    await settle();
    expect(second.mocks.merge).toHaveBeenCalled();
    expect(second.mocks.merge.mock.calls.at(-1)![0]).toEqual({ theme: "light", accent: "pink" });
    expect(backend.file.settings).toEqual({ theme: "light", accent: "pink" });
    expect(storage.pendingKeys()).toEqual([]);
    expect(b.sync.settings).toMatchObject({ theme: "light", accent: "pink" });
    expect(b.errors).toEqual([]);
  });

  test("campo local com armazenamento cheio vale até fechar a janela", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access } = backend.makeAccess();
    const { sync, applied } = open({ access, storage });
    sync.start();
    await sync.check();
    vi.spyOn(storage, "setItem").mockImplementation(() => { throw new DOMException("cheio", "QuotaExceededError"); });
    sync.change({ detailsOpen: false });
    expect(sync.settings.detailsOpen).toBe(false);
    backend.file.setExternal({ theme: "light" });
    const base = applied.length;
    window.dispatchEvent(new Event("focus"));
    await settle();
    await sync.check();
    expect(sync.settings).toMatchObject({ theme: "light", detailsOpen: false });
    for (const entry of applied.slice(base)) expect(entry.detailsOpen).toBe(false);
  });

  test("armazenamento cheio avisa e ainda aplica a mudança na sessão", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access } = backend.makeAccess();
    const { sync, errors } = open({ access, storage });
    sync.start();
    await sync.check();
    vi.spyOn(storage, "setItem").mockImplementation(() => { throw new DOMException("cheio", "QuotaExceededError"); });
    sync.change({ accent: "pink" });
    expect(sync.settings.accent).toBe("pink");
    expect(errors.some((error) => error.code === "storage")).toBe(true);
  });

  test("pendente em memória enviado não é regravado quando o armazenamento abre espaço no meio", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access, mocks } = backend.makeAccess();
    const { sync } = open({ access, storage });
    sync.start();
    await sync.check();
    const setItem = vi.spyOn(storage, "setItem").mockImplementation(() => { throw new DOMException("cheio", "QuotaExceededError"); });
    const originalMerge = mocks.merge.getMockImplementation()!;
    let releaseMerge!: () => void;
    const gate = new Promise<void>((resolve) => { releaseMerge = resolve; });
    mocks.merge.mockImplementationOnce(async (set) => {
      await gate;
      return originalMerge(set);
    });
    sync.change({ accent: "pink" });
    await settle();
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(storage.pendingKeys()).toEqual([]);
    setItem.mockRestore();
    releaseMerge();
    await settle();
    await settle();
    expect(storage.pendingKeys()).toEqual([]);
    expect(sync.settings.accent).toBe("pink");
    expect(backend.file.settings).toMatchObject({ accent: "pink" });
    const merges = mocks.merge.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await settle();
    await sync.check();
    expect(mocks.merge).toHaveBeenCalledTimes(merges);
  });

  test("primeira leitura falha, a mudança fica pendente e chega ao arquivo na próxima abertura", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const first = backend.makeAccess();
    first.mocks.read.mockRejectedValue(new SettingsFileError("busy", "trava"));
    const a = open({ access: first.access, storage });
    a.sync.start();
    await a.sync.check();
    expect(a.errors.length).toBeGreaterThan(0);

    a.sync.change({ accent: "pink" });
    expect(storage.pendingKeys()).toHaveLength(1);
    a.sync.stop();

    const second = backend.makeAccess();
    const b = open({ access: second.access, storage });
    b.sync.start();
    await b.sync.check();
    await settle();
    expect(b.sync.settings).toMatchObject({ theme: "dark", accent: "pink" });
    expect(backend.file.settings).toMatchObject({ theme: "dark", accent: "pink" });
    expect(storage.pendingKeys()).toEqual([]);
  });

  test("ausência confirmada e origem nunca migrada apaga o before-file e todos os pendentes, de qualquer página", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    const original = JSON.stringify({ theme: "dark" });
    storage.setItem(SETTINGS_STORAGE_KEY, original);
    storage.setItem(
      SETTINGS_PENDING_PREFIX + "outra-aba",
      JSON.stringify({ at: 1, field: "accent", value: "pink" }),
    );
    let rejectRead!: (error: unknown) => void;
    const first = backend.makeAccess();
    first.mocks.read.mockImplementationOnce(() => new Promise<SettingsState>((_, reject) => { rejectRead = reject; }));
    const a = open({ access: first.access, storage });
    a.sync.start();
    await settle();
    a.sync.change({ theme: "light" });
    expect(storage.pendingKeys().sort()).toHaveLength(2);
    expect(storage.getItem(SETTINGS_BEFORE_FILE_KEY)).not.toBeNull();

    rejectRead(new SettingsBackendUnavailable());
    await settle();
    await a.sync.check();
    expect(storage.pendingKeys()).toEqual([]);
    expect(storage.getItem(SETTINGS_BEFORE_FILE_KEY)).toBeNull();
    expect(storage.rawSettings()).toMatchObject({ theme: "light" });
  });

  test("before-file e pendente antigos não ganham de av.settings quando a origem reaparece", async () => {
    const storage = new FakeStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: "dark" }));
    storage.setItem(SETTINGS_BEFORE_FILE_KEY, JSON.stringify({ settings: JSON.stringify({ theme: "dark", accent: "pink" }), done: false }));
    storage.setItem(SETTINGS_PENDING_PREFIX + "antigo", JSON.stringify({ at: 1, field: "accent", value: "pink" }));
    const absent = createBackend();
    const gone = absent.makeAccess();
    gone.mocks.read.mockRejectedValue(new SettingsBackendUnavailable());
    const before = open({ access: gone.access, storage });
    before.sync.start();
    await before.sync.check();
    before.sync.change({ theme: "light" });
    expect(before.sync.settings.theme).toBe("light");
    expect(storage.pendingKeys()).toEqual([]);
    expect(storage.getItem(SETTINGS_BEFORE_FILE_KEY)).toBeNull();
    before.sync.stop();

    const backend = createBackend();
    const after = open({ access: backend.makeAccess().access, storage });
    after.sync.start();
    await after.sync.check();
    expect(after.sync.settings).toMatchObject({ theme: "light", accent: "preset" });
    expect(backend.file.settings).toMatchObject({ theme: "light" });
    expect(backend.file.settings).not.toHaveProperty("accent");
  });
});

describe("duas janelas", () => {
  test("abertura relê quando outra aba envia os pendentes enquanto ela espera a trava", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    storage.setItem(SETTINGS_PENDING_PREFIX + "p1", JSON.stringify({ at: 1, field: "accent", value: "pink" }));
    const locks = manualLocks();
    let release!: () => void;
    const blocker = new Promise<void>((resolve) => { release = resolve; });
    void locks.request(SETTINGS_PENDING_LOCK, () => blocker);
    const b = open({ access: backend.makeAccess().access, storage, locks });
    b.sync.start();
    const bCheck = b.sync.check();
    await settle();
    const a = open({ access: backend.makeAccess().access, storage, locks });
    a.sync.start();
    const aCheck = a.sync.check();
    await settle();
    release();
    await Promise.all([bCheck, aCheck]);
    await settle();
    expect(a.sync.settings.accent).toBe("pink");
    expect(a.applied.every((entry) => entry.accent === "pink")).toBe(true);
    expect(storage.pendingKeys()).toEqual([]);
    expect(backend.file.settings).toMatchObject({ theme: "dark", accent: "pink" });
  });
  test("duas abas com o mesmo armazenamento mudam campos diferentes sem se apagar", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const a = open({ access: backend.makeAccess().access, storage });
    const b = open({ access: backend.makeAccess().access, storage });
    a.sync.start();
    b.sync.start();
    await Promise.all([a.sync.check(), b.sync.check()]);
    a.sync.change({ accent: "pink" });
    b.sync.change({ language: "pt-BR" });
    await settle();
    await settle();
    await settle();
    expect(backend.file.settings).toEqual({ theme: "dark", accent: "pink", language: "pt-BR" });
    expect(storage.pendingKeys()).toEqual([]);
    expect(a.sync.settings).toMatchObject({ accent: "pink", language: "pt-BR" });
  });

  test("mesmo campo mudado de novo com o envio em voo vale o valor novo e é enviado depois", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access, mocks } = backend.makeAccess();
    const { sync, applied } = open({ access, storage });
    sync.start();
    await sync.check();
    const originalMerge = mocks.merge.getMockImplementation()!;
    let releaseMerge!: () => void;
    const gate = new Promise<void>((resolve) => { releaseMerge = resolve; });
    mocks.merge.mockImplementationOnce(async (set) => {
      await gate;
      return originalMerge(set);
    });
    sync.change({ accent: "pink" });
    await settle();
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(mocks.merge.mock.calls[0]![0]).toEqual({ accent: "pink" });
    sync.change({ accent: "blue" });
    expect(sync.settings.accent).toBe("blue");
    expect(storage.pendingKeys()).toHaveLength(2);
    releaseMerge();
    await settle();
    await settle();
    await settle();
    expect(sync.settings.accent).toBe("blue");
    expect(backend.file.settings.accent).toBe("blue");
    expect(mocks.merge.mock.calls.map(([set]) => set)).toEqual([{ accent: "pink" }, { accent: "blue" }]);
    expect(storage.pendingKeys()).toEqual([]);
    expect(applied.at(-1)?.accent).toBe("blue");
  });

  test("campos diferentes não apagam a mudança uma da outra", async () => {
    const backend = createBackend({ theme: "dark" });
    const storageA = new FakeStorage();
    const storageB = new FakeStorage();
    migrated(storageA, { theme: "dark" });
    migrated(storageB, { theme: "dark" });
    const a = open({ access: backend.makeAccess().access, storage: storageA });
    const b = open({ access: backend.makeAccess().access, storage: storageB });
    a.sync.start();
    b.sync.start();
    await Promise.all([a.sync.check(), b.sync.check()]);
    a.sync.change({ accent: "pink" });
    b.sync.change({ language: "pt-BR" });
    await settle();
    expect(backend.file.settings).toEqual({ theme: "dark", accent: "pink", language: "pt-BR" });
    expect(storageA.pendingKeys()).toEqual([]);
    expect(storageB.pendingKeys()).toEqual([]);
  });
});

describe("merge recusado por campo", () => {
  for (const code of ["invalid", "too_large"] as const) {
    test(`merge com ${code} envia um campo por vez e apaga só o recusado`, async () => {
      const backend = createBackend({ theme: "dark" });
      const storage = new FakeStorage();
      migrated(storage, { theme: "dark" });
      const { access, mocks } = backend.makeAccess();
      const originalMerge = mocks.merge.getMockImplementation()!;
      mocks.merge.mockImplementation(async (set) => {
        if ("accent" in set) throw new SettingsFileError(code, "recusado");
        return originalMerge(set);
      });
      const { sync, errors } = open({ access, storage });
      sync.start();
      await sync.check();
      sync.change({ accent: "pink" });
      sync.change({ language: "pt-BR" });
      await settle();
      await settle();
      await settle();
      expect(errors.map((error) => error.code)).toEqual([code]);
      expect(mocks.merge).toHaveBeenCalledWith({ accent: "pink" });
      expect(mocks.merge).toHaveBeenCalledWith({ language: "pt-BR" });
      expect(backend.file.settings).toMatchObject({ theme: "dark", language: "pt-BR" });
      expect(backend.file.settings).not.toHaveProperty("accent");
      expect(storage.pendingKeys()).toEqual([]);
    });
  }
});

describe("migração", () => {
  test("a segunda origem não substitui campos gravados, não repete o fill e guarda a cópia antiga", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    const original = JSON.stringify({ theme: "light", accent: "pink" });
    storage.setItem(SETTINGS_STORAGE_KEY, original);
    const first = backend.makeAccess();
    const a = open({ access: first.access, storage });
    a.sync.start();
    await a.sync.check();
    expect(first.mocks.fill).toHaveBeenCalledTimes(1);
    expect(first.mocks.fill.mock.calls[0]![0]).toMatchObject({ theme: "light", accent: "pink" });
    expect(backend.file.settings).toEqual({ theme: "dark", accent: "pink" });
    expect(a.sync.settings).toMatchObject({ theme: "dark", accent: "pink" });
    const before = JSON.parse(storage.getItem(SETTINGS_BEFORE_FILE_KEY)!);
    expect(before).toEqual({ settings: original, done: false });
    expect(storage.getItem(SETTINGS_PREFS_MIGRATED_KEY)).toBe("true");

    // Abrir de novo não roda a migração de novo.
    a.sync.stop();
    const second = backend.makeAccess();
    const b = open({ access: second.access, storage });
    b.sync.start();
    await b.sync.check();
    expect(second.mocks.fill).not.toHaveBeenCalled();
    expect(b.sync.settings).toMatchObject({ theme: "dark", accent: "pink" });
    expect(JSON.parse(storage.getItem(SETTINGS_BEFORE_FILE_KEY)!)).toEqual({ settings: original, done: false });
  });

  test("migra a autonomia antiga quando av.settings não existe e não leva chaves do daemon", async () => {
    const backend = createBackend();
    const storage = new FakeStorage();
    storage.setItem("av.autonomy", JSON.stringify("read_only"));
    storage.setItem("av.agent", JSON.stringify("codex"));
    const { access, mocks } = backend.makeAccess();
    const { sync } = open({ access, storage });
    sync.start();
    await sync.check();
    expect(mocks.fill.mock.calls[0]![0]).toMatchObject({ autonomy: "read_only" });
    expect(mocks.fill.mock.calls[0]![0]).not.toHaveProperty("agent");
    expect(backend.file.settings).toMatchObject({ autonomy: "read_only" });
    expect(backend.file.settings).not.toHaveProperty("agent");
  });

  test("done só vira true quando a foto também migrou, e preserva a cópia antiga", async () => {
    const backend = createBackend();
    const storage = new FakeStorage();
    const original = JSON.stringify({ theme: "dark" });
    storage.setItem(SETTINGS_STORAGE_KEY, original);
    const migrate = vi.fn(async () => true);
    const { access, mocks } = backend.makeAccess();
    const { sync } = open({ access, storage, migrateWallpaper: migrate });
    sync.start();
    await sync.check();
    expect(mocks.fill).toHaveBeenCalled();
    expect(migrate).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.getItem(SETTINGS_BEFORE_FILE_KEY)!)).toEqual({ settings: original, done: true });

    // Sem o ponto de extensão da foto, done fica false e a cópia continua recuperável.
    const otherBackend = createBackend();
    const otherStorage = new FakeStorage();
    otherStorage.setItem(SETTINGS_STORAGE_KEY, original);
    const other = open({ access: otherBackend.makeAccess().access, storage: otherStorage });
    other.sync.start();
    await other.sync.check();
    expect(JSON.parse(otherStorage.getItem(SETTINGS_BEFORE_FILE_KEY)!)).toEqual({ settings: original, done: false });
    expect(otherStorage.getItem(SETTINGS_PREFS_MIGRATED_KEY)).toBe("true");
  });

  test("primeira leitura falha e a mudança preserva o before-file original byte a byte", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    const original = JSON.stringify({ theme: "dark", accent: "pink", campoFuturo: 7 });
    storage.setItem(SETTINGS_STORAGE_KEY, original);
    const first = backend.makeAccess();
    first.mocks.read.mockRejectedValueOnce(new SettingsFileError("io", "disco"));
    const a = open({ access: first.access, storage });
    a.sync.start();
    await a.sync.check();
    expect(a.errors).toHaveLength(1);

    a.sync.change({ theme: "light" });
    const stored = storage.getItem(SETTINGS_BEFORE_FILE_KEY);
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored!).settings).toBe(original);
    a.sync.stop();

    const b = open({ access: backend.makeAccess().access, storage });
    b.sync.start();
    await b.sync.check();
    expect(JSON.parse(storage.getItem(SETTINGS_BEFORE_FILE_KEY)!).settings).toBe(original);
  });

  test("abertura incompleta com fill da migração recusado não envia merge nem troca o resto", async () => {
    const backend = createBackend({ theme: "light" });
    const storage = new FakeStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: "dark", accent: "pink" }));
    const { access, mocks } = backend.makeAccess();
    mocks.fill.mockRejectedValue(new SettingsFileError("busy", "trava"));
    const { sync, errors } = open({ access, storage });
    sync.start();
    await sync.check();
    expect(errors.length).toBeGreaterThan(0);
    expect(mocks.fill).toHaveBeenCalledTimes(1);

    sync.change({ language: "pt-BR" });
    await settle();
    await settle();
    expect(mocks.merge).not.toHaveBeenCalled();
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    expect(storage.rawSettings()).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    expect(storage.pendingKeys()).toHaveLength(1);
  });

  test("readCliMascots continua valendo na migração e ao aplicar a resposta do arquivo", async () => {
    const backend = createBackend();
    const storage = new FakeStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ companion: "cli" }));
    const { access, mocks } = backend.makeAccess();
    const migration = open({ access, storage });
    migration.sync.start();
    await migration.sync.check();
    const team = { claude_code: "pkg:cat-mascot/cat", codex: "pkg:octopus-mascot/octopus", agy: "pkg:robot-mascot/robot" };
    expect(mocks.fill.mock.calls[0]![0]).toMatchObject({ companion: "cli", cliMascots: team });
    expect(migration.sync.settings.cliMascots).toEqual(team);
    expect(parseUserSettings(storage.rawSettings() as never).cliMascots).toEqual(team);
    expect(storage.rawSettings().mascotsFrom).toBe(MASCOTS_FROM);

    // Resposta já assentada do arquivo não reexpande o time antigo.
    const settledBackend = createBackend({ companion: "cli", cliMascots: { codex: "owl" } });
    const settledStorage = new FakeStorage();
    migrated(settledStorage, { companion: "cli", cliMascots: { codex: "owl" } });
    const settled = open({ access: settledBackend.makeAccess().access, storage: settledStorage });
    settled.sync.start();
    await settled.sync.check();
    expect(settled.sync.settings.cliMascots).toEqual({ codex: "owl" });
    expect(parseUserSettings(settledStorage.rawSettings() as never).cliMascots).toEqual({ codex: "owl" });
    expect(settledBackend.file.settings.cliMascots).toEqual({ codex: "owl" });
  });
});

describe("found: none", () => {
  test("read none não troca as preferências por padrões e espera o fill", async () => {
    const backend = createBackend();
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const { access, mocks } = backend.makeAccess();
    mocks.fill.mockRejectedValueOnce(new SettingsFileError("busy", "trava"));
    const { sync, applied, errors } = open({ access, storage });
    sync.start();
    await sync.check();
    expect(errors).toHaveLength(1);
    expect(applied).toEqual([]);
    expect(storage.rawSettings()).toMatchObject({ theme: "dark", accent: "pink" });

    // A próxima conferência recomeça pelo read e pelo fill; aí sim aplica.
    await sync.check();
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "pink" });
    expect(storage.rawSettings()).toMatchObject({ theme: "dark", accent: "pink" });
    expect(backend.file.settings).toMatchObject({ theme: "dark", accent: "pink" });
  });

  test("merge que devolve none é ignorado e o fill aplica o arquivo inteiro", async () => {
    const backend = createBackend({ theme: "dark", accent: "pink" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const { access } = backend.makeAccess();
    const { sync, applied } = open({ access, storage });
    sync.start();
    await sync.check();
    backend.file.deleteFile();
    const base = applied.length;
    sync.change({ language: "pt-BR" });
    await settle();
    // Nenhuma aplicação intermediária trocou o resto por padrões.
    for (const entry of applied.slice(base)) {
      expect(entry).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    }
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    expect(backend.file.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    expect(storage.rawSettings()).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
  });

  test("se o fill depois do merge none falhar, nada é aplicado e a próxima conferência repete", async () => {
    const backend = createBackend({ theme: "dark", accent: "pink" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const { access, mocks } = backend.makeAccess();
    const { sync, applied, errors } = open({ access, storage });
    sync.start();
    await sync.check();
    backend.file.deleteFile();
    mocks.fill.mockRejectedValueOnce(new SettingsFileError("io", "disco"));
    const base = applied.length;
    sync.change({ language: "pt-BR" });
    await settle();
    expect(errors).toHaveLength(1);
    expect(applied.slice(base)).toEqual([expect.objectContaining({ language: "pt-BR", theme: "dark", accent: "pink" })]);
    // Nada da resposta none foi aplicado.
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    const firstFill = mocks.fill.mock.calls.at(-1)![0];
    expect(firstFill).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });

    // Próxima conferência começa pelo fill, com os mesmos campos, antes de qualquer read/version.
    const fillCalls = mocks.fill.mock.calls.length;
    const versionCalls = mocks.version.mock.calls.length;
    const readCalls = mocks.read.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await settle();
    await sync.check();
    expect(mocks.fill).toHaveBeenCalledTimes(fillCalls + 1);
    expect(mocks.fill.mock.calls.at(-1)![0]).toEqual(firstFill);
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    const fillOrder = mocks.fill.mock.invocationCallOrder[fillCalls]!;
    for (const order of mocks.version.mock.invocationCallOrder.slice(versionCalls)) expect(fillOrder).toBeLessThan(order);
    for (const order of mocks.read.mock.invocationCallOrder.slice(readCalls)) expect(fillOrder).toBeLessThan(order);
  });

  test("read none no refresh com fill falho guarda os campos para a próxima conferência", async () => {
    const backend = createBackend({ theme: "dark", accent: "pink" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const { access, mocks } = backend.makeAccess();
    const { sync, applied, errors } = open({ access, storage });
    sync.start();
    await sync.check();

    backend.file.deleteFile();
    mocks.fill.mockRejectedValueOnce(new SettingsFileError("busy", "trava"));
    await sync.check();
    expect(errors).toHaveLength(1);

    backend.file.setExternal({ language: "pt-BR" });
    const base = applied.length;
    await sync.check();
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    expect(backend.file.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    for (const entry of applied.slice(base)) {
      expect(entry).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    }
  });

  test("read none na abertura com fill falho guarda os campos para a próxima conferência", async () => {
    const backend = createBackend();
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const { access, mocks } = backend.makeAccess();
    mocks.fill.mockRejectedValueOnce(new SettingsFileError("busy", "trava"));
    const { sync, applied, errors } = open({ access, storage });
    sync.start();
    await sync.check();
    expect(errors).toHaveLength(1);
    expect(applied).toEqual([]);
    expect(storage.rawSettings()).toMatchObject({ theme: "dark", accent: "pink" });

    backend.file.setExternal({ language: "pt-BR" });
    await sync.check();
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    expect(backend.file.settings).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    for (const entry of applied) {
      expect(entry).toMatchObject({ theme: "dark", accent: "pink", language: "pt-BR" });
    }
  });

  test("conferência no version não aplica o arquivo do merge none enquanto o fill está em voo", async () => {
    const backend = createBackend({ theme: "dark", accent: "pink" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const { access, mocks } = backend.makeAccess();
    const originalFill = mocks.fill.getMockImplementation()!;
    const { sync, applied, errors } = open({ access, storage });
    sync.start();
    await sync.check();

    const keep = { theme: "dark", accent: "pink" };
    const assertKept = () => {
      expect(sync.settings).toMatchObject(keep);
      expect(storage.rawSettings()).toMatchObject(keep);
      for (const entry of applied) expect(entry).toMatchObject(keep);
    };
    assertKept();

    backend.file.deleteFile();
    let releaseVersion!: (value: { version: string | null; wallpaper: string | null }) => void;
    const versionGate = new Promise<{ version: string | null; wallpaper: string | null }>((resolve) => { releaseVersion = resolve; });
    let releaseFill!: () => void;
    const fillGate = new Promise<void>((resolve) => { releaseFill = resolve; });
    mocks.version.mockImplementationOnce(() => versionGate);
    mocks.fill.mockImplementationOnce(async (set) => {
      await fillGate;
      return originalFill(set);
    });

    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(mocks.version).toHaveBeenCalledTimes(1);

    sync.change({ language: "pt-BR" });
    await settle();
    await settle();
    expect(mocks.merge).toHaveBeenCalledWith({ language: "pt-BR" });
    expect(mocks.fill).toHaveBeenCalledTimes(1);
    assertKept();

    releaseVersion({ version: backend.file.version, wallpaper: null });
    await settle();
    await settle();
    assertKept();

    releaseFill();
    await settle();
    await settle();
    expect(errors).toEqual([]);
    expect(sync.settings).toMatchObject({ ...keep, language: "pt-BR" });
    expect(storage.rawSettings()).toMatchObject({ ...keep, language: "pt-BR" });
    expect(backend.file.settings).toMatchObject({ ...keep, language: "pt-BR" });
    assertKept();
  });

  test("read iniciado antes do merge none não aplica o arquivo incompleto quando o fill falha", async () => {
    const backend = createBackend({ theme: "dark", accent: "pink" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const { access, mocks } = backend.makeAccess();
    const { sync, applied, errors } = open({ access, storage });
    sync.start();
    await sync.check();

    const keep = { theme: "dark", accent: "pink" };
    const assertKept = () => {
      expect(sync.settings).toMatchObject(keep);
      expect(storage.rawSettings()).toMatchObject(keep);
      for (const entry of applied) expect(entry).toMatchObject(keep);
    };

    backend.file.setExternal({ theme: "dark", accent: "pink", language: "es" });
    let releaseRead!: (state: SettingsState) => void;
    const readGate = new Promise<SettingsState>((resolve) => { releaseRead = resolve; });
    mocks.read.mockImplementationOnce(() => readGate);

    const readCalls = mocks.read.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(mocks.read).toHaveBeenCalledTimes(readCalls + 1);
    assertKept();

    backend.file.deleteFile();
    mocks.fill.mockRejectedValueOnce(new SettingsFileError("busy", "trava"));
    sync.change({ language: "pt-BR" });
    await settle();
    await settle();
    expect(mocks.merge).toHaveBeenCalledWith({ language: "pt-BR" });
    expect(mocks.fill).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    assertKept();

    releaseRead({ found: "ok", settings: { language: "pt-BR" }, version: backend.file.version, wallpaper: null });
    await settle();
    await settle();
    assertKept();

    await sync.check();
    await settle();
    expect(sync.settings).toMatchObject({ ...keep, language: "pt-BR" });
    expect(storage.rawSettings()).toMatchObject({ ...keep, language: "pt-BR" });
    expect(backend.file.settings).toMatchObject({ ...keep, language: "pt-BR" });
    assertKept();
  });
});

describe("conferência", () => {
  test("confere no foco, ao ficar visível e a cada 3 s visível; escondida não consulta", async () => {
    vi.useFakeTimers();
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access, mocks } = backend.makeAccess();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { sync } = open({ access, storage });
    sync.start();
    await sync.check();
    mocks.version.mockClear();

    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    expect(mocks.version).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    mocks.version.mockClear();
    await vi.advanceTimersByTimeAsync(9000);
    await settle();
    expect(mocks.version).not.toHaveBeenCalled();

    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(mocks.version).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(mocks.version).toHaveBeenCalledTimes(2);
  });

  test("informa a versão da foto na conferência, inclusive quando igual, sem ler os bytes", async () => {
    const backend = createBackend({ preset: "glass", glassBackdrop: "image" });
    const storage = new FakeStorage();
    migrated(storage, { preset: "glass", glassBackdrop: "image" });
    const { access, mocks } = backend.makeAccess();
    const versions: (string | null)[] = [];
    const { sync } = open({ access, storage, onWallpaper: (version) => versions.push(version) });
    sync.start();
    await sync.check();
    versions.length = 0;

    backend.file.setWallpaper("w2");
    await sync.check();
    expect(versions).toEqual(["w2"]);
    expect(mocks.wallpaperRead).not.toHaveBeenCalled();

    // A versão igual à anterior também é informada; quem recebe descarta a repetição.
    await sync.check();
    expect(versions).toEqual(["w2", "w2"]);
    expect(mocks.wallpaperRead).not.toHaveBeenCalled();
  });

  test("informa a versão da foto trazida pela resposta de um read, de um merge e de um fill", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access } = backend.makeAccess();
    const versions: (string | null)[] = [];
    const { sync } = open({ access, storage, onWallpaper: (version) => versions.push(version) });
    sync.start();
    await sync.check();

    // Read: a preferência e a foto mudam juntas; a versão chega no fim do read e no fim de applyResponse.
    versions.length = 0;
    backend.file.setExternal({ theme: "light" });
    backend.file.setWallpaper("w-read");
    await sync.check();
    expect(versions).toEqual(["w-read", "w-read"]);

    // Merge: a foto já tinha mudado; a resposta do merge traz a versão nova pela primeira vez.
    versions.length = 0;
    backend.file.setWallpaper("w-merge");
    sync.change({ accent: "pink" });
    await settle();
    await settle();
    expect(versions).toEqual(["w-merge"]);
    expect(backend.file.settings).toMatchObject({ accent: "pink" });

    // Fill: o arquivo sumiu com foto nova; a resposta do fill traz a versão.
    versions.length = 0;
    backend.file.deleteFile();
    backend.file.setWallpaper("w-fill");
    await sync.check();
    expect(versions).toEqual(["w-fill", "w-fill"]);
  });

  test("descarta a resposta de um read antigo depois que um merge termina e lê de novo", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access, mocks } = backend.makeAccess();
    const { sync, applied } = open({ access, storage });
    sync.start();
    await sync.check();

    backend.file.setExternal({ theme: "light" });
    let releaseRead!: (state: SettingsState) => void;
    const stale = new Promise<SettingsState>((resolve) => { releaseRead = resolve; });
    mocks.read.mockClear();
    mocks.read.mockImplementationOnce(() => stale);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(mocks.read).toHaveBeenCalledTimes(1);

    // Um merge termina antes do read atrasado.
    sync.change({ accent: "pink" });
    await settle();
    expect(backend.file.settings).toEqual({ theme: "light", accent: "pink" });
    expect(sync.settings).toMatchObject({ theme: "light", accent: "pink" });

    // O read antigo chega com o conteúdo de antes do merge: é descartado e outro é feito.
    const beforeRelease = applied.length;
    releaseRead({ found: "ok", settings: { theme: "dark" }, version: "v2", wallpaper: null });
    await settle();
    await sync.check();
    expect(mocks.read.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(sync.settings).toMatchObject({ theme: "light", accent: "pink" });
    for (const entry of applied.slice(beforeRelease)) {
      expect(entry).toMatchObject({ theme: "light", accent: "pink" });
    }
  });

  test("fill em voo não sobrescreve uma mudança aplicada pelo merge", async () => {
    const backend = createBackend({ theme: "dark", accent: "pink" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const { access, mocks } = backend.makeAccess();
    const { sync, applied } = open({ access, storage });
    sync.start();
    await sync.check();

    backend.file.deleteFile();
    let releaseFill!: (state: SettingsState & { added: string[] }) => void;
    mocks.fill.mockImplementationOnce(() => new Promise<SettingsState & { added: string[] }>((resolve) => { releaseFill = resolve; }));
    const pendingCheck = sync.check();
    await settle();
    expect(mocks.fill).toHaveBeenCalledTimes(1);

    sync.change({ accent: "blue" });
    await settle();
    const base = applied.length;
    releaseFill({ found: "ok", settings: { theme: "dark", accent: "pink" }, version: "v-antiga", wallpaper: null, added: [] });
    await settle();
    await settle();
    await pendingCheck;
    await sync.check();
    await settle();
    for (const entry of applied.slice(base)) {
      expect(entry.accent).toBe("blue");
    }
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "blue" });
    expect(backend.file.settings).toMatchObject({ theme: "dark", accent: "blue" });
  });

  test("fill cuja gravação mudou durante a espera é descartado e relido", async () => {
    const backend = createBackend({ theme: "dark", accent: "pink" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark", accent: "pink" });
    const locks = {
      request: <T,>(_name: string, callback: () => Promise<T>) => callback(),
    };
    const { access, mocks } = backend.makeAccess();
    const { sync, applied } = open({ access, storage, locks });
    sync.start();
    await sync.check();

    backend.file.deleteFile();
    let releaseFill!: (state: SettingsState & { added: string[] }) => void;
    mocks.fill.mockImplementationOnce(() => new Promise<SettingsState & { added: string[] }>((resolve) => { releaseFill = resolve; }));
    const pendingCheck = sync.check();
    await settle();
    sync.change({ accent: "blue" });
    await settle();
    await settle();
    const base = applied.length;
    releaseFill({ found: "ok", settings: { theme: "dark", accent: "pink" }, version: "v-antiga", wallpaper: null, added: [] });
    await settle();
    await settle();
    await pendingCheck;
    await settle();
    for (const entry of applied.slice(base)) {
      expect(entry.accent).toBe("blue");
    }
    expect(sync.settings).toMatchObject({ theme: "dark", accent: "blue" });
    expect(backend.file.settings).toMatchObject({ theme: "dark", accent: "blue" });
  });

  test("start, stop e start seguidos aplicam o arquivo sem avançar o relógio e migram uma vez", async () => {
    const backend = createBackend({ theme: "light" });
    const storage = new FakeStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: "dark", accent: "pink" }));
    const { access, mocks } = backend.makeAccess();
    const { sync, applied } = open({ access, storage });
    sync.start();
    sync.stop();
    sync.start();
    await settle();
    await settle();
    expect(mocks.fill).toHaveBeenCalledTimes(1);
    expect(backend.file.settings).toMatchObject({ accent: "pink" });
    expect(sync.settings).toMatchObject({ theme: "light", accent: "pink" });
    expect(applied.length).toBeGreaterThan(0);
  });

  test("usa navigator.locks na fila de pendentes", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const request = vi.fn(async (_name: string, callback: () => Promise<unknown>) => callback());
    const locks = { request: <T,>(name: string, callback: () => Promise<T>) => request(name, callback) as Promise<T> };
    const { access } = backend.makeAccess();
    const { sync } = open({ access, storage, locks });
    sync.start();
    await sync.check();
    sync.change({ accent: "pink" });
    await settle();
    expect(request).toHaveBeenCalledWith(SETTINGS_PENDING_LOCK, expect.any(Function));
    expect(backend.file.settings).toMatchObject({ accent: "pink" });
  });

  test("read falhando depois de version boa avisa uma vez e volta a avisar depois de uma leitura boa", async () => {
    const backend = createBackend({ theme: "dark" });
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const { access, mocks } = backend.makeAccess();
    const originalRead = mocks.read.getMockImplementation()!;
    const { sync, errors } = open({ access, storage });
    sync.start();
    await sync.check();
    expect(errors).toEqual([]);
    backend.file.setExternal({ theme: "light" });
    mocks.read.mockRejectedValue(new SettingsFileError("io", "ilegível"));
    await sync.check();
    await sync.check();
    await sync.check();
    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe("io");
    mocks.read.mockImplementation(originalRead);
    await sync.check();
    expect(errors).toHaveLength(1);
    expect(sync.settings.theme).toBe("light");
    backend.file.setExternal({ theme: "dark", language: "pt-BR" });
    mocks.read.mockRejectedValue(new SettingsFileError("io", "ilegível"));
    await sync.check();
    expect(errors).toHaveLength(2);
  });

  test("shell que fica indisponível para de consultar sem avisar e não derruba", async () => {
    const storage = new FakeStorage();
    migrated(storage, { theme: "dark" });
    const read = vi.fn(async () => { throw new SettingsBackendUnavailable(); });
    const version = vi.fn();
    const access: SettingsAccess = {
      kind: "tauri",
      get unavailable() { return unavailable; },
      read,
      version,
      merge: vi.fn(),
      fill: vi.fn(),
      wallpaperRead: vi.fn(),
      wallpaperReplace: vi.fn(),
      wallpaperRemove: vi.fn(),
    };
    let unavailable = false;
    const { sync, errors } = open({ access, storage });
    sync.start();
    await sync.check();
    const readCalls = read.mock.calls.length;
    unavailable = true;
    window.dispatchEvent(new Event("focus"));
    await settle();
    await sync.check();
    expect(read).toHaveBeenCalledTimes(readCalls);
    expect(version).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
    expect(sync.settings.theme).toBe("dark");
  });
});

test("listas de campos: locais ficam fora do arquivo, do daemon e o resto é compartilhado", () => {
  expect(LOCAL_KEYS).toEqual(["detailsOpen", "planOpen", "detailWidth", "subtaskWidth", "terminalGpu"]);
  expect(RUN_KEYS).toEqual(["agent", "defaultModels", "claudeAccount"]);
  for (const key of LOCAL_KEYS) expect(SHARED_KEYS).not.toContain(key);
  for (const key of RUN_KEYS) expect(SHARED_KEYS).not.toContain(key);
  expect(SHARED_KEYS).toEqual(expect.arrayContaining(["theme", "language", "terminalFullBleed", "accent"]));
  expect(SHARED_KEYS.length).toBeGreaterThan(LOCAL_KEYS.length);
  expect(SETTINGS_PENDING_PREFIX).toBe("av.settings.pending.");
});
