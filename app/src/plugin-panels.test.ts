// As telas do Explorador, do Git e da Pesquisa, com o app e o daemon simulados: o HTML dos plugins roda como está.
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error O pacote não traz os tipos, e só este teste o usa direto.
import { JSDOM } from "jsdom";

const A = { id: "11111111-1111-1111-1111-111111111111", name: "alfa", path: "/dev/alfa" };
const B = { id: "22222222-2222-2222-2222-222222222222", name: "beta", path: "/dev/beta" };
type Tool = (args: any) => unknown;
let dom: any;
afterEach(() => { dom?.window.close(); dom = undefined; });

/** Abre a tela com o projeto A no app. Uma ferramenta que devolve um erro responde como o plugin. */
async function open(plugin: string, tools: Record<string, Tool>) {
  const html = readFileSync(`../plugins/${plugin}/ui/${plugin}.html`, "utf8");
  const sent: any[] = [];
  let window: any;
  const send = (data: unknown) => window.dispatchEvent(new window.MessageEvent("message", { data, source: window }));
  dom = new JSDOM(html, {
    runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(w: any) {
      window = w;
      w.ResizeObserver = class { observe() {} disconnect() {} };
      w.postMessage = async (message: any) => {
        sent.push(message);
        if (message.id === undefined || !message.method) return;
        const reply = (result: unknown) => send({ jsonrpc: "2.0", id: message.id, result });
        if (message.method === "ui/initialize") return reply({ hostContext: { locale: "pt-BR", theme: "dark", projectId: A.id } });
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
  return { window, $, type, button, menu, cited };
}

const found = (text: string, count: number) => ({
  truncated: false, skipped: 0,
  files: [{ path: "src/a.ts", revision: "r1", matches: Array.from({ length: count }, (_, i) => ({ line: i + 1, before: "", hit: text, after: "" })) }],
});
const searchTools = (search: Tool, replace: Tool = () => ({ files: 1, matches: 1, failed: [] })) => ({
  state: () => ({
    projects: [A, B], while_typing: true,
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
    state: () => ({ projects: [A, B], refresh: 0, view: { fixed: null, all: false, closed: [] } }),
    status: () => ({ git: true, truncated: true, files: [{ path: "src/b.ts", status: "modified" }] }),
    graph: () => ({ git: true, tips: "t", head: null, branch: "main", commits: [], more: false }),
  });
  await vi.waitFor(() => expect(git.$("list").textContent).toContain("b.ts"));
  // Uma lista cortada avisa.
  expect(git.$("list").textContent).toContain("Só os primeiros arquivos aparecem.");
  await git.menu("b.ts", "Citar na conversa");
  expect(git.cited()).toEqual(["/dev/alfa/src/b.ts"]);
});

const explorerTools = (extra: Record<string, Tool>) => ({
  state: () => ({ projects: [A, B], refresh: 0, theme: "none", view: { fixed: null, expanded: {} } }),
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
  const search = vi.fn(() => ({ truncated: false, files: files.map((name) => [name, ""]) }));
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
