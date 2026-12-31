import { text, toolError, type ApiResponse, type Config, type Context, type Tool, type ToolResult } from "./av-plugin-sdk.ts";
import { layout, type Commit, type Tips } from "./layout.ts";
import { JsonFile, type View } from "./store.ts";

export const UI_URI = "ui://git/git.html";
export const MAX_COMMITS = 2000;

const string = { type: "string" };
const nullable = { type: ["string", "null"] };
const boolean = { type: "boolean" };

/** Só da tela (`visibility: ["app"]`): os agents já têm o próprio git. */
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required = Object.keys(properties)): Tool => ({
  name, description, inputSchema: { type: "object", properties, required },
  _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] } },
});

export const catalog = (): Tool[] => [
  tool("state", "Projetos e preferências da tela."),
  tool("save_view", "Guarda as preferências da tela.", { fixed: nullable, all: boolean, closed: { type: "array", items: string } }),
  tool("status", "Os arquivos mudados desde o último commit.", { project: string }),
  tool("graph", "O histórico com as trilhas do grafo.", { project: string, all: boolean, limit: { type: "integer" }, known: string }, ["project", "all", "limit"]),
  tool("commit", "A mensagem e os arquivos de um commit.", { project: string, id: string }),
];

interface Project { id: string; name: string; path: string }
interface History extends Tips { tips: string; commits: Commit[] | null; more: boolean }

export class GitView {
  #view: JsonFile<View>;

  constructor(dataDir: string) {
    this.#view = new JsonFile<View>(dataDir, "view.json", { fixed: null, all: false, closed: [] });
  }

  async invoke(ctx: Context, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    try {
      return answer(await this.#run(ctx, name, args));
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
    const project = (key = "project") => id(key, /^[0-9a-f-]{36}$/);

    switch (name) {
      case "state": {
        // Com o acesso limitado a alguns projetos, a lista é negada: a tela usa o projeto que o app disser.
        const reply = await ctx.get("/api/projects");
        const projects = reply.status === 200 ? (reply.body as Project[]).map(({ id, name, path }) => ({ id, name, path })) : [];
        return { projects, view: this.#view.value, refresh: refreshSecs(ctx.config) };
      }
      case "save_view": {
        const closed = Array.isArray(args.closed) ? args.closed.filter((part) => part === "changes" || part === "graph") : [];
        this.#view.save({ fixed: args.fixed === null ? null : project("fixed"), all: args.all === true, closed });
        return {};
      }
      case "status":
        return listed(await ctx.get(`/api/projects/${project()}/file-status`));
      case "graph": {
        const limit = Math.min(MAX_COMMITS, Math.max(1, Math.floor(Number(args.limit)) || 100));
        const known = typeof args.known === "string" && args.known ? { known: args.known } : {};
        const at = `/api/projects/${project()}`;
        const history = ok(await ctx.api("GET", `${at}/history`, { query: { all: args.all === true, limit, ...known } })) as History | null;
        if (!history) return { git: false };
        if (!history.commits) return { git: true, same: true };
        // A distância até a remota só muda quando uma ponta muda.
        const info = history.upstream ? ((await ctx.get(`${at}/git`)).body as { ahead?: number; behind?: number } | null) : null;
        const rows = layout(history.commits, history);
        return {
          git: true, tips: history.tips, more: history.more && limit < MAX_COMMITS, head: history.head, branch: history.branch,
          upstream: history.upstream, base: history.base, ahead: info?.ahead ?? 0, behind: info?.behind ?? 0,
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
