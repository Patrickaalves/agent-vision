import { text, toolError, type ApiResponse, type Config, type Context, type Tool, type ToolResult } from "./av-plugin-sdk.ts";
import { Icons, KINDS, THEMES, themeOf, type IconKind, type IconTheme } from "./icons.ts";
import { JsonFile, type Views } from "./store.ts";

export const UI_URI = "ui://explorer/explorer.html";
const MAX_RESULTS = 200;
const MAX_EXPANDED = 500;
const MAX_ROOTS = 100;
const UUID = /^[0-9a-f-]{36}$/;
/** Pedidos ao daemon ao mesmo tempo. Ele recusa acima de 8 por plugin, e uma releitura pede todas as pastas abertas. */
const MAX_CALLS = 6;
const INDEX_MS = 10_000;

const string = { type: "string" };
const nullable = { type: ["string", "null"] };
const strings = { type: "array", items: string };

/** Só da tela (`visibility: ["app"]`): nenhuma entra no contexto dos agents, que já têm as próprias ferramentas de arquivo. */
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required = Object.keys(properties)): Tool => ({
  name, description, inputSchema: { type: "object", properties, required },
  _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] } },
});

export const catalog = (): Tool[] => [
  tool("state", "Projetos, espaços de trabalho, preferências e as pastas abertas da última vez."),
  tool("save_view", "Guarda o que está fixado e as pastas abertas de um projeto ou espaço (`ws:<id>`).", { view: nullable, fixed: nullable, expanded: strings }),
  tool("list", "Lista pastas de um projeto, com o ícone de cada nome.", { project: string, paths: strings, light: { type: "boolean" } }),
  tool("status", "Os arquivos mudados no git.", { project: string }),
  tool("search", "Procura arquivos pelo nome em um ou mais projetos.", { projects: strings, query: string, light: { type: "boolean" } }),
  tool("icons", "O SVG de cada ícone.", { names: strings }),
  tool("find_icons", "Procura ícones do tema.", { query: string, folders: { type: "boolean" } }),
  tool("set_icon", "Troca o ícone de um nome ou de uma extensão.",
    { kind: { type: "string", enum: KINDS }, key: string, icon: { type: ["string", "null"] }, svg: { type: ["string", "null"] } }, ["kind", "key"]),
  tool("set_theme", "Escolhe o tema de ícones.", { theme: { type: "string", enum: THEMES } }),
  tool("create", "Cria um arquivo vazio ou uma pasta.", { project: string, path: string, directory: { type: "boolean" } }),
  tool("rename", "Renomeia ou move.", { project: string, from: string, to: string }),
  tool("trash", "Manda para a lixeira do sistema.", { project: string, path: string }),
];

interface Entry { name: string; directory: boolean }
interface Project { id: string; name: string; path: string }
interface Workspace { id: string; name: string; projects: string[] }
interface Index { at: number; files: string[]; truncated: boolean }

/** Quanto o caminho combina com a busca: o nome vale mais que a pasta, e o começo, mais que o meio. `null`: não combina. */
export function score(path: string, words: string[]): number | null {
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  let total = path.length / 1000;
  for (const word of words) {
    if (name === word) total += 0;
    else if (name.startsWith(word)) total += 1;
    else if (name.includes(word)) total += 2;
    else if (lower.includes(word)) total += 4;
    else return null;
  }
  return total;
}

export class Explorer {
  #icons: Icons;
  #views: JsonFile<Views>;
  /** Por projeto; só os da última busca ficam na memória. */
  #index = new Map<string, Index>();

  constructor(dataDir: string) {
    this.#icons = new Icons(dataDir);
    this.#views = new JsonFile<Views>(dataDir, "views.json", { fixed: null, expanded: {} });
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
    // `get`, `post` e os outros atalhos do SDK passam pelo `api` deste objeto.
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
    const str = (key: string) => {
      const value = args[key];
      if (typeof value !== "string") throw new Error(`falta \`${key}\``);
      return value;
    };
    const list = (key: string, max: number) => {
      const value = args[key];
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) throw new Error(`falta \`${key}\``);
      return (value as string[]).slice(0, max);
    };
    /** O id vai no caminho da rota: nada além de um UUID passa. */
    const uuid = (id: string) => {
      if (!UUID.test(id)) throw new Error("projeto inválido");
      return id;
    };
    const project = () => uuid(str("project"));
    /** O que a árvore mostra: um projeto ou um espaço de trabalho (`ws:<id>`). */
    const view = (key: string) => {
      const id = str(key);
      uuid(id.replace(/^ws:/, ""));
      return id;
    };
    const base = () => `/api/projects/${project()}`;
    const theme = themeOf(this.#views.value.theme);
    const icon = (entry: Entry, folder: string) => this.#icons.of(entry.name, entry.directory, args.light === true, theme, folder);

    switch (name) {
      case "state": {
        // Com o acesso limitado a alguns projetos, a lista é negada: a tela usa o projeto que o app disser.
        const [reply, spaces] = await Promise.all([ctx.get("/api/projects"), ctx.get("/api/workspaces")]);
        const projects = reply.status === 200 ? (reply.body as Project[]).map(({ id, name, path }) => ({ id, name, path })) : [];
        const workspaces = spaces.status === 200 ? (spaces.body as Workspace[]).map(({ id, name, projects }) => ({ id, name, projects })) : [];
        return { projects, workspaces, view: this.#views.value, theme, refresh: refreshSecs(ctx.config) };
      }
      case "save_view": {
        const fixed = args.fixed === null ? null : view("fixed");
        const expanded = { ...this.#views.value.expanded };
        // Sem nada na tela, só a escolha da pasta mudou.
        if (args.view !== null) {
          const id = view("view");
          delete expanded[id];
          expanded[id] = list("expanded", MAX_EXPANDED);
        }
        this.#views.save({ ...this.#views.value, fixed, expanded: Object.fromEntries(Object.entries(expanded).slice(-50)) });
        return {};
      }
      case "list": {
        const at = `${base()}/files`;
        const dirs = await Promise.all(list("paths", MAX_EXPANDED).map(async (path) => {
          const reply = await ctx.api("GET", at, { query: { path } });
          // Uma pasta apagada ou sem permissão não derruba as outras.
          if (reply.status !== 200) return { path, error: message(reply) };
          const body = reply.body as { entries: Entry[]; truncated: boolean };
          return { path, truncated: body.truncated, entries: body.entries.map((e) => [e.name, e.directory ? 1 : 0, icon(e, path)]) };
        }));
        let left = MAX_REPLY;
        return {
          dirs: dirs.map((dir) => {
            if (!dir.entries) return dir;
            const { items, cut, room } = fitting(dir.entries, left);
            left = room;
            return { ...dir, entries: items, truncated: dir.truncated || cut };
          }),
        };
      }
      case "status":
        return listed(await ctx.get(`${base()}/file-status`));
      case "search": {
        const words = str("query").toLowerCase().split(/\s+/).filter(Boolean);
        const ids = list("projects", MAX_ROOTS).map(uuid);
        for (const id of this.#index.keys()) if (!ids.includes(id)) this.#index.delete(id);
        const read = await Promise.allSettled(ids.map((id) => this.#files(ctx, id)));
        // Num espaço, um projeto que não dá para ler não esconde o que há nos outros.
        const failed = read.find((r) => r.status === "rejected");
        if (failed && read.every((r) => r.status === "rejected")) throw failed.reason;
        let truncated = false;
        const found: { project: string; path: string; rank: number }[] = [];
        read.forEach((r, i) => {
          if (r.status === "rejected") return;
          truncated ||= r.value.truncated;
          for (const path of words.length ? r.value.files : []) {
            const rank = score(path, words);
            if (rank !== null) found.push({ project: ids[i]!, path, rank });
          }
        });
        found.sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path));
        return {
          truncated: truncated || found.length > MAX_RESULTS,
          files: found.slice(0, MAX_RESULTS).map(({ project, path }) => [path, icon({ name: path.slice(path.lastIndexOf("/") + 1), directory: false }, path.slice(0, Math.max(0, path.lastIndexOf("/")))), project]),
        };
      }
      case "icons":
        return { icons: this.#svgs(list("names", 400)) };
      case "find_icons":
        return { icons: this.#svgs(this.#icons.search(str("query"), args.folders === true, 96)) };
      case "set_icon": {
        const kind = str("kind") as IconKind;
        if (!KINDS.includes(kind)) throw new Error("tipo inválido");
        const optional = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : null);
        this.#icons.set(kind, str("key"), optional("icon"), optional("svg"));
        return {};
      }
      case "set_theme":
        if (!THEMES.includes(str("theme") as IconTheme)) throw new Error("tema inválido");
        this.#views.save({ ...this.#views.value, theme: str("theme") });
        return {};
      case "create":
        this.#index.clear();
        return ok(await ctx.post(`${base()}/entries`, { path: str("path"), directory: args.directory === true }));
      case "rename":
        this.#index.clear();
        return ok(await ctx.put(`${base()}/entries`, { from: str("from"), to: str("to") }));
      case "trash":
        this.#index.clear();
        return ok(await ctx.post(`${base()}/entries/trash`, { path: str("path") }));
      default:
        throw new Error("Ferramenta desconhecida.");
    }
  }

  #svgs(names: string[]): Record<string, string> {
    return Object.fromEntries(names.flatMap((name) => { const svg = this.#icons.svg(name); return svg ? [[name, svg]] : []; }));
  }

  /** O índice serve às teclas de uma mesma busca, sem reler o projeto a cada letra. */
  async #files(ctx: Context, project: string): Promise<Index> {
    const known = this.#index.get(project);
    if (known && Date.now() - known.at < INDEX_MS) return known;
    const body = ok(await ctx.get(`/api/projects/${project}/file-index`)) as { files: string[]; truncated: boolean };
    const index = { at: Date.now(), ...body };
    this.#index.set(project, index);
    return index;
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

export const refreshSecs = (config: Config) => ({ "0": 0, "10": 10 })[String(config.refresh_secs)] ?? 3;

function message(reply: ApiResponse): string {
  const error = (reply.body as { error?: unknown } | null)?.error;
  return typeof error === "string" ? error : `O agent-vision respondeu ${reply.status}.`;
}

function ok(reply: ApiResponse): unknown {
  if (reply.status !== 200) throw new Error(message(reply));
  return reply.body;
}

/** Uma lista de arquivos, cortada no que cabe. */
function listed(reply: ApiResponse): unknown {
  const body = ok(reply) as { files?: unknown[]; truncated?: boolean } | null;
  if (!body?.files) return body;
  const { items, cut } = fitting(body.files);
  return { ...body, files: items, truncated: body.truncated || cut };
}
