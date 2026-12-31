import { text, toolError, type ApiResponse, type Config, type Context, type Tool, type ToolResult } from "./av-plugin-sdk.ts";
import { JsonFile, type View } from "./store.ts";

export const UI_URI = "ui://search/search.html";

const string = { type: "string" };
const boolean = { type: "boolean" };
const FLAGS = ["match_case", "whole_word", "regex", "preserve_case", "tree"] as const;
const flags = Object.fromEntries(FLAGS.map((key) => [key, boolean]));
const query = { project: string, text: string, ...flags, include: string, exclude: string };

/** Só da tela (`visibility: ["app"]`): os agents já têm a própria busca. */
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required = Object.keys(properties)): Tool => ({
  name, description, inputSchema: { type: "object", properties, required },
  _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] } },
});

export const catalog = (): Tool[] => [
  tool("state", "Projetos, espaços de trabalho e preferências da tela."),
  tool("save_view", "Guarda as preferências da tela.", { fixed: { type: ["string", "null"] }, ...flags, include: string, exclude: string }),
  tool("search", "Pesquisa no texto dos arquivos do projeto.", { ...query, replacement: string }, ["project", "text"]),
  tool("replace", "Substitui as ocorrências escolhidas de uma pesquisa.", {
    ...query, replacement: string,
    files: {
      type: "array",
      items: { type: "object", properties: { path: string, revision: string, matches: { type: "array", items: { type: "integer" } } }, required: ["path", "revision", "matches"] },
    },
  }, ["project", "text", "replacement", "files"]),
];

interface Project { id: string; name: string; path: string }
interface Workspace { id: string; name: string; projects: string[] }

export class SearchView {
  #view: JsonFile<View>;

  constructor(dataDir: string) {
    this.#view = new JsonFile<View>(dataDir, "view.json", {
      fixed: null, match_case: false, whole_word: false, regex: false, preserve_case: false, tree: false, include: "", exclude: "",
    });
  }

  async invoke(ctx: Context, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    try {
      return text(JSON.stringify(await this.#run(ctx, name, args)));
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error));
    }
  }

  async #run(ctx: Context, name: string, args: Record<string, unknown>): Promise<unknown> {
    const word = (key: string) => (typeof args[key] === "string" ? args[key] : "");
    /** O id vai no caminho da rota: nada além de hexadecimal passa. */
    const project = () => {
      if (!/^[0-9a-f-]{36}$/.test(word("project"))) throw new Error("`project` inválido");
      return word("project");
    };
    /** Onde a tela pesquisa: um projeto, um espaço de trabalho (`ws:<id>`), todos (`all`) ou, com `null`, onde o app estiver. */
    const fixed = () => {
      if (args.fixed === null || args.fixed === "all") return args.fixed;
      if (!/^(ws:)?[0-9a-f-]{36}$/.test(word("fixed"))) throw new Error("`fixed` inválido");
      return word("fixed");
    };
    const search = () => ({
      text: word("text"), regex: args.regex === true, match_case: args.match_case === true, whole_word: args.whole_word === true,
      include: word("include"), exclude: [word("exclude"), ctx.config.exclude].filter(Boolean).join(","),
    });
    const replacement = () => ({ text: word("replacement"), preserve_case: args.preserve_case === true });

    switch (name) {
      case "state": {
        // Com o acesso limitado a alguns projetos, a lista é negada: a tela usa o projeto que o app disser.
        const [reply, spaces] = await Promise.all([ctx.get("/api/projects"), ctx.get("/api/workspaces")]);
        const projects = reply.status === 200 ? (reply.body as Project[]).map(({ id, name, path }) => ({ id, name, path })) : [];
        const workspaces = spaces.status === 200 ? (spaces.body as Workspace[]).map(({ id, name, projects }) => ({ id, name, projects })) : [];
        return { projects, workspaces, view: this.#view.value, while_typing: whileTyping(ctx.config) };
      }
      case "save_view": {
        const on = Object.fromEntries(FLAGS.map((key) => [key, args[key] === true])) as Record<(typeof FLAGS)[number], boolean>;
        this.#view.save({ fixed: fixed(), ...on, include: word("include"), exclude: word("exclude") });
        return {};
      }
      case "search":
        return ok(await ctx.post(`/api/projects/${project()}/search`, {
          search: search(), ...(typeof args.replacement === "string" && { replacement: replacement() }),
        }));
      case "replace":
        return ok(await ctx.post(`/api/projects/${project()}/replace`, { search: search(), replacement: replacement(), files: args.files }));
      default:
        throw new Error("Ferramenta desconhecida.");
    }
  }
}

export const whileTyping = (config: Config) => config.while_typing !== false && config.while_typing !== "false";

function ok(reply: ApiResponse): unknown {
  if (reply.status === 200) return reply.body;
  const error = (reply.body as { error?: unknown } | null)?.error;
  throw new Error(typeof error === "string" ? error : `O agent-vision respondeu ${reply.status}.`);
}
