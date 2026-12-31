import { text, toolError, type ApiResponse, type Config, type Context, type Tool, type ToolResult } from "./av-plugin-sdk.ts";
import { layout, type Commit, type Tips } from "./layout.ts";
import { JsonFile, type View } from "./store.ts";

export const UI_URI = "ui://git/git.html";
export const MAX_COMMITS = 2000;
const MAX_ROOTS = 100;
/** Pedidos ao daemon ao mesmo tempo. Ele recusa acima de 8 por plugin, e um espaço pede o estado de todos os repositórios. */
const MAX_CALLS = 6;
const UUID = /^[0-9a-f-]{36}$/;
const VIEW = /^(ws:)?[0-9a-f-]{36}$/;

const string = { type: "string" };
const nullable = { type: ["string", "null"] };
const boolean = { type: "boolean" };
const strings = { type: "array", items: string };

/** Só da tela (`visibility: ["app"]`): os agents já têm o próprio git. */
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required = Object.keys(properties)): Tool => ({
  name, description, inputSchema: { type: "object", properties, required },
  _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] } },
});

export const catalog = (): Tool[] => [
  tool("state", "Projetos, espaços de trabalho e preferências da tela."),
  tool("save_view", "Guarda as preferências da tela.", { fixed: nullable, all: boolean, closed: strings, split: { type: ["number", "null"] }, graphs: { type: "object" } }),
  tool("status", "A branch e os arquivos mudados desde o último commit, de um ou mais projetos.", { projects: strings }),
  tool("graph", "O histórico com as trilhas do grafo.", { project: string, all: boolean, limit: { type: "integer" }, known: string }, ["project", "all", "limit"]),
  tool("commit", "A mensagem e os arquivos de um commit.", { project: string, id: string }),
];

interface Project { id: string; name: string; path: string }
interface Workspace { id: string; name: string; projects: string[] }
interface Info { branch: string | null; upstream: string | null; ahead: number; behind: number }
interface History extends Tips { tips: string; commits: Commit[] | null; more: boolean }

export class GitView {
  #view: JsonFile<View>;

  constructor(dataDir: string) {
    this.#view = new JsonFile<View>(dataDir, "view.json", { fixed: null, all: false, closed: [], split: null, graphs: {} });
  }

  #calls = 0;
  #waiting: (() => void)[] = [];

  /** O mesmo contexto, com os pedidos acima do teto esperando a vez, somando todas as chamadas em andamento. */
  #queued(ctx: Context): Context {
    const api: Context["api"] = async (...request) => {
      if (this.#calls >= MAX_CALLS) await new Promise<void>((go) => this.#waiting.push(go));
      else this.#calls++;
      try {
        return await ctx.api(...request);
      } finally {
        // Quem espera herda a vaga: a conta só cai sem ninguém na fila.
        const next = this.#waiting.shift();
        if (next) next();
        else this.#calls--;
      }
    };
    // `get` e os outros atalhos do SDK passam pelo `api` deste objeto.
    return Object.create(ctx, { api: { value: api } }) as Context;
  }

  async invoke(ctx: Context, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    try {
      return answer(await this.#run(this.#queued(ctx), name, args));
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error));
    }
  }

  async #run(ctx: Context, name: string, args: Record<string, unknown>): Promise<unknown> {
    /** Os ids vão no caminho da rota: nada além de hexadecimal passa. */
    const id = (key: string, shape: RegExp) => {
      const value = args[key];
      if (typeof value !== "string" || !shape.test(value)) throw new Error(`\`${key}\` inválido`);
      return value;
    };
    const project = () => id("project", UUID);

    switch (name) {
      case "state": {
        // Com o acesso limitado a alguns projetos, a lista é negada: a tela usa o projeto que o app disser.
        const [reply, spaces] = await Promise.all([ctx.get("/api/projects"), ctx.get("/api/workspaces")]);
        const projects = reply.status === 200 ? (reply.body as Project[]).map(({ id, name, path }) => ({ id, name, path })) : [];
        const workspaces = spaces.status === 200 ? (spaces.body as Workspace[]).map(({ id, name, projects }) => ({ id, name, projects })) : [];
        return { projects, workspaces, view: this.#view.value, refresh: refreshSecs(ctx.config) };
      }
      case "save_view": {
        const closed = Array.isArray(args.closed) ? args.closed.filter((part) => part === "changes" || part === "graph" || UUID.test(String(part))).slice(-200) : [];
        const split = typeof args.split === "number" && args.split > 0 && args.split < 1 ? args.split : null;
        const graphs = Object.entries((args.graphs ?? {}) as Record<string, unknown>).filter(([key, value]) => VIEW.test(key) && UUID.test(String(value)));
        this.#view.save({
          fixed: args.fixed === null ? null : id("fixed", VIEW), all: args.all === true, closed, split,
          graphs: Object.fromEntries(graphs.slice(-50)) as Record<string, string>,
        });
        return {};
      }
      case "status": {
        const ids = Array.isArray(args.projects) ? args.projects.slice(0, MAX_ROOTS) : [];
        if (!ids.length || !ids.every((id) => typeof id === "string" && UUID.test(id))) throw new Error("`projects` inválido");
        // Um repositório que não dá para ler leva o próprio erro e não esconde os outros.
        const repos = await Promise.all((ids as string[]).map(async (project) => {
          try {
            const [status, info] = await Promise.all([ctx.get(`/api/projects/${project}/file-status`), ctx.get(`/api/projects/${project}/git`)]);
            const { git, files, truncated } = ok(status) as { git: boolean; files: unknown[]; truncated: boolean };
            const { branch = null, upstream = null, ahead = 0, behind = 0 } = (ok(info) ?? {}) as Partial<Info>;
            return { project, git, files, truncated, branch, upstream, ahead, behind };
          } catch (error) {
            return { project, git: true, files: [], error: error instanceof Error ? error.message : String(error) };
          }
        }));
        return { repos: shared(repos) };
      }
      case "graph": {
        const limit = Math.min(MAX_COMMITS, Math.max(1, Math.floor(Number(args.limit)) || 100));
        const known = typeof args.known === "string" && args.known ? { known: args.known } : {};
        const at = `/api/projects/${project()}`;
        const history = ok(await ctx.api("GET", `${at}/history`, { query: { all: args.all === true, limit, ...known } })) as History | null;
        if (!history) return { git: false };
        if (!history.commits) return { git: true, same: true };
        const rows = layout(history.commits, history);
        return {
          git: true, tips: history.tips, more: history.more && limit < MAX_COMMITS, head: history.head, branch: history.branch,
          upstream: history.upstream, base: history.base,
          commits: history.commits.map(({ parents: _, ...commit }, i) => ({ ...commit, ...rows[i]! })),
        };
      }
      case "commit":
        return listed(await ctx.get(`/api/projects/${project()}/commits/${id("id", /^[0-9a-f]{40}$/)}`));
      default:
        throw new Error("Ferramenta desconhecida.");
    }
  }
}

/** O daemon descarta uma linha acima de 1 MiB sem responder. O texto vai escapado duas vezes: aqui e no protocolo. */
const MAX_REPLY = 900 * 1024;
const weight = (value: unknown) => Buffer.byteLength(JSON.stringify(JSON.stringify(value)));

/** Os primeiros itens que cabem na resposta, e se algum ficou de fora. */
export function fitting<T>(items: T[], room = MAX_REPLY): { items: T[]; cut: boolean; room: number } {
  for (const [at, item] of items.entries()) {
    const next = room - weight(item);
    if (next < 0) return { items: items.slice(0, at), cut: true, room };
    room = next;
  }
  return { items, cut: false, room };
}

/** A resposta em texto. A que ainda assim não cabe vira um erro: a tela não fica esperando até o prazo. */
function answer(value: unknown): ToolResult {
  if (weight(value) > MAX_REPLY + 64 * 1024) throw new Error("A resposta é grande demais para mostrar.");
  return text(JSON.stringify(value));
}

export const refreshSecs = (config: Config) => ({ "0": 0, "15": 15 })[String(config.refresh_secs)] ?? 5;

function ok(reply: ApiResponse): unknown {
  if (reply.status === 200) return reply.body;
  const error = (reply.body as { error?: unknown } | null)?.error;
  throw new Error(typeof error === "string" ? error : `O agent-vision respondeu ${reply.status}.`);
}

/** Uma lista de arquivos, cortada no que cabe. */
function listed(reply: ApiResponse): unknown {
  const body = ok(reply) as { files?: unknown[]; truncated?: boolean } | null;
  if (!body?.files) return body;
  const { items, cut } = fitting(body.files);
  return { ...body, files: items, truncated: body.truncated || cut };
}

/** Os repositórios dividem a resposta: os menores primeiro, e o que sobra deles fica para os grandes. Um enorme não esconde os outros. */
function shared<T extends { files: unknown[]; truncated?: boolean }>(repos: T[]): T[] {
  let left = MAX_REPLY - 64 * 1024;
  const bySize = [...repos].sort((a, b) => a.files.length - b.files.length);
  const fits = new Map(bySize.map((repo, i) => {
    const share = Math.floor(left / (bySize.length - i));
    const { items, cut, room } = fitting(repo.files, share);
    left -= share - room;
    return [repo, cut ? { ...repo, files: items, truncated: true } : repo];
  }));
  return repos.map((repo) => fits.get(repo)!);
}
