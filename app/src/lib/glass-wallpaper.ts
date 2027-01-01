// A foto de fundo do vidro: com gravador, o arquivo compartilhado `app-wallpaper` (ADR 0119) e uma
// cópia local no IndexedDB (`av.appearance`); sem gravador, só a chave antiga `glass`, como antes.
//
// A chave `glass` nunca é apagada nem regravada enquanto há gravador: é a cópia recuperável da
// origem e a fonte da migração. A chave `shared` guarda `{ version, photo }` da foto compartilhada.
import { useEffect } from "react";
import {
  SettingsBackendUnavailable,
  SettingsFileError,
  type SettingsAccess,
  type WallpaperData,
  type WallpaperRemoveResult,
  type WallpaperReplaceResult,
} from "./app-settings";
import type { UserSettings } from "./user-settings";

const DB_NAME = "av.appearance";
const STORE = "images";
const LEGACY_KEY = "glass";
const SHARED_KEY = "shared";
const MAX_BYTES = 12 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp"];

interface SharedRecord {
  version: string | null;
  photo: Blob | null;
}

type Listener = (photo: Blob | undefined) => void;

interface Observer {
  listener: Listener;
  last: Blob | null | undefined;
  has: boolean;
}

let backend: SettingsAccess | null = null;
let disabled = false;
let session = 0;
let shared: SharedRecord | null = null;
let current: Blob | null = null;
let loaded = false;
let loadPromise: Promise<void> | null = null;
let knownVersion: string | null | undefined = undefined;
let lastData: string | null | undefined = undefined;
let lastType: string | null | undefined = undefined;
let changeSeq = 0;
let readChain: Promise<void> = Promise.resolve();
let readQueued = false;
const observers = new Set<Observer>();

function openImages(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB indisponível"));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames?.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function readStored(key: string): Promise<unknown> {
  const db = await openImages();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).get(key);
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(tx.error ?? new Error("transação cancelada"));
      tx.onerror = () => reject(tx.error ?? new Error("falha ao ler"));
    });
  } finally {
    db.close();
  }
}

async function writeStored(key: string, value: unknown): Promise<void> {
  const db = await openImages();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const images = tx.objectStore(STORE);
      if (value === null || value === undefined) images.delete(key);
      else images.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("transação cancelada"));
      tx.onerror = () => reject(tx.error ?? new Error("falha ao gravar"));
    });
  } finally {
    db.close();
  }
}

async function readGlass(): Promise<Blob | null> {
  const value = await readStored(LEGACY_KEY);
  return value instanceof Blob ? value : null;
}

async function readShared(): Promise<SharedRecord | null> {
  const value = await readStored(SHARED_KEY);
  if (!value || typeof value !== "object") return null;
  const record = value as { version?: unknown; photo?: unknown };
  if (record.version !== null && typeof record.version !== "string") return null;
  return { version: record.version, photo: record.photo instanceof Blob ? record.photo : null };
}

async function persistShared(record: SharedRecord) {
  try {
    await writeStored(SHARED_KEY, record);
  } catch {
    // Sem IndexedDB: a foto segue em memória.
  }
}

function decodeBase64(data: string, type: string): Blob {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type });
}

async function encodeBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function isUnavailable(error: unknown): boolean {
  return error instanceof SettingsBackendUnavailable
    || (error instanceof Error && error.name === "SettingsBackendUnavailable");
}

function hasBackend(): boolean {
  return !!backend && !disabled && !backend.unavailable;
}

function deliver(observer: Observer) {
  if (!loaded) return;
  if (observer.has && observer.last === current) return;
  observer.last = current;
  observer.has = true;
  observer.listener(current ?? undefined);
}

function notifyAll() {
  for (const observer of [...observers]) deliver(observer);
}

function loadLocal(): Promise<void> {
  if (loadPromise) return loadPromise;
  const mySession = session;
  loadPromise = (async () => {
    let photo: Blob | null = null;
    if (hasBackend()) {
      try {
        const record = await readShared();
        if (mySession !== session) return;
        if (record) {
          shared = record;
          photo = record.photo;
        } else {
          photo = await readGlass().catch(() => null);
        }
      } catch {
        photo = null;
      }
    } else {
      photo = await readGlass().catch(() => null);
    }
    if (mySession !== session) return;
    current = photo;
    loaded = true;
    notifyAll();
  })();
  return loadPromise;
}

function ensureLoaded(): Promise<void> {
  return loadPromise ?? loadLocal();
}

/** Liga o módulo ao mesmo gravador da sincronização; `null` mantém só a chave local. */
export function connectWallpaper(access: SettingsAccess | null) {
  session++;
  backend = access;
  disabled = false;
  shared = null;
  current = null;
  loaded = false;
  loadPromise = null;
  knownVersion = undefined;
  lastData = undefined;
  lastType = undefined;
  changeSeq++;
  void loadLocal();
}

function setShared(record: SharedRecord) {
  shared = record;
  const next = record.photo;
  if (next === current) return;
  current = next;
  notifyAll();
}

async function applyReadResult(data: WallpaperData, before: number, mySession: number): Promise<boolean> {
  let photo: Blob | null;
  if (data.data === null || data.type === null) {
    photo = null;
    lastData = null;
    lastType = null;
  } else if (current && lastData === data.data && lastType === data.type) {
    photo = current;
  } else {
    photo = decodeBase64(data.data, data.type);
    lastData = data.data;
    lastType = data.type;
  }
  if (mySession !== session || before !== changeSeq) return false;
  const record: SharedRecord = { version: data.version, photo };
  await persistShared(record);
  if (mySession !== session || before !== changeSeq) return false;
  setShared(record);
  return true;
}

async function reconcile() {
  const mySession = session;
  await ensureLoaded();
  if (mySession !== session || !loaded || !hasBackend()) return;
  if (knownVersion === undefined) return;
  if (knownVersion === null) {
    if (shared && shared.version !== null) {
      const before = changeSeq;
      lastData = null;
      lastType = null;
      const record: SharedRecord = { version: null, photo: null };
      await persistShared(record);
      if (mySession !== session) return;
      if (before !== changeSeq) {
        void requestRead();
        return;
      }
      setShared(record);
    }
    return;
  }
  if (observers.size === 0) return;
  if (shared && shared.version === knownVersion) return;
  const before = changeSeq;
  const versionAtStart = knownVersion;
  let data: WallpaperData;
  try {
    data = await backend!.wallpaperRead();
  } catch (error) {
    if (isUnavailable(error)) disabled = true;
    // Falhou a leitura: a foto em cache continua; a próxima versão informada tenta de novo.
    return;
  }
  if (mySession !== session) return;
  if (before !== changeSeq) {
    // Uma troca ou remoção local terminou durante a leitura: descarta a resposta e confere de novo.
    void requestRead();
    return;
  }
  await applyReadResult(data, before, mySession);
  if (mySession !== session) return;
  if (before !== changeSeq) {
    void requestRead();
    return;
  }
  if (knownVersion !== versionAtStart) void requestRead();
}

function requestRead(): Promise<void> {
  if (readQueued) return readChain;
  readQueued = true;
  readChain = readChain.then(async () => {
    readQueued = false;
    try {
      await reconcile();
    } catch {
      // Falha ao ler ou decodificar: mantém a foto em cache.
    }
  });
  return readChain;
}

/** O arquivo informou uma versão (inclusive quando igual à última): lê se houver observador. */
export function noteWallpaperVersion(version: string | null) {
  knownVersion = version;
  void requestRead();
}

export function observeWallpaper(onChange: Listener) {
  const observer: Observer = { listener: onChange, last: undefined, has: false };
  observers.add(observer);
  if (loaded) deliver(observer);
  else void ensureLoaded();
  void requestRead();
  return () => {
    observers.delete(observer);
  };
}

export async function wallpaper(file?: Blob | null): Promise<Blob | undefined> {
  if (file === undefined) {
    await ensureLoaded();
    return current ?? undefined;
  }
  if (file === null) {
    await wallpaperRemove();
    return undefined;
  }
  await ensureLoaded();
  if (!hasBackend()) {
    await writeStored(LEGACY_KEY, file);
    shared = null;
    current = file;
    notifyAll();
    return undefined;
  }
  const record: SharedRecord = { version: shared?.version ?? null, photo: file };
  lastData = undefined;
  lastType = undefined;
  await persistShared(record);
  setShared(record);
  return undefined;
}

async function resizePhoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Imagem incompatível")), "image/webp", 0.9));
  } finally {
    bitmap.close();
  }
}

async function writeLocal(photo: Blob) {
  await writeStored(LEGACY_KEY, photo);
  shared = null;
  lastData = undefined;
  lastType = undefined;
  current = photo;
  notifyAll();
}

export async function storeWallpaper(file: File) {
  if (file.size > MAX_BYTES || !TYPES.includes(file.type)) {
    throw new Error("Imagem incompatível");
  }
  const photo = await resizePhoto(file);
  await ensureLoaded();
  if (!hasBackend()) {
    await writeLocal(photo);
    return;
  }
  const data = await encodeBase64(photo);
  let result: WallpaperReplaceResult;
  try {
    result = await backend!.wallpaperReplace(data);
  } catch (error) {
    if (isUnavailable(error)) {
      disabled = true;
      await writeLocal(photo);
      return;
    }
    throw error;
  }
  changeSeq++;
  knownVersion = result.version;
  lastData = data;
  lastType = photo.type || "image/webp";
  const record: SharedRecord = { version: result.version, photo };
  await persistShared(record);
  setShared(record);
}

export async function wallpaperRemove() {
  await ensureLoaded();
  if (!hasBackend()) {
    await writeStored(LEGACY_KEY, null);
    shared = null;
    current = null;
    notifyAll();
    return;
  }
  let result: WallpaperRemoveResult;
  try {
    result = await backend!.wallpaperRemove();
  } catch (error) {
    if (isUnavailable(error)) {
      disabled = true;
      await writeStored(LEGACY_KEY, null);
      shared = null;
      current = null;
      notifyAll();
      return;
    }
    throw error;
  }
  changeSeq++;
  knownVersion = result.version;
  lastData = null;
  lastType = null;
  const record: SharedRecord = { version: result.version, photo: null };
  await persistShared(record);
  setShared(record);
}

/** Migra a chave `glass` uma vez, só se ainda não houver foto no arquivo. Não toca em `glass`. */
export async function migrateWallpaper(): Promise<boolean> {
  await ensureLoaded();
  let glass: Blob | null;
  try {
    glass = await readGlass();
  } catch {
    return false;
  }
  if (!glass) return true;
  if (!hasBackend()) return false;
  let data: string;
  try {
    data = await encodeBase64(glass);
  } catch {
    return false;
  }
  let result: WallpaperReplaceResult;
  try {
    result = await backend!.wallpaperReplace(data, true);
  } catch (error) {
    if (isUnavailable(error)) {
      disabled = true;
      return false;
    }
    if (error instanceof SettingsFileError && (error.code === "invalid" || error.code === "too_large")) return true;
    return false;
  }
  if (result.written) {
    changeSeq++;
    knownVersion = result.version;
    lastData = data;
    lastType = glass.type || "image/webp";
    const record: SharedRecord = { version: result.version, photo: glass };
    await persistShared(record);
    setShared(record);
  } else {
    // O arquivo já tem foto ou foi removida por outra origem: vale o arquivo.
    noteWallpaperVersion(result.version);
    await requestRead();
  }
  return true;
}

export function useGlassWallpaper({ preset, glassBackdrop }: UserSettings) {
  const active = glassBackdrop === "image" && preset.startsWith("glass");
  useEffect(() => {
    if (!active) return;
    let url: string | undefined;
    let shown: Blob | null | undefined;
    const style = document.documentElement.style;
    const clear = () => {
      style.removeProperty("--av-photo");
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    };
    const unsubscribe = observeWallpaper(photo => {
      const next = photo instanceof Blob ? photo : null;
      if (shown !== undefined && next === shown) return;
      shown = next;
      clear();
      if (next) {
        url = URL.createObjectURL(next);
        style.setProperty("--av-photo", `url("${url}")`);
      }
    });
    return () => {
      unsubscribe();
      clear();
    };
  }, [active]);
}
