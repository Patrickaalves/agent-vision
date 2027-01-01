import { isIP } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ViteDevServer } from "vite";
import {
  AppSettingsError,
  appSettingsRead,
  appSettingsVersion,
  appSettingsWrite,
  appWallpaperRead,
  appWallpaperRemove,
  appWallpaperReplace,
} from "./app-settings-store.ts";
import { tokenDirectory } from "./token-path.ts";

const SETTINGS_BODY_LIMIT = 1024 * 1024;
const WALLPAPER_BODY_LIMIT = 17 * 1024 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1"]);
function remoteIsLoopback(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress;
  if (!address) return false;
  const normalized = address.startsWith("::ffff:") ? address.slice(7) : address;
  return LOOPBACK.has(normalized) || (isIP(normalized) === 4 && normalized.startsWith("127."));
}

function validHost(req: IncomingMessage): string | null {
  const host = req.headers.host;
  const localPort = req.socket.localPort;
  if (!host || !localPort) return null;
  const match = /^(localhost|127\.0\.0\.1|\[::1\]):(\d+)$/i.exec(host);
  if (!match) return null;
  if (Number(match[2]) !== localPort) return null;
  return host;
}

function validateOrigin(req: IncomingMessage, host: string): boolean {
  const origin = req.headers.origin;
  const write = ["POST", "PUT", "DELETE"].includes(req.method ?? "");
  if (!origin) return !write;
  return origin === `http://${host}`;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.removeHeader("Access-Control-Allow-Origin");
  res.removeHeader("Access-Control-Allow-Credentials");
  res.removeHeader("Access-Control-Allow-Methods");
  res.removeHeader("Access-Control-Allow-Headers");
  res.statusCode = status;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function codeStatus(code: string): number {
  return ({ invalid: 400, too_large: 413, unsupported: 409, busy: 503, io: 500 } as Record<string, number>)[code] ?? 500;
}

function errorResponse(res: ServerResponse, code: string, message: string, status = codeStatus(code)): void {
  send(res, status, { code, message });
}

async function readBody(req: IncomingMessage, res: ServerResponse, limit: number): Promise<Buffer | null> {
  const rawLength = req.headers["content-length"];
  const declared = rawLength && /^\d+$/.test(rawLength) ? BigInt(rawLength) : null;
  if (declared !== null && declared > BigInt(limit)) {
    errorResponse(res, "too_large", "corpo HTTP grande demais", 413);
    req.resume();
    return null;
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    length += chunk.length;
    if (length > limit) {
      errorResponse(res, "too_large", "corpo HTTP grande demais", 413);
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function route(req: IncomingMessage, res: ServerResponse, dir: string): Promise<void> {
  // Ordem de segurança do contrato: conexão, Host, Origin, Sec-Fetch-Site,
  // e só então caminho, método, Content-Type e corpo.
  if (!remoteIsLoopback(req)) return errorResponse(res, "forbidden", "conexão fora de loopback", 403);
  const host = validHost(req);
  if (!host) return errorResponse(res, "forbidden", "Host não permitido", 403);
  if (!validateOrigin(req, host)) return errorResponse(res, "forbidden", "Origin não permitido", 403);
  const fetchSite = req.headers["sec-fetch-site"];
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return errorResponse(res, "forbidden", "Sec-Fetch-Site não permitido", 403);

  const pathname = new URL(req.url ?? "/", "http://vite.invalid").pathname;
  const methods: Record<string, string[]> = {
    "/__av/app-settings": ["GET"],
    "/__av/app-settings/version": ["GET"],
    "/__av/app-settings/merge": ["POST"],
    "/__av/app-settings/fill": ["POST"],
    "/__av/app-wallpaper": ["GET", "PUT", "DELETE"],
  };
  const allowed = methods[pathname];
  if (!allowed) return send(res, 404, { code: "not_found", message: "caminho desconhecido" });
  const method = req.method ?? "";
  if (!allowed.includes(method)) {
    res.setHeader("Allow", allowed.join(", "));
    return send(res, 405, { code: "method_not_allowed", message: "método não permitido" });
  }
  let body: unknown;
  if (method === "POST" || method === "PUT") {
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")) return errorResponse(res, "invalid", "Content-Type deve ser application/json", 415);
    const limit = pathname === "/__av/app-wallpaper" ? WALLPAPER_BODY_LIMIT : SETTINGS_BODY_LIMIT;
    const bytes = await readBody(req, res, limit);
    if (!bytes) return;
    try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return errorResponse(res, "invalid", "corpo JSON inválido", 400); }
  }
  try {
    if (pathname === "/__av/app-settings" && method === "GET") return send(res, 200, await appSettingsRead(dir));
    if (pathname === "/__av/app-settings/version") return send(res, 200, await appSettingsVersion(dir));
    if (pathname === "/__av/app-settings/merge") return send(res, 200, await appSettingsWrite(dir, (body as { set?: unknown } | null)?.set, "merge"));
    if (pathname === "/__av/app-settings/fill") return send(res, 200, await appSettingsWrite(dir, (body as { set?: unknown } | null)?.set, "fill"));
    if (pathname === "/__av/app-wallpaper" && method === "GET") return send(res, 200, await appWallpaperRead(dir));
    if (pathname === "/__av/app-wallpaper" && method === "PUT") {
      const input = body as { data?: unknown; onlyIfAbsent?: unknown } | null;
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new AppSettingsError("invalid", "corpo inválido");
      return send(res, 200, await appWallpaperReplace(dir, input.data, input.onlyIfAbsent));
    }
    if (pathname === "/__av/app-wallpaper" && method === "DELETE") return send(res, 200, await appWallpaperRemove(dir));
  } catch (error) {
    if (error instanceof AppSettingsError) return errorResponse(res, error.code, error.message);
    return errorResponse(res, "io", error instanceof Error ? error.message : "falha de E/S");
  }
}

export function appSettingsPlugin(directory: () => string = tokenDirectory): Plugin {
  return {
    name: "av-app-settings",
    apply: "serve",
    configureServer(server: ViteDevServer) {
      // O CORS padrão do Vite roda antes deste middleware e responde 204 ao
      // preflight de outra porta local; o pedido real chega aqui e é recusado
      // pela conferência de Origin, e send() remove os cabeçalhos de CORS.
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/__av/")) return next();
        void route(req, res, directory()).catch((error) => {
          if (!res.headersSent) errorResponse(res, "io", error instanceof Error ? error.message : "falha de E/S");
          else res.destroy(error instanceof Error ? error : undefined);
        });
      });
    },
  };
}
