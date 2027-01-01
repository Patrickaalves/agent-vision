import { randomBytes, createHash } from "node:crypto";
import { mkdir, open, readdir, rename, rm, rmdir, stat, unlink } from "node:fs/promises";
import path from "node:path";

export const SETTINGS_FILE = "app-settings.json";
export const BACKUP_FILE = "app-settings.backup.json";
export const CORRUPT_FILE = "app-settings.corrupt.json";
export const WALLPAPER_FILE = "app-wallpaper";
export const LOCK_DIR = "app-settings.lock";
export const SETTINGS_FORMAT = 1;
export const MAX_SETTINGS_BYTES = 262144;
export const MAX_FIELDS_PER_REQUEST = 512;
export const MAX_VALUE_DEPTH = 16;
export const MAX_FILE_DEPTH = 100;
export const MAX_NUMBER = 9007199254740991;
export const MAX_WALLPAPER_BYTES = 12582912;
export const MAX_WALLPAPER_BASE64 = 16777216;
export const FIELD_NAME = "^[A-Za-z][A-Za-z0-9_]{0,63}$";
export const LOCK_POLL_MS = 50;
export const LOCK_ABANDONED_AFTER_POLLS = 100;
export const LOCK_GIVE_UP_AFTER_POLLS = 200;
export const RENAME_RETRIES = 20;
export const RENAME_RETRY_MS = 50;
const READ_RETRIES = 4;
const READ_RETRY_MS = 20;
const LOCK_TOKEN_BYTES = 16;
const LOCK_PREPARATION_TTL_MS = 3_600_000;
const CORRUPT_SUFFIX_BYTES = 8;
const FIELD_NAME_PATTERN = new RegExp(FIELD_NAME);

export type SettingsState = { found: "ok" | "copy" | "none"; settings: Record<string, unknown>; version: string | null; wallpaper: string | null };
export type AppSettingsErrorCode = "invalid" | "too_large" | "unsupported" | "busy" | "io";
export class AppSettingsError extends Error {
  readonly code: AppSettingsErrorCode;
  constructor(code: AppSettingsErrorCode, message: string) { super(message); this.code = code; this.name = "AppSettingsError"; }
}
const failure = (code: AppSettingsErrorCode, message: string): never => { throw new AppSettingsError(code, message); };
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const asObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const names = (dir: string, base: string) => path.join(dir, base);
type FileRead = { kind: "absent" } | { kind: "valid"; root: Record<string, unknown>; settings: Record<string, unknown>; bytes: Buffer } | { kind: "corrupt"; bytes: Buffer } | { kind: "unsupported" };

function scanDepth(bytes: Buffer): boolean {
  let depth = 0, quoted = false, escaped = false;
  for (const byte of bytes) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (byte === 0x5c) escaped = true;
      else if (byte === 0x22) quoted = false;
      continue;
    }
    if (byte === 0x22) quoted = true;
    else if (byte === 0x5b || byte === 0x7b) { if (++depth > MAX_FILE_DEPTH) return false; }
    else if (byte === 0x5d || byte === 0x7d) depth--;
  }
  return true;
}

function wellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

function readJson(bytes: Buffer): FileRead {
  if (bytes.length > MAX_SETTINGS_BYTES) return { kind: "unsupported" };
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return { kind: "corrupt", bytes }; }
  if (!scanDepth(bytes)) return { kind: "unsupported" };
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let root: unknown;
  try { root = JSON.parse(text); }
  catch { return { kind: "corrupt", bytes }; }
  if (!asObject(root)) return { kind: "corrupt", bytes };
  if (Object.keys(root).some((key) => !wellFormed(key))) return { kind: "corrupt", bytes };
  const format = root.format;
  if (typeof format !== "number" || !Number.isFinite(format)) return { kind: "corrupt", bytes };
  if (format > SETTINGS_FORMAT) return { kind: "unsupported" };
  if (format !== SETTINGS_FORMAT || !asObject(root.settings)) return { kind: "corrupt", bytes };
  const validNumbers = (v: unknown): boolean => {
    if (typeof v === "number") return Number.isFinite(v);
    if (typeof v === "string") return wellFormed(v);
    if (Array.isArray(v)) return v.every(validNumbers);
    if (asObject(v)) return Object.keys(v).every((k) => wellFormed(k) && validNumbers(v[k]));
    return true;
  };
  if (!validNumbers(root)) return { kind: "corrupt", bytes };
  return { kind: "valid", root, settings: root.settings, bytes };
}

const transientReadCodes = new Set(["EPERM", "EACCES", "EBUSY"]);
async function retryRead<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (!transientReadCodes.has((error as NodeJS.ErrnoException).code ?? "") || attempt >= READ_RETRIES) throw error;
      await delay(READ_RETRY_MS);
    }
  }
}

async function readSettingsFile(file: string): Promise<FileRead> {
  try {
    return await retryRead(async () => {
      const handle = await open(file, "r");
      try {
        const info = await handle.stat();
        if (info.size > MAX_SETTINGS_BYTES) return { kind: "unsupported" };
        const bytes = await handle.readFile();
        return readJson(bytes);
      } finally { await handle.close(); }
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    throw error;
  }
}

function checkValue(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return wellFormed(value);
  if (typeof value === "number") return Number.isFinite(value) && Math.abs(value) <= MAX_NUMBER;
  if (Array.isArray(value)) return depth < MAX_VALUE_DEPTH && value.every((item) => checkValue(item, depth + 1));
  if (asObject(value)) return depth < MAX_VALUE_DEPTH && Object.keys(value).every((key) => wellFormed(key) && checkValue(value[key], depth + 1));
  return false;
}

function checkSet(set: unknown): Record<string, unknown> {
  if (!asObject(set)) return failure("invalid", "set precisa ser um objeto");
  const fields = Object.keys(set);
  if (fields.length > MAX_FIELDS_PER_REQUEST) failure("invalid", "campos demais");
  for (const key of fields) {
    if (!FIELD_NAME_PATTERN.test(key)) failure("invalid", "nome de campo inválido");
    if (!checkValue(set[key])) failure("invalid", "valor inválido");
  }
  return set;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => valuesEqual(v, b[i]));
  if (asObject(a) && asObject(b)) {
    const ak = Object.keys(a), bk = Object.keys(b);
    return ak.length === bk.length && ak.every((k) => own(b, k) && valuesEqual(a[k], b[k]));
  }
  return false;
}

function serialize(root: Record<string, unknown>): Buffer {
  const bytes = Buffer.from(`${JSON.stringify(root, null, 2)}\n`, "utf8");
  if (bytes.length > MAX_SETTINGS_BYTES) failure("too_large", "arquivo de preferências grande demais");
  return bytes;
}

function expectedError(error: unknown): never {
  if (error instanceof AppSettingsError) throw error;
  throw new AppSettingsError("io", error instanceof Error ? error.message : "falha de E/S");
}

async function version(dir: string): Promise<string | null> {
  const file = names(dir, SETTINGS_FILE);
  try {
    return await retryRead(async () => {
      const handle = await open(file, "r");
      try {
        const info = await handle.stat();
        if (info.size > MAX_SETTINGS_BYTES) return "too-large";
        const data = await handle.readFile();
        return createHash("sha256").update(data).digest("hex");
      } finally { await handle.close(); }
    });
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; expectedError(error); }
}

async function wallpaperVersion(dir: string): Promise<string | null> {
  try {
    return await retryRead(async () => {
      const handle = await open(names(dir, WALLPAPER_FILE), "r");
      try { const info = await handle.stat({ bigint: true }); return `${info.size}-${info.mtimeNs}`; }
      finally { await handle.close(); }
    });
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; expectedError(error); }
}

function sortedLockNames(list: string[]): string[] {
  return [...list].sort((a, b) => { const left = a.replace(/\.copy$/, ""), right = b.replace(/\.copy$/, ""); return (left < right ? -1 : left > right ? 1 : 0) || Number(a.endsWith(".copy")) - Number(b.endsWith(".copy")); });
}
const retryable = new Set(["EEXIST", "ENOTEMPTY", "EPERM", "EACCES", "EBUSY"]);
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export type StoreTestHooks = {
  afterPreparedLock?: (directory: string) => Promise<void>;
  afterLockedFileSync?: (name: "settings" | "backup") => Promise<void>;
  beforeBackupRename?: () => Promise<void>;
  afterBackupRename?: () => Promise<void>;
  beforeSettingsRename?: () => Promise<void>;
  afterSettingsRename?: () => Promise<void>;
  afterLockWon?: (lock: string) => Promise<void>;
  beforeAbandonedCleanup?: (lock: string, names: string[]) => Promise<void>;
  afterAbandonedCleanup?: (lock: string, names: string[]) => Promise<void>;
};

async function acquire(dir: string, hooks?: StoreTestHooks): Promise<{ token: string; release: () => Promise<void> }> {
  const lock = names(dir, LOCK_DIR);
  let token = randomBytes(LOCK_TOKEN_BYTES).toString("hex"), prep = `${lock}.${token}`;
  let prepared = false;
  let previous = "", repeated = 0;
  for (let attempt = 0; attempt < LOCK_GIVE_UP_AFTER_POLLS; attempt++) {
    if (!prepared) {
      try {
        await mkdir(prep, { mode: 0o700 });
        await writeEmpty(path.join(prep, token));
        await writeEmpty(path.join(prep, `${token}.copy`));
        prepared = true;
        await hooks?.afterPreparedLock?.(prep);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") { await rm(prep, { recursive: true, force: true }); token = randomBytes(LOCK_TOKEN_BYTES).toString("hex"); prep = `${lock}.${token}`; continue; }
        await rm(prep, { recursive: true, force: true }).catch(() => {});
        expectedError(error);
      }
    }
    let won = false;
    try { await rename(prep, lock); won = true; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        await rm(prep, { recursive: true, force: true }).catch(() => {});
        token = randomBytes(LOCK_TOKEN_BYTES).toString("hex"); prep = `${lock}.${token}`; prepared = false;
        continue;
      } else if (!retryable.has(code ?? "")) {
        await rm(prep, { recursive: true, force: true }).catch(() => {});
        expectedError(error);
      }
    }
    if (won) {
      const release = async () => { await unlink(path.join(lock, token)).catch(() => {}); await unlink(path.join(lock, `${token}.copy`)).catch(() => {}); await rmdir(lock).catch(() => {}); };
      try {
        await cleanupPreparations(dir);
        await hooks?.afterLockWon?.(lock);
        return { token, release };
      } catch (error) { await release(); await rm(prep, { recursive: true, force: true }).catch(() => {}); expectedError(error); }
    }
    let list: string[] | null;
    try { list = sortedLockNames(await readdir(lock)); }
    catch { list = null; }
    if (list?.length === 0) { await rmdir(lock).catch(() => {}); previous = ""; repeated = 0; }
    else if (list) {
      const now = JSON.stringify(list);
      if (now === previous) repeated++; else { previous = now; repeated = 1; }
      if (repeated >= LOCK_ABANDONED_AFTER_POLLS) {
        await hooks?.beforeAbandonedCleanup?.(lock, list);
        for (const entry of list) {
          try { await unlink(path.join(lock, entry)); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") break; }
        }
        await hooks?.afterAbandonedCleanup?.(lock, list);
        await rmdir(lock).catch(() => {});
        repeated = 0; previous = "";
      }
    }
    await delay(LOCK_POLL_MS);
  }
  await rm(prep, { recursive: true, force: true }).catch(() => {});
  throw new AppSettingsError("busy", "não foi possível obter a trava em 10 s");
}

async function writeEmpty(file: string): Promise<void> {
  const h = await open(file, "wx", 0o600);
  await h.close();
}

async function writeLockedFile(file: string, bytes: Buffer): Promise<void> {
  const handle = await open(file, "r+");
  try { await handle.truncate(0); await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
}

async function replace(from: string, to: string): Promise<void> {
  for (let n = 0; ; n++) {
    try { await rename(from, to); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(code ?? "") && n < RENAME_RETRIES - 1) { await delay(RENAME_RETRY_MS); continue; }
      throw error;
    }
  }
}

async function saveInsideLock(dir: string, lockToken: string, bytes: Buffer, settings: boolean, hooks?: StoreTestHooks): Promise<void> {
  const lock = names(dir, LOCK_DIR), first = path.join(lock, lockToken), second = path.join(lock, `${lockToken}.copy`);
  try {
    await writeLockedFile(first, bytes);
    await hooks?.afterLockedFileSync?.("settings");
    if (settings) { await writeLockedFile(second, bytes); await hooks?.afterLockedFileSync?.("backup"); }
    if (settings) { await hooks?.beforeBackupRename?.(); await replace(second, names(dir, BACKUP_FILE)); await hooks?.afterBackupRename?.(); }
    if (settings) await hooks?.beforeSettingsRename?.();
    await replace(first, names(dir, settings ? SETTINGS_FILE : WALLPAPER_FILE));
    if (settings) await hooks?.afterSettingsRename?.();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new AppSettingsError("busy", "a trava foi retomada durante a gravação");
    expectedError(error);
  }
}

function stateVersion(bytes: Buffer | null): string | null {
  return bytes === null ? null : createHash("sha256").update(bytes).digest("hex");
}
async function validState(settings: Record<string, unknown>, found: SettingsState["found"], bytes: Buffer | null, dir: string): Promise<SettingsState> {
  return { found, settings, version: stateVersion(bytes), wallpaper: await wallpaperVersion(dir) };
}

export async function appSettingsRead(dir: string): Promise<SettingsState> {
  try {
    const primary = await readSettingsFile(names(dir, SETTINGS_FILE));
    if (primary.kind === "unsupported") failure("unsupported", "arquivo de preferências não suportado");
    if (primary.kind === "valid") return await validState(primary.settings, "ok", primary.bytes, dir);
    const backup = await readSettingsFile(names(dir, BACKUP_FILE));
    if (backup.kind === "unsupported") failure("unsupported", "cópia de preferências não suportada");
    return await validState(backup.kind === "valid" ? backup.settings : Object.create(null), backup.kind === "valid" ? "copy" : "none", primary.kind === "corrupt" ? primary.bytes : null, dir);
  } catch (error) { expectedError(error); }
}

export async function appSettingsVersion(dir: string): Promise<{ version: string | null; wallpaper: string | null }> {
  try { return { version: await version(dir), wallpaper: await wallpaperVersion(dir) }; }
  catch (error) { expectedError(error); }
}

async function writeCorruptCopy(dir: string, bytes: Buffer): Promise<void> {
  const temp = names(dir, `app-settings.corrupt.${randomBytes(CORRUPT_SUFFIX_BYTES).toString("hex")}.tmp`);
  const h = await open(temp, "wx", 0o600);
  try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
  try { await replace(temp, names(dir, CORRUPT_FILE)); } catch (error) { await rm(temp, { force: true }); throw error; }
}

export async function appSettingsWrite(dir: string, set: unknown, mode: "merge" | "fill", hooks?: StoreTestHooks): Promise<SettingsState & { added?: string[] }> {
  const validSet = checkSet(set);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const lease = await acquire(dir, hooks);
    try {
      const primary = await readSettingsFile(names(dir, SETTINGS_FILE));
      if (primary.kind === "unsupported") failure("unsupported", "arquivo de preferências não suportado");
      let found: SettingsState["found"] = "ok", sourceRoot: Record<string, unknown>;
      let resultBytes: Buffer | null = primary.kind === "valid" || primary.kind === "corrupt" ? primary.bytes : null;
      if (primary.kind === "valid") sourceRoot = primary.root;
      else {
        const backup = await readSettingsFile(names(dir, BACKUP_FILE));
        if (backup.kind === "unsupported") failure("unsupported", "cópia de preferências não suportada");
        if (backup.kind === "valid") { found = "copy"; sourceRoot = backup.root; }
        else { found = "none"; sourceRoot = { format: SETTINGS_FORMAT, settings: Object.create(null) }; }
      }
      const source = sourceRoot.settings as Record<string, unknown>;
      const next: Record<string, unknown> = Object.assign(Object.create(null), source);
      const added: string[] = [];
      let changed = found === "copy";
      for (const key of Object.keys(validSet)) {
        if (mode === "merge" || !own(next, key)) {
          if (!own(next, key) || !valuesEqual(next[key], validSet[key])) { Object.defineProperty(next, key, { value: validSet[key], enumerable: true, configurable: true, writable: true }); changed = true; }
          if (mode === "fill" && !own(source, key)) added.push(key);
        }
      }
      added.sort();
      if (changed) {
        const nextRoot: Record<string, unknown> = Object.assign(Object.create(null), sourceRoot);
        Object.defineProperty(nextRoot, "settings", { value: next, enumerable: true, configurable: true, writable: true });
        const bytes = serialize(nextRoot);
        resultBytes = bytes;
        if (primary.kind === "corrupt") await writeCorruptCopy(dir, primary.bytes);
        await saveInsideLock(dir, lease.token, bytes, true, hooks);
      }
      return { ...(await validState(next, found, resultBytes, dir)), ...(mode === "fill" ? { added } : {}) };
    } finally { await lease.release(); }
  } catch (error) { expectedError(error); }
}

function base64Bytes(value: unknown): Buffer {
  if (typeof value !== "string") return failure("invalid", "data precisa ser base64");
  if (value.length > MAX_WALLPAPER_BASE64) failure("too_large", "foto grande demais");
  if (!value || value.length % 4 !== 0) failure("invalid", "base64 inválido");
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) failure("invalid", "base64 inválido");
  if (bytes.length > MAX_WALLPAPER_BYTES) failure("too_large", "foto grande demais");
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const jpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const webp = bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!(bytes.length >= 8 && bytes.subarray(0, 8).equals(png)) && !jpeg && !webp) failure("invalid", "formato de foto inválido");
  return bytes;
}

function imageType(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export async function appWallpaperRead(dir: string): Promise<{ version: string | null; type: string | null; data: string | null }> {
  try {
    return await retryRead(async () => {
      const handle = await open(names(dir, WALLPAPER_FILE), "r");
      try {
        const info = await handle.stat({ bigint: true });
        const stamp = `${info.size}-${info.mtimeNs}`;
        if (info.size === 0n || info.size > BigInt(MAX_WALLPAPER_BYTES)) return { version: stamp, type: null, data: null };
        const bytes = await handle.readFile();
        const type = imageType(bytes);
        return { version: stamp, type, data: type ? bytes.toString("base64") : null };
      } finally { await handle.close(); }
    });
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: null, type: null, data: null }; expectedError(error); }
}

export async function appWallpaperReplace(dir: string, data: unknown, onlyIfAbsent: unknown): Promise<{ version: string | null; written: boolean }> {
  if (onlyIfAbsent !== undefined && typeof onlyIfAbsent !== "boolean") failure("invalid", "onlyIfAbsent inválido");
  const bytes = base64Bytes(data);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const lease = await acquire(dir);
    try {
      if (onlyIfAbsent) {
        try { await retryRead(() => stat(names(dir, WALLPAPER_FILE))); return { version: await wallpaperVersion(dir), written: false }; }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      }
      await saveInsideLock(dir, lease.token, bytes, false);
      return { version: await wallpaperVersion(dir), written: true };
    } finally { await lease.release(); }
  } catch (error) { expectedError(error); }
}

export async function appWallpaperRemove(dir: string): Promise<{ version: string | null; written: true }> {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const lease = await acquire(dir);
    try { await saveInsideLock(dir, lease.token, Buffer.alloc(0), false); return { version: await wallpaperVersion(dir), written: true }; }
    finally { await lease.release(); }
  } catch (error) { expectedError(error); }
}

/** Expira preparos antigos ao adquirir a trava, sem tocar na trava ativa. */
async function cleanupPreparations(dir: string): Promise<void> {
  let entries: string[];
  try { entries = await readdir(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  const now = Date.now();
  for (const name of entries.filter((entry) => entry.startsWith(`${LOCK_DIR}.`))) {
    const file = path.join(dir, name);
    try { if (now - (await stat(file)).mtimeMs > LOCK_PREPARATION_TTL_MS) await rm(file, { recursive: true, force: true }); } catch { /* preparação concorrente ou já removida */ }
  }
}

export async function prepareSettingsDirectory(dir: string): Promise<void> { await mkdir(dir, { recursive: true, mode: 0o700 }); }
