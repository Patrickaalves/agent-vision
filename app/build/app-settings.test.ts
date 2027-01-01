// @vitest-environment node
import { createHash } from "node:crypto";
import { createServer as createNodeServer, request as httpRequest } from "node:http";
import { createServer as createViteServer } from "vite";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, utimes, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import cases from "../contract/app-settings.cases.json" with { type: "json" };
import {
  AppSettingsError,
  appSettingsRead,
  appSettingsVersion,
  appSettingsWrite,
  appWallpaperRead,
  appWallpaperRemove,
  appWallpaperReplace,
  BACKUP_FILE,
  CORRUPT_FILE,
  FIELD_NAME,
  LOCK_ABANDONED_AFTER_POLLS,
  LOCK_DIR,
  LOCK_GIVE_UP_AFTER_POLLS,
  LOCK_POLL_MS,
  MAX_FIELDS_PER_REQUEST,
  MAX_FILE_DEPTH,
  MAX_NUMBER,
  MAX_SETTINGS_BYTES,
  MAX_VALUE_DEPTH,
  MAX_WALLPAPER_BYTES,
  RENAME_RETRIES,
  RENAME_RETRY_MS,
  SETTINGS_FILE,
  SETTINGS_FORMAT,
  WALLPAPER_FILE,
  type StoreTestHooks,
} from "./app-settings-store.ts";
import { appSettingsPlugin } from "./app-settings-vite.ts";
import { tokenDirectory } from "./token-path.ts";

const roots: string[] = [];
async function tempDir(): Promise<string> { const value = await mkdtemp(path.join(os.tmpdir(), "av-app-settings-")); roots.push(value); return value; }
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function pngBytes(size: number): Buffer {
  const bytes = Buffer.alloc(size, 0x61);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  return bytes;
}

function expand(value: any): any {
  if (Array.isArray(value)) return value.map(expand);
  if (!value || typeof value !== "object") return value;
  if (Object.keys(value).length === 1 && Object.hasOwn(value, "$fields")) return Object.fromEntries(Array.from({ length: value.$fields }, (_, i) => [`f${i}`, i]));
  if (Object.keys(value).join() === "$repeat,times") return String(value.$repeat).repeat(value.times);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item)]));
}

async function writeFixture(dir: string, name: string, spec: any): Promise<void> {
  const file = path.join(dir, name);
  if (spec.dir) { await mkdir(file, { recursive: true }); return; }
  await mkdir(path.dirname(file), { recursive: true });
  let bytes: Buffer;
  if (spec.text !== undefined) bytes = Buffer.from(spec.text, "utf8");
  else if (spec.base64 !== undefined) bytes = Buffer.from(spec.base64, "base64");
  else if (spec.json !== undefined) bytes = Buffer.from(JSON.stringify(expand(spec.json)), "utf8");
  else bytes = Buffer.alloc(0);
  if (spec.padTo) {
    if (bytes.length > spec.padTo) throw new Error(`fixture ${name} passou padTo`);
    bytes = Buffer.concat([bytes, Buffer.alloc(spec.padTo - bytes.length, 0x20)]);
  }
  await writeFile(file, bytes);
}

function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}
function assertContains(actual: any, expected: any): void {
  const supported = new Set(["found", "settings", "version", "wallpaper", "added", "type", "data", "written"]);
  for (const [key, value] of Object.entries(expected)) {
    if (!supported.has(key)) throw new Error(`chave de expect desconhecida: ${key}`);
    expect(Object.hasOwn(actual, key), `campo esperado ${key}`).toBe(true);
    if (key === "settings") expect(canonical(actual[key])).toEqual(canonical(value));
    else if (value && typeof value === "object" && !Array.isArray(value)) assertContains(actual[key], value);
    else expect(canonical(actual[key])).toEqual(canonical(value));
  }
}
function codeOf(error: unknown): string | undefined { return error instanceof AppSettingsError ? error.code : undefined; }

const FILE_SPEC_KEYS = new Set(["dir", "text", "base64", "json", "padTo"]);
const AFTER_SPEC_KEYS = new Set(["dir", "text", "base64", "json", "padTo"]);
const HTTP_ITEM_KEYS = new Set(["name", "method", "path", "headers", "body", "status"]);
function rejectUnknownKeys(value: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`chave de ${label} desconhecida: ${key}`);
}

describe("contrato ADR 0127: constantes", () => {
  it("confere as constantes do código com o contrato", () => {
    const codeConstants = {
      settingsFile: SETTINGS_FILE,
      backupFile: BACKUP_FILE,
      corruptFile: CORRUPT_FILE,
      wallpaperFile: WALLPAPER_FILE,
      lockDir: LOCK_DIR,
      format: SETTINGS_FORMAT,
      maxSettingsBytes: MAX_SETTINGS_BYTES,
      maxFieldsPerRequest: MAX_FIELDS_PER_REQUEST,
      maxValueDepth: MAX_VALUE_DEPTH,
      maxFileDepth: MAX_FILE_DEPTH,
      maxNumber: MAX_NUMBER,
      maxWallpaperBytes: MAX_WALLPAPER_BYTES,
      fieldName: FIELD_NAME,
      lockPollMs: LOCK_POLL_MS,
      lockAbandonedAfterPolls: LOCK_ABANDONED_AFTER_POLLS,
      lockGiveUpAfterPolls: LOCK_GIVE_UP_AFTER_POLLS,
      renameRetries: RENAME_RETRIES,
      renameRetryMs: RENAME_RETRY_MS,
    };
    for (const [key, expected] of Object.entries(cases.constants)) {
      if (!Object.hasOwn(codeConstants, key)) throw new Error(`constante de contrato desconhecida: ${key}`);
      expect(codeConstants[key as keyof typeof codeConstants], `constante ${key}`).toBe(expected);
    }
    expect(Object.keys(codeConstants).sort()).toEqual(Object.keys(cases.constants).sort());
  });
});

describe("contrato ADR 0127: casos de arquivo", () => {
  it.each(cases.cases.map((entry: any) => [entry.name, entry] as const))("%s", async (_name, testCase: any) => {
    const dir = await tempDir();
    for (const key of Object.keys(testCase)) if (!["name", "files", "steps", "after", "slow"].includes(key)) throw new Error(`chave de caso desconhecida: ${key}`);
    for (const [name, spec] of Object.entries(testCase.files ?? {})) {
      rejectUnknownKeys(spec as Record<string, unknown>, FILE_SPEC_KEYS, "arquivo");
      await writeFixture(dir, name, spec);
    }
    for (const step of testCase.steps) {
      const stepKeys = new Set(["op", "input", "expect", "error", "version", "wallpaper"]);
      for (const key of Object.keys(step)) if (!stepKeys.has(key)) throw new Error(`chave de etapa desconhecida: ${key}`);
      if (step.input) for (const key of Object.keys(step.input)) if (!["set", "data", "onlyIfAbsent"].includes(key)) throw new Error(`chave de entrada desconhecida: ${key}`);
      const before = await fileVersions(dir);
      let actual: any;
      if (step.op === "read") actual = await capture(() => appSettingsRead(dir));
      else if (step.op === "version") actual = await capture(() => appSettingsVersion(dir));
      else if (step.op === "merge" || step.op === "fill") actual = await capture(() => appSettingsWrite(dir, expand(step.input?.set), step.op));
      else if (step.op === "wallpaper_read") actual = await capture(() => appWallpaperRead(dir));
      else if (step.op === "wallpaper_replace") actual = await capture(() => appWallpaperReplace(dir, expand(step.input?.data), step.input?.onlyIfAbsent));
      else if (step.op === "wallpaper_remove") actual = await capture(() => appWallpaperRemove(dir));
      else throw new Error(`operação desconhecida: ${step.op}`);

      if (step.error) expect(codeOf(actual.error)).toBe(step.error);
      else {
        expect(actual.error, `${testCase.name}: ${step.op}`).toBeUndefined();
        if (step.expect) assertContains(actual.value, expand(step.expect));
        const after = await fileVersions(dir);
        if (Object.hasOwn(actual.value, "version") && (step.op === "read" || step.op === "version" || step.op === "merge" || step.op === "fill")) {
          const expectedVersion = after.settings === "too-large" ? "too-large" : after.settings;
          expect(actual.value.version).toBe(expectedVersion);
        }
        if (Object.hasOwn(actual.value, "wallpaper") && (step.op === "read" || step.op === "version" || step.op === "merge" || step.op === "fill")) expect(actual.value.wallpaper).toBe(after.wallpaper);
        if (step.op === "wallpaper_read" || step.op === "wallpaper_replace" || step.op === "wallpaper_remove") {
          if (Object.hasOwn(actual.value, "version")) expect(actual.value.version).toBe(after.wallpaper);
        }
        if (step.version) expect(step.version === "same" ? after.settings === before.settings : after.settings !== before.settings).toBe(true);
        if (step.wallpaper) expect(step.wallpaper === "same" ? after.wallpaper === before.wallpaper : after.wallpaper !== before.wallpaper).toBe(true);
      }
    }
    if (testCase.after) {
      for (const [name, spec] of Object.entries(testCase.after)) {
        const file = path.join(dir, name), expected: any = spec;
        if (expected === null) { await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" }); continue; }
        rejectUnknownKeys(expected, AFTER_SPEC_KEYS, "after");
        if (expected.dir) { expect((await stat(file)).isDirectory()).toBe(true); continue; }
        const bytes = await readFile(file);
        if (expected.text !== undefined) expect(bytes.toString("utf8")).toBe(expected.padTo ? expected.text + " ".repeat(expected.padTo - Buffer.byteLength(expected.text)) : expected.text);
        if (expected.base64 !== undefined) expect(bytes.toString("base64")).toBe(expected.base64);
        if (expected.json !== undefined) expect(canonical(JSON.parse(bytes.toString("utf8")))).toEqual(canonical(expand(expected.json)));
      }
    }
    const leftovers = await lockPaths(dir);
    const allowed = Object.keys(testCase.after ?? {}).filter((name) => name === LOCK_DIR || name.startsWith(`${LOCK_DIR}.`) || name.startsWith(`${LOCK_DIR}/`));
    expect(leftovers.sort()).toEqual(allowed.sort());
  }, 15_000);
});

async function fileVersions(dir: string): Promise<{ settings: string | null; wallpaper: string | null }> {
  let settings: string | null = null, wallpaper: string | null = null;
  try { const file = path.join(dir, SETTINGS_FILE), info = await stat(file); settings = info.size > 262144 ? "too-large" : createHash("sha256").update(await readFile(file)).digest("hex"); } catch { /* ausente */ }
  try { const info = await stat(path.join(dir, WALLPAPER_FILE), { bigint: true }); wallpaper = `${info.size}-${info.mtimeNs}`; } catch { /* ausente */ }
  return { settings, wallpaper };
}

async function lockPaths(dir: string, rel = ""): Promise<string[]> {
  let entries: string[];
  try { entries = await readdir(path.join(dir, rel)); } catch { return []; }
  const found: string[] = [];
  for (const entry of entries) {
    const child = path.join(rel, entry).replaceAll("\\", "/");
    if (rel === "" && child.startsWith(`${LOCK_DIR}.`)) found.push(child);
    else if (rel === "" && child === LOCK_DIR) {
      const children = await readdir(path.join(dir, child));
      if (!children.length) found.push(child);
      else found.push(...children.map((name) => `${child}/${name}`).sort());
    }
  }
  return found.sort();
}

async function capture<T>(run: () => Promise<T>): Promise<{ value?: T; error?: unknown }> {
  try { return { value: await run() }; } catch (error) { return { error }; }
}

async function request(server: ReturnType<typeof createNodeServer>, method: string, route: string, headers: Record<string, string> = {}, body?: Buffer | string): Promise<{ status: number; headers: any; body: any }> {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("servidor sem porta TCP");
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: address.port, method, path: route, headers: { host: `localhost:${address.port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function makeHttpServer(dir: string): Promise<ReturnType<typeof createNodeServer>> {
  const stack: Array<(req: any, res: any, next: () => void) => void> = [];
  const plugin = appSettingsPlugin(() => dir);
  const configure = plugin.configureServer;
  const configureServer = typeof configure === "function" ? configure : configure?.handler;
  configureServer?.call({ error() {}, info() {}, warn() {}, debug() {} } as any, { middlewares: { use: (middleware: any) => { stack.push(middleware); return {} as any; } } } as any);
  const server = createNodeServer((req, res) => {
    let i = 0;
    const next = () => { const middleware = stack[i++]; if (middleware) middleware(req, res, next); else { res.statusCode = 404; res.end(); } };
    next();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

describe("contrato HTTP ADR 0127", () => {
  it.each(cases.http.map((entry: any) => [entry.name, entry] as const))("%s", async (_name, item: any) => {
    rejectUnknownKeys(item, HTTP_ITEM_KEYS, "http");
    const dir = await tempDir();
    const server = await makeHttpServer(dir);
    try {
      const address = server.address() as { port: number };
      const headers = Object.fromEntries(Object.entries(item.headers).map(([key, value]) => [key, String(value).replaceAll("{port}", String(address.port))]));
      const body = item.body ? JSON.stringify(item.body) : undefined;
      const response = await request(server, item.method, item.path, headers, body);
      expect(response.status).toBe(item.status);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });

  it("recusa corpo de preferências e foto acima dos limites antes de alterar arquivos", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, SETTINGS_FILE), '{"format":1,"settings":{"theme":"dark"}}');
    const before = await readFile(path.join(dir, SETTINGS_FILE));
    const server = await makeHttpServer(dir);
    try {
      const address = server.address() as { port: number };
      const origin = `http://localhost:${address.port}`;
      const pref = await request(server, "POST", "/__av/app-settings/merge", { origin, "content-type": "application/json" }, Buffer.alloc(1024 * 1024 + 1, 0x20));
      expect(pref.status).toBe(413);
      const wallpaper = await request(server, "PUT", "/__av/app-wallpaper", { origin, "content-type": "application/json" }, Buffer.alloc(17 * 1024 * 1024 + 1, 0x20));
      expect(wallpaper.status).toBe(413);
      expect(await readFile(path.join(dir, SETTINGS_FILE))).toEqual(before);
      await expect(readFile(path.join(dir, WALLPAPER_FILE))).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });

  it("recusa JSON inválido sem tocar no arquivo", async () => {
    const dir = await tempDir();
    const initial = Buffer.from('{"format":1,"settings":{"theme":"dark"}}');
    await writeFile(path.join(dir, SETTINGS_FILE), initial);
    const server = await makeHttpServer(dir);
    try {
      const address = server.address() as { port: number };
      const result = await request(server, "POST", "/__av/app-settings/merge", { origin: `http://localhost:${address.port}`, "content-type": "application/json" }, "{broken");
      expect(result.status).toBe(400);
      expect(await readFile(path.join(dir, SETTINGS_FILE))).toEqual(initial);
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
});

describe("foto no limite de 12 MiB", () => {
  it("grava e lê de volta pelo gravador a foto válida de 12 MiB", async () => {
    const dir = await tempDir();
    const bytes = pngBytes(MAX_WALLPAPER_BYTES);
    const written = await appWallpaperReplace(dir, bytes.toString("base64"), undefined);
    expect(written.written).toBe(true);
    const read = await appWallpaperRead(dir);
    expect(read.type).toBe("image/png");
    expect(read.data).not.toBeNull();
    expect(Buffer.from(read.data!, "base64").equals(bytes)).toBe(true);
  }, 30_000);

  it("grava e lê de volta pelo PUT/GET a foto válida de 12 MiB", async () => {
    const dir = await tempDir();
    const bytes = pngBytes(MAX_WALLPAPER_BYTES);
    const data = bytes.toString("base64");
    const server = await makeHttpServer(dir);
    try {
      const address = server.address() as { port: number };
      const put = await request(server, "PUT", "/__av/app-wallpaper", { origin: `http://localhost:${address.port}`, "content-type": "application/json" }, JSON.stringify({ data }));
      expect(put.status).toBe(200);
      expect(put.body.written).toBe(true);
      const get = await request(server, "GET", "/__av/app-wallpaper");
      expect(get.status).toBe(200);
      expect(get.body.type).toBe("image/png");
      expect(Buffer.from(get.body.data, "base64").equals(bytes)).toBe(true);
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  }, 30_000);

  it("recusa foto de 12 MiB mais um byte com too_large", async () => {
    const dir = await tempDir();
    const data = pngBytes(MAX_WALLPAPER_BYTES + 1).toString("base64");
    const store = await capture(() => appWallpaperReplace(dir, data, undefined));
    expect(codeOf(store.error)).toBe("too_large");
    const server = await makeHttpServer(dir);
    try {
      const address = server.address() as { port: number };
      const response = await request(server, "PUT", "/__av/app-wallpaper", { origin: `http://localhost:${address.port}`, "content-type": "application/json" }, JSON.stringify({ data }));
      expect(response.status).toBe(413);
      expect(response.body.code).toBe("too_large");
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
    await expect(readFile(path.join(dir, WALLPAPER_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);

  it("recusa base64 inválido longo com invalid", async () => {
    const dir = await tempDir();
    const data = pngBytes(MAX_WALLPAPER_BYTES).toString("base64");
    const invalid = data.slice(0, -1) + "!";
    const store = await capture(() => appWallpaperReplace(dir, invalid, undefined));
    expect(codeOf(store.error)).toBe("invalid");
    const server = await makeHttpServer(dir);
    try {
      const address = server.address() as { port: number };
      const response = await request(server, "PUT", "/__av/app-wallpaper", { origin: `http://localhost:${address.port}`, "content-type": "application/json" }, JSON.stringify({ data: invalid }));
      expect(response.status).toBe(400);
      expect(response.body.code).toBe("invalid");
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
    await expect(readFile(path.join(dir, WALLPAPER_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);
});

  it("recusa Origin de outra porta de localhost no Vite real depois do CORS", async () => {
    const dir = await tempDir();
    const previous = process.env.AV_DB;
    process.env.AV_DB = path.join(dir, "av.sqlite3");
    const vite = await createViteServer({
      configFile: false,
      plugins: [appSettingsPlugin(() => dir)],
      server: { host: "127.0.0.1", port: 0, strictPort: false },
    });
    try {
      await vite.listen();
      const address = vite.httpServer?.address();
      if (!address || typeof address === "string") throw new Error("Vite sem porta TCP");
      const response = await request(vite.httpServer as ReturnType<typeof createNodeServer>, "POST", "/__av/app-settings/merge", {
        origin: "http://localhost:4173", "content-type": "application/json",
      }, JSON.stringify({ set: { theme: "dark" } }));
      expect(response.status).toBe(403);
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      await expect(readFile(path.join(dir, SETTINGS_FILE))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await vite.close();
      if (previous === undefined) delete process.env.AV_DB; else process.env.AV_DB = previous;
    }
  });

describe("trava, queda e isolamento do plugin", () => {
  it("compartilha a pasta de token e respeita AV_DB", async () => {
    const dir = await tempDir();
    const previous = process.env.AV_DB;
    try {
      process.env.AV_DB = path.join(dir, "av.sqlite3");
      expect(tokenDirectory()).toBe(dir);
    } finally {
      if (previous === undefined) delete process.env.AV_DB;
      else process.env.AV_DB = previous;
    }
  });

  it("recusa __proto__ como campo sem alterar o protótipo global", async () => {
    const dir = await tempDir();
    const result = await capture(() => appSettingsWrite(dir, JSON.parse('{"__proto__":{"polluted":true}}'), "merge"));
    expect(codeOf(result.error)).toBe("invalid");
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    await expect(readFile(path.join(dir, SETTINGS_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserva muitas gravacoes entre processos e leituras consistentes mesmo com queda", async () => {
    const dir = await tempDir();
    const worker = `import { appSettingsWrite } from ${JSON.stringify(new URL("./app-settings-store.ts", import.meta.url).href)};
const [dir, field, count, hold] = process.argv.slice(2);
for (let seq = 1; seq <= Number(count); seq++) {
  const hooks = hold === "yes" ? { afterLockedFileSync: async (name) => { if (name === "settings" && seq === 4) { console.log(JSON.stringify({ busy: seq })); await new Promise((resolve) => setTimeout(() => process.exit(78), 50)); } } } : undefined;
  const value = await appSettingsWrite(dir, { [field]: seq }, "merge", hooks);
  console.log(JSON.stringify({ ack: seq, version: value.version }));
}
`;
    const workerRoot = await mkdtemp(path.join(os.tmpdir(), "av-worker-")); roots.push(workerRoot);
    const workerPath = path.join(workerRoot, "worker.mjs"); await writeFile(workerPath, worker);
    const { spawn } = await import("node:child_process");
    const children = new Map<string, any>(), acknowledged = new Map<string, number>();
    let killed = false, readFailure: unknown;
    for (let index = 0; index < 4; index++) {
      const field = `worker${index}`;
      const child = spawn(process.execPath, ["--experimental-strip-types", workerPath, dir, field, "8", index === 0 ? "yes" : "no"], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
      children.set(field, child); acknowledged.set(field, 0);
      let buffer = "", stderr = "";
      child.stderr.on("data", (chunk: Buffer) => { stderr += String(chunk); });
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += String(chunk);
        for (;;) {
          const line = buffer.indexOf("\n"); if (line < 0) break;
          const message = JSON.parse(buffer.slice(0, line)); buffer = buffer.slice(line + 1);
          if (message.ack) acknowledged.set(field, message.ack);
          if (message.busy && index === 0 && !killed) killed = true;
        }
      });
      child.once("exit", (code: number | null) => { if (!(index === 0 && killed && code === 78) && code !== 0) readFailure = new Error(`worker ${field} saiu ${code}: ${stderr}`); });
    }
    const started = Date.now();
    let alive = true;
    try {
      while (alive) {
        const state = await appSettingsRead(dir);
        const bytes = Buffer.from(`${JSON.stringify({ format: 1, settings: state.settings }, null, 2)}\n`);
        if (state.version !== null) expect(state.version).toBe(createHash("sha256").update(bytes).digest("hex"));
        alive = [...children.values()].some((child) => child.exitCode === null);
        if (readFailure) throw readFailure;
        if (Date.now() - started > 45_000) throw new Error(`concorrência sem fim; mortos=${killed}; confirmações=${JSON.stringify([...acknowledged])}; estados=${JSON.stringify([...children].map(([name, child]) => [name, child.exitCode]))}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    } finally { for (const child of children.values()) if (child.exitCode === null) child.kill(); }
    expect(killed).toBe(true);
    const state = await appSettingsRead(dir);
    for (const [field, seq] of acknowledged) expect(state.settings[field]).toBe(seq);
    expect(Object.keys(state.settings)).toHaveLength(4);
  }, 55_000);

  it("uma falha depois de trocar a cópia mantém o principal anterior e libera a trava", async () => {
    const dir = await tempDir();
    const old = Buffer.from('{"format":1,"settings":{"theme":"dark"}}\n');
    await writeFile(path.join(dir, SETTINGS_FILE), old);
    const failures: StoreTestHooks[] = [
      { afterLockedFileSync: async (name) => { if (name === "backup") throw new Error("falha após fsync da cópia temporária"); } },
      { beforeBackupRename: async () => { throw new Error("falha antes da cópia"); } },
      { afterBackupRename: async () => { throw new Error("falha entre cópia e principal"); } },
      { beforeSettingsRename: async () => { throw new Error("falha antes do principal"); } },
    ];
    for (const hooks of failures) {
      const before = await readFile(path.join(dir, SETTINGS_FILE));
      const result = await capture(() => appSettingsWrite(dir, { theme: "light" }, "merge", hooks));
      expect(codeOf(result.error)).toBe("io");
      expect(await readFile(path.join(dir, SETTINGS_FILE))).toEqual(before);
      expect((await readdir(dir)).some((entry) => entry === LOCK_DIR)).toBe(false);
    }
  });

  it("repete a aquisição quando a pasta de preparo some antes do rename", async () => {
    const dir = await tempDir();
    let removed = false;
    const result = await appSettingsWrite(dir, { theme: "dark" }, "merge", {
      afterPreparedLock: async (prep) => { if (!removed) { removed = true; await rm(prep, { recursive: true, force: true }); } },
    });
    expect(result.settings).toEqual({ theme: "dark" });
    expect(removed).toBe(true);
  });

  it("reutiliza o mesmo preparo entre tentativas de aquisição", async () => {
    const dir = await tempDir(), lock = path.join(dir, LOCK_DIR);
    await mkdir(lock); await writeFile(path.join(lock, "held"), ""); await writeFile(path.join(lock, "held.copy"), "");
    const preparations: string[] = [];
    const operation = appSettingsWrite(dir, { theme: "dark" }, "merge", { afterPreparedLock: async (prep) => { preparations.push(prep); } });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(preparations).toHaveLength(1);
    expect(await stat(preparations[0]).then(() => true, () => false)).toBe(true);
    await rm(lock, { recursive: true, force: true });
    await operation;
    expect(preparations).toHaveLength(1);
  });

  it("só limpa preparos antigos depois de obter a trava", async () => {
    const dir = await tempDir(), lock = path.join(dir, LOCK_DIR), stale = path.join(dir, `${LOCK_DIR}.stale`);
    await mkdir(lock); await writeFile(path.join(lock, "held"), ""); await writeFile(path.join(lock, "held.copy"), "");
    await mkdir(stale); const past = new Date(Date.now() - 3_600_001); await utimes(stale, past, past);
    const operation = appSettingsWrite(dir, { theme: "dark" }, "merge");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(await stat(stale).then(() => true, () => false)).toBe(true);
    await rm(lock, { recursive: true, force: true });
    await operation;
    expect(await stat(stale).then(() => true, () => false)).toBe(false);
  });

  it("remove preparos com mais de uma hora, sem remover preparos recentes", async () => {
    const dir = await tempDir();
    const stale = path.join(dir, `${LOCK_DIR}.old`), fresh = path.join(dir, `${LOCK_DIR}.fresh`);
    await mkdir(stale); await mkdir(fresh);
    const past = new Date(Date.now() - 3_600_001);
    await utimes(stale, past, past);
    await appSettingsWrite(dir, { theme: "dark" }, "merge");
    expect(await stat(stale).then(() => true, () => false)).toBe(false);
    expect(await stat(fresh).then(() => true, () => false)).toBe(true);
  });

  it("recusa 17 containers com o mais interno vazio", async () => {
    const dir = await tempDir();
    let nested: unknown = [];
    for (let depth = 1; depth < 17; depth++) nested = [nested];
    const result = await capture(() => appSettingsWrite(dir, { value: nested }, "merge"));
    expect(codeOf(result.error)).toBe("invalid");
    await expect(readFile(path.join(dir, SETTINGS_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("aceita um BOM e recusa dois", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, SETTINGS_FILE), Buffer.concat([Buffer.from([0xef,0xbb,0xbf,0xef,0xbb,0xbf]), Buffer.from('{"format":1,"settings":{}}')]));
    expect((await appSettingsRead(dir)).found).toBe("none");
    await writeFile(path.join(dir, SETTINGS_FILE), Buffer.concat([Buffer.from([0xef,0xbb,0xbf]), Buffer.from('{"format":1,"settings":{"theme":"dark"}}')]));
    expect((await appSettingsRead(dir)).settings).toEqual({ theme: "dark" });
  });

  it("devolve busy quando a trava some durante o rename principal", async () => {
    const dir = await tempDir();
    const result = await capture(() => appSettingsWrite(dir, { theme: "dark" }, "merge", {
      beforeSettingsRename: async () => { const files = await readdir(path.join(dir, LOCK_DIR)); const token = files.find((name) => !name.endsWith(".copy")); if (token) await rm(path.join(dir, LOCK_DIR, token), { force: true }); },
    }));
    expect(codeOf(result.error)).toBe("busy");
    await expect(readFile(path.join(dir, SETTINGS_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["prep", "settings", "backup", "backup-rename", "settings-rename", "settings-done"])("retoma trava abandonada na etapa %s", async (phase) => {
    const dir = await tempDir();
    const workerRoot = await mkdtemp(path.join(os.tmpdir(), "av-crash-")); roots.push(workerRoot);
    const workerPath = path.join(workerRoot, "crash.mjs");
    const source = `import { appSettingsWrite } from ${JSON.stringify(new URL("./app-settings-store.ts", import.meta.url).href)};
const phase = process.argv[3];
const die = async (name) => { if (name === phase) process.exit(73); };
const hooks = { afterPreparedLock: async () => die("prep"), afterLockedFileSync: async (name) => die(name === "settings" ? "settings" : "backup"), afterBackupRename: async () => die("backup-rename"), beforeSettingsRename: async () => die("settings-rename"), afterSettingsRename: async () => die("settings-done") };
await appSettingsWrite(process.argv[2], { abandoned: true }, "merge", hooks);
`;
    await writeFile(workerPath, source);
    const { spawnSync } = await import("node:child_process");
    const crashed = spawnSync(process.execPath, ["--experimental-strip-types", workerPath, dir, phase], { encoding: "utf8", env: process.env });
    expect(crashed.status).toBe(73);
    const resumed = await appSettingsWrite(dir, { resumed: phase }, "merge");
    expect(resumed.settings.resumed).toBe(phase);
    expect((await appSettingsRead(dir)).settings.resumed).toBe(phase);
  }, 20_000);

  it("retomada so apaga nomes vistos na lista estavel", async () => {
    const dir = await tempDir(), lock = path.join(dir, LOCK_DIR);
    await mkdir(lock); await writeFile(path.join(lock, "abandoned"), ""); await writeFile(path.join(lock, "abandoned.copy"), "");
    let inserted = false, checked = false;
    await appSettingsWrite(dir, { theme: "dark" }, "merge", {
      beforeAbandonedCleanup: async (folder) => { if (!inserted) { inserted = true; await writeFile(path.join(folder, "new-name"), "keep"); } },
      afterAbandonedCleanup: async (folder) => {
        const newcomer = path.join(folder, "new-name");
        checked = await readFile(newcomer, "utf8").then((value) => value === "keep", () => false);
        await rm(newcomer, { force: true });
      },
    });
    expect(inserted).toBe(true); expect(checked).toBe(true);
  }, 20_000);

  it("atua apenas no servidor de desenvolvimento", () => {
    const plugin = appSettingsPlugin(() => "C:/temporary");
    expect(plugin.apply).toBe("serve");
    expect(typeof plugin.configureServer).toBe("function");
    expect(plugin.buildStart).toBeUndefined();
    expect(plugin.generateBundle).toBeUndefined();
  });
});
