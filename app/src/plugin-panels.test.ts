// As telas do Explorador, do Git e da Pesquisa, com o app e o daemon simulados: o HTML dos plugins roda como está.
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error O pacote não traz os tipos, e só este teste o usa direto.
import { JSDOM } from "jsdom";

const SPACE = "33333333-3333-3333-3333-333333333333";
const A = { id: "11111111-1111-1111-1111-111111111111", name: "alfa", path: "/dev/alfa" };
const B = { id: "22222222-2222-2222-2222-222222222222", name: "beta", path: "/dev/beta" };
type Tool = (args: any) => unknown;
let dom: any;
afterEach(() => { dom?.window.close(); dom = undefined; });

/** Abre a tela com o projeto A no app. Uma ferramenta que devolve um erro responde como o plugin. */
async function open(plugin: string, tools: Record<string, Tool>, extra = {}) {
  let context: any = { locale: "pt-BR", theme: "dark", projectId: A.id, ...extra };
  const html = readFileSync(`../plugins/${plugin}/ui/${plugin}.html`, "utf8");
  const sent: any[] = [];
  let window: any;
  const send = (data: unknown) => window.dispatchEvent(new window.MessageEvent("message", { data, source: window }));
  dom = new JSDOM(html, {
    runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(w: any) {
      window = w;
      w.ResizeObserver = class { observe() {} disconnect() {} };
      w.CSS = { supports: () => false };
      w.postMessage = async (message: any) => {
        sent.push(message);
        if (message.id === undefined || !message.method) return;
        const reply = (result: unknown) => send({ jsonrpc: "2.0", id: message.id, result });
        if (message.method === "ui/initialize") return reply({ hostContext: context });
        if (message.method !== "tools/call") return reply({});
        const { name, arguments: args } = message.params;
        try {
          reply({ content: [{ type: "text", text: JSON.stringify(await tools[name]?.(args) ?? {}) }] });
        } catch (error) { reply({ isError: true, content: [{ type: "text", text: (error as Error).message }] }); }
      };
    },
  });
  const $ = (id: string) => window.document.getElementById(id);
  const type = (id: string, value: string) => { $(id).value = value; $(id).dispatchEvent(new window.Event("input", { bubbles: true })); };
  const button = (text: string) => [...window.document.querySelectorAll("button")].find((el: any) => el.textContent === text) as any;
  const menu = async (path: string, item: string) => {
    const row = [...window.document.querySelectorAll('[role="treeitem"]')].find((el: any) => el.textContent.includes(path)) as any;
    row.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    button(item).click();
  };
  const cited = () => sent.filter((m) => m.method === "ui/message").map((m) => m.params.content[0].text);
  const update = (next: object) => send({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: context = { ...context, ...next } });
  return { window, $, type, button, menu, cited, update };
}

const found = (text: string, count: number) => ({
  truncated: false, skipped: 0,
  files: [{ path: "src/a.ts", revision: "r1", matches: Array.from({ length: count }, (_, i) => ({ line: i + 1, before: "", hit: text, after: "" })) }],
});
const searchTools = (search: Tool, replace: Tool = () => ({ files: 1, matches: 1, failed: [] })) => ({
  state: () => ({
    projects: [A, B], workspaces: [{ id: SPACE, name: "Loja", projects: [A.id, B.id] }], while_typing: true,
    view: { fixed: null, match_case: false, whole_word: false, regex: false, preserve_case: false, tree: false, include: "", exclude: "" },
  }),
  search, replace,
});

test("Substituir tudo troca só o que a pergunta mostrou, mesmo se a pesquisa muda com ela aberta", async () => {
  const replace = vi.fn(() => ({ files: 1, matches: 2, failed: [] }));
  const { $, type, button } = await open("search", searchTools(({ text }) => found(text, text === "fooBar" ? 2 : 50), replace));
  $("showReplace").click();
  type("replacement", "novo");
  type("text", "fooBar");
  await vi.waitFor(() => expect($("count").textContent).toContain("2"));
  $("replaceAll").click();
  await vi.waitFor(() => expect(button("Substituir")).toBeTruthy());
  type("text", "fo");
  type("replacement", "outro");
  await vi.waitFor(() => expect($("count").textContent).toContain("50"));
  button("Substituir").click();
  await vi.waitFor(() => expect(replace).toHaveBeenCalledOnce());
  expect((replace.mock.calls as any)[0][0]).toMatchObject({ text: "fooBar", replacement: "novo", files: [{ matches: [0, 1] }] });
});

test("clicar em Substituir tudo antes de a pesquisa nova chegar pergunta com a nova", async () => {
  const replace = vi.fn(() => ({ files: 1, matches: 50, failed: [] }));
  const { $, type, button, window } = await open("search", searchTools(({ text }) => found(text, text === "fooBar" ? 2 : 50), replace));
  $("showReplace").click();
  type("text", "fooBar");
  await vi.waitFor(() => expect($("count").textContent).toContain("2"));
  type("text", "fo");
  $("replaceAll").click();
  await vi.waitFor(() => expect(window.document.querySelector(".g-dialog p")).toBeTruthy());
  expect(window.document.querySelector(".g-dialog p").textContent).toContain("50");
  button("Substituir").click();
  await vi.waitFor(() => expect(replace).toHaveBeenCalledOnce());
  expect((replace.mock.calls as any)[0][0]).toMatchObject({ text: "fo", replacement: "" });
});

test("Citar leva o caminho inteiro, na Pesquisa e no Git", async () => {
  const search = await open("search", searchTools(({ text }) => found(text, 1)));
  search.type("text", "alvo");
  await vi.waitFor(() => expect(search.$("count").textContent).toContain("1"));
  await search.menu("alvo", "Citar na conversa");
  expect(search.cited()).toEqual(["/dev/alfa/src/a.ts:1"]);
  dom.window.close();
  const git = await open("git", {
    state: () => ({ projects: [A, B], workspaces: [], refresh: 0, view: { fixed: null, all: false, closed: [], split: null, graphs: {} } }),
    status: () => ({ repos: [{ project: A.id, git: true, truncated: true, branch: "main", files: [{ path: "src/b.ts", status: "modified" }] }] }),
    graph: () => ({ git: true, tips: "t", head: null, branch: "main", commits: [], more: false }),
  });
  await vi.waitFor(() => expect(git.$("changesList").textContent).toContain("b.ts"));
  // Uma lista cortada avisa.
  expect(git.$("changesList").textContent).toContain("Só os primeiros arquivos aparecem.");
  await git.menu("b.ts", "Citar na conversa");
  expect(git.cited()).toEqual(["/dev/alfa/src/b.ts"]);
});

const explorerTools = (extra: Record<string, Tool>) => ({
  state: () => ({ projects: [A, B], workspaces: [], refresh: 0, theme: "none", view: { fixed: null, expanded: {} } }),
  status: () => ({ git: true, truncated: false, files: [] }),
  ...extra,
});

test("o Explorador avisa de novo quando outro projeto falha com o mesmo erro", async () => {
  const { $ } = await open("explorer", explorerTools({ list: () => { throw new Error("sem acesso"); } }));
  await vi.waitFor(() => expect($("toast").hidden).toBe(false));
  $("toast").click();
  expect($("toast").hidden).toBe(true);
  const change = (value: string) => { $("project").value = value; $("project").onchange({ target: $("project") }); };
  change(B.id);
  await vi.waitFor(() => expect($("toast").hidden).toBe(false));
  expect($("toast").textContent).toBe("sem acesso");
});

test("excluir com a busca aberta tira o arquivo do resultado", async () => {
  let files = ["velho.ts", "outro.ts"];
  const search = vi.fn(() => ({ truncated: false, files: files.map((name) => [name, "", A.id]) }));
  const { $, type, menu, button } = await open("explorer", explorerTools({
    list: ({ paths }) => ({ dirs: paths.map((path: string) => ({ path, truncated: false, entries: files.map((name) => [name, 0, ""]) })) }),
    search,
    trash: ({ path }) => { files = files.filter((name) => name !== path); return {}; },
  }));
  await vi.waitFor(() => expect($("tree").textContent).toContain("velho.ts"));
  type("search", "ts");
  await vi.waitFor(() => expect(search).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 20));
  await menu("velho.ts", "Excluir");
  button("Excluir").click();
  await vi.waitFor(() => expect($("tree").textContent).not.toContain("velho.ts"));
  expect($("tree").textContent).toContain("outro.ts");
});

test("a troca em vários projetos não muda de busca no meio", async () => {
  let free = () => {};
  const replace = vi.fn(async () => { await new Promise<void>((done) => { free = done; }); return { files: 1, matches: 1, failed: [] }; });
  const { $, type, button } = await open("search", searchTools(({ text }) => found(text, 1), replace), { "agent-vision/workspace": { id: SPACE, name: "Loja", projects: [A.id, B.id] } });
  $("showReplace").click();
  type("replacement", "novo");
  type("text", "fooBar");
  await vi.waitFor(() => expect($("count").textContent).toContain("2 projetos"));
  $("replaceAll").click();
  await vi.waitFor(() => expect(button("Substituir")).toBeTruthy());
  button("Substituir").click();
  await vi.waitFor(() => expect(replace).toHaveBeenCalledOnce());
  type("text", "fo");
  type("replacement", "");
  free();
  await vi.waitFor(() => expect(replace).toHaveBeenCalledTimes(2));
  free();
  expect((replace.mock.calls as any).map(([args]: any) => [args.project, args.text, args.replacement])).toEqual([[A.id, "fooBar", "novo"], [B.id, "fooBar", "novo"]]);
});

test("um projeto removido sai do espaço à vista, no Explorador e no Git, sem quebrar a tela", async () => {
  for (const plugin of ["explorer", "git"]) {
    let projects = [A, B];
    const state = () => ({
      projects, workspaces: [{ id: SPACE, name: "Loja", projects: [A.id, B.id] }], refresh: 0, theme: "none",
      view: { fixed: `ws:${SPACE}`, expanded: {}, all: false, closed: [], split: null, graphs: {} },
    });
    const status = vi.fn(({ projects }: any) => (projects
      ? { repos: projects.map((project: string) => ({ project, git: true, truncated: false, branch: "main", files: [{ path: "a.ts", status: "modified" }] })) } : { files: [] }));
    const { $, update } = await open(plugin, {
      state, status, list: ({ paths }) => ({ dirs: paths.map((path: string) => ({ path, truncated: false, entries: [["a.ts", 0, ""]] })) }),
      graph: () => ({ git: true, tips: "t", head: null, branch: "main", commits: [], more: false }),
    }, { "agent-vision/projects-revision": 0 });
    const list = $(plugin === "git" ? "changesList" : "tree");
    await vi.waitFor(() => expect(list.textContent).toContain("beta"));
    projects = [A];
    update({ "agent-vision/projects-revision": 1 });
    await vi.waitFor(() => expect(list.textContent).not.toContain("beta"));
    expect(list.textContent).toContain("alfa");
    expect($("toast").hidden).toBe(true);
    dom.window.close();
  }
});

test("Novo arquivo depois de uma busca nasce ao lado do arquivo escolhido, no projeto dele", async () => {
  const create = vi.fn(() => ({}));
  const { $, type, window } = await open("explorer", {
    ...explorerTools({
      list: ({ paths }) => ({ dirs: paths.map((path: string) => ({ path, truncated: false, entries: path ? [["alvo.ts", 0, ""]] : [["src", 1, ""]] })) }),
      search: () => ({ truncated: false, files: [["src/alvo.ts", "", B.id]] }), create,
    }),
    state: () => ({ projects: [A, B], workspaces: [{ id: SPACE, name: "Loja", projects: [A.id, B.id] }], refresh: 0, theme: "none", view: { fixed: `ws:${SPACE}`, expanded: {} } }),
  });
  await vi.waitFor(() => expect($("tree").textContent).toContain("src"));
  type("search", "alvo");
  await vi.waitFor(() => expect($("tree").textContent).toContain("alvo.ts"));
  $("newFile").click();
  const input: any = await vi.waitFor(() => { const el = $("tree").querySelector("input"); expect(el).toBeTruthy(); return el; });
  input.value = "novo.ts";
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  expect((create.mock.calls as any)[0][0]).toMatchObject({ project: B.id, path: "src/novo.ts" });
});
