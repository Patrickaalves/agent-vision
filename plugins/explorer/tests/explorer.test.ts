import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Script } from "node:vm";
import type { Context } from "../av-plugin-sdk.ts";
import { Icons } from "../icons.ts";
import { catalog, Explorer, refreshSecs, score } from "../tools.ts";

const temp = () => mkdtempSync(join(tmpdir(), "explorer-"));
const PROJECT = "0198f0a4-7b7e-7d0e-9d5b-0123456789ab";

/** Um daemon falso: anota os pedidos e responde pela rota. */
function daemon(answer: (method: string, path: string, options: Record<string, any>) => { status: number; body: unknown }, config = {}) {
  const calls: string[] = [];
  const api = async (method: string, path: string, options = {}) => {
    calls.push(`${method} ${path} ${JSON.stringify(options)}`);
    return answer(method, path, options);
  };
  const ctx = {
    config, api, get: (p: string) => api("GET", p), post: (p: string, body: unknown) => api("POST", p, { body }), put: (p: string, body: unknown) => api("PUT", p, { body }),
  } as unknown as Context;
  return { ctx, calls };
}
async function invoke(explorer: Explorer, ctx: Context, name: string, args = {}) {
  const result = await explorer.invoke(ctx, name, args);
  const text = result.content[0]!.text as string;
  return result.isError ? { error: text } : JSON.parse(text);
}

test("nenhuma ferramenta entra no contexto dos agents", () => {
  for (const tool of catalog()) assert.deepEqual((tool._meta as any).ui.visibility, ["app"], tool.name);
});

test("o ícone sai do nome, da extensão mais longa, da pasta ou do padrão, e a variante clara só no tema claro", () => {
  const icons = new Icons(temp());
  assert.equal(icons.of("main.rs", false, false, "material"), "rust");
  assert.equal(icons.of("Main.JAVA", false, false, "material"), "java");
  assert.equal(icons.of("a.test.ts", false, false, "material"), "test-ts");
  assert.equal(icons.of("graphqlrc.json", false, false, "material", "a/.config"), "graphql");
  assert.equal(icons.of("graphqlrc.json", false, false, "material", "a"), "json");
  assert.equal(icons.of("sem-extensao", false, false, "material"), "file");
  assert.equal(icons.of("src", true, false, "material"), "folder-src");
  assert.equal(icons.of("constructor", true, false, "material"), "folder");
  assert.equal(icons.of("main.rs", false, false, "simple"), "simple-file");
  for (const name of ["rust", "folder-src", "folder-src-open", "file"]) assert.match(icons.svg(name)!, /^<svg/);
  assert.equal(icons.svg("__proto__"), undefined);
});

test("a troca do usuário vale para o nome ou a extensão, sobrevive à reabertura e volta ao padrão", () => {
  const dir = temp();
  const icons = new Icons(dir);
  icons.set("extensions", ".RS", "java", null);
  icons.set("files", "main.rs", "python", null);
  const again = new Icons(dir);
  assert.equal(again.of("lib.rs", false, false, "material"), "java");
  assert.equal(again.of("main.rs", false, false, "simple"), "python");
  again.set("files", "main.rs", null, null);
  assert.equal(again.of("main.rs", false, false, "material"), "java");
  assert.throws(() => again.set("files", "a/b", "java", null));
  assert.throws(() => again.set("files", "a", "nao-existe", null));
});

test("um SVG próprio é guardado, e sai do arquivo quando ninguém mais o usa", () => {
  const dir = temp();
  const icons = new Icons(dir);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  icons.set("folders", "Src", null, svg);
  const id = icons.of("src", true, false, "material");
  assert.match(id, /^custom:/);
  assert.equal(icons.svg(id), svg);
  icons.set("folders", "src", null, null);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "icons.json"), "utf8")).custom, {});
  assert.throws(() => icons.set("folders", "src", null, "<html></html>"));
  assert.throws(() => icons.set("folders", "src", null, `<svg>${"a".repeat(65 * 1024)}</svg>`));
  const comments = "<!---->".repeat(9000);
  icons.set("folders", "src", null, `<?xml version="1.0"?>\n${comments}\n<!DOCTYPE svg>\n<svg xmlns="x"/>`);
  // Muitos comentários e nenhum SVG no fim: recusa na hora.
  const start = performance.now();
  assert.throws(() => icons.set("folders", "src", null, comments + "<p>"), /não é um SVG/);
  assert.ok(performance.now() - start < 1000);
});

test("um arquivo de dados ilegível fica guardado ao lado e não impede a abertura", () => {
  const dir = temp();
  writeFileSync(join(dir, "icons.json"), "{quebrado");
  assert.equal(new Icons(dir).of("a.rs", false, false, "material"), "rust");
  assert.equal(readFileSync(join(dir, "icons.json.ilegivel"), "utf8"), "{quebrado");
});

test("lista várias pastas de uma vez, e uma que sumiu não derruba as outras", async () => {
  const { ctx } = daemon((_, __, { query }) => query.path === "sumiu"
    ? { status: 404, body: { error: "não existe" } }
    : { status: 200, body: { truncated: false, entries: [{ name: "src", directory: true }, { name: "a.rs", directory: false }] } });
  const reply = await invoke(new Explorer(temp()), ctx, "list", { project: PROJECT, paths: ["", "sumiu"] });
  assert.deepEqual(reply.dirs[0].entries, [["src", 1, "folder-src"], ["a.rs", 0, "rust"]]);
  assert.deepEqual(reply.dirs[1], { path: "sumiu", error: "não existe" });
});

test("com muitas pastas abertas, os pedidos ao daemon esperam a vez e todas voltam", async () => {
  let now = 0, most = 0;
  const api = async (_: string, path: string) => {
    most = Math.max(most, ++now);
    await new Promise((done) => setTimeout(done, 1));
    now--;
    if (path.endsWith("/file-status")) throw new Error("falhou");
    return { status: 200, body: { truncated: false, entries: [] } };
  };
  // Como no SDK, `get` passa pelo `api` do próprio objeto.
  const ctx = { config: {}, api, get(this: { api: typeof api }, path: string) { return this.api("GET", path); } } as unknown as Context;
  const explorer = new Explorer(temp());
  const paths = Array.from({ length: 40 }, (_, i) => `p${i}`);
  const list = () => invoke(explorer, ctx, "list", { project: PROJECT, paths });
  const [a, failed, b] = await Promise.all([list(), invoke(explorer, ctx, "status", { project: PROJECT }), list()]);
  assert.deepEqual([a, b].map((r) => r.dirs.filter((d: any) => !d.error).length), [40, 40]);
  assert.equal(failed.error, "falhou");
  assert.ok(most > 1 && most <= 8, `${most} ao mesmo tempo`);
  // Um pedido que falhou devolveu a vaga.
  assert.equal((await list()).dirs.length, 40);
});

test("a busca põe o nome antes da pasta e lê o índice uma vez por digitação", async () => {
  assert.ok(score("src/app.ts", ["app"])! < score("app/outro.ts", ["app"])!);
  assert.equal(score("src/app.ts", ["app", "zzz"]), null);
  const { ctx, calls } = daemon(() => ({ status: 200, body: { files: ["app/x.ts", "src/app.ts", "b.md"], truncated: false } }));
  const explorer = new Explorer(temp());
  await invoke(explorer, ctx, "search", { projects: [PROJECT], query: "ap" });
  const reply = await invoke(explorer, ctx, "search", { projects: [PROJECT], query: "app" });
  assert.deepEqual(reply.files.map((f: string[]) => f[0]), ["src/app.ts", "app/x.ts"]);
  assert.equal(calls.length, 1);
});

test("o erro do daemon chega à tela, e um projeto que não é um id nem sai do plugin", async () => {
  const { ctx, calls } = daemon(() => ({ status: 409, body: { error: "já existe" } }));
  const explorer = new Explorer(temp());
  assert.deepEqual(await invoke(explorer, ctx, "rename", { project: PROJECT, from: "a", to: "b" }), { error: "já existe" });
  assert.equal(calls.length, 1);
  assert.ok((await invoke(explorer, ctx, "trash", { project: "../tasks", path: "a" })).error);
  assert.equal(calls.length, 1);
});

test("guarda as pastas abertas de cada projeto; com a lista de projetos negada, segue sem ela", async () => {
  const dir = temp();
  const { ctx } = daemon(() => ({ status: 403, body: { error: "não" } }), { refresh_secs: "10" });
  await invoke(new Explorer(dir), ctx, "save_view", { view: PROJECT, fixed: PROJECT, expanded: ["src"] });
  const state = await invoke(new Explorer(dir), ctx, "state");
  assert.deepEqual(state, { projects: [], workspaces: [], refresh: 10, theme: "material", view: { fixed: PROJECT, expanded: { [PROJECT]: ["src"] } } });
  // Voltar a seguir o projeto atual sem nenhum na tela não perde as pastas abertas.
  await invoke(new Explorer(dir), ctx, "save_view", { view: null, fixed: null, expanded: [] });
  assert.deepEqual((await invoke(new Explorer(dir), ctx, "state")).view, { fixed: null, expanded: { [PROJECT]: ["src"] } });
  assert.ok((await invoke(new Explorer(dir), ctx, "save_view", { view: null, fixed: "../x", expanded: [] })).error);
  assert.equal(refreshSecs({ refresh_secs: "0" }), 0);
  assert.equal(refreshSecs({}), 3);
});

test("sem tema, a árvore vem sem ícone nenhum, e a escolha sobrevive a abrir pastas e reabrir", async () => {
  const dir = temp();
  const { ctx } = daemon((_, path) => ({ status: 200, body: path.endsWith("/files") ? { entries: [{ name: "a.ts", directory: false }, { name: "src", directory: true }], truncated: false } : [] }));
  const explorer = new Explorer(dir);
  const icons = async (from: Explorer) => (await invoke(from, ctx, "list", { project: PROJECT, paths: [""], light: false })).dirs[0].entries.map((e: unknown[]) => e[2]);
  assert.deepEqual(await icons(explorer), ["typescript", "folder-src"]);
  await invoke(explorer, ctx, "set_theme", { theme: "none" });
  await invoke(explorer, ctx, "save_view", { view: PROJECT, fixed: null, expanded: ["src"] });
  const again = new Explorer(dir);
  assert.deepEqual(await icons(again), ["", ""]);
  assert.equal((await invoke(again, ctx, "state")).theme, "none");
  assert.match((await invoke(again, ctx, "set_theme", { theme: "outro" })).error, /tema/);
});

test("num espaço, a busca junta os projetos, e um que falha não esconde os outros", async () => {
  const OTHER = PROJECT.replace("0198", "0199"), GONE = PROJECT.replace("0198", "0200");
  const { ctx, calls } = daemon((_, path) => path.includes(GONE)
    ? { status: 404, body: { error: "sumiu" } }
    : { status: 200, body: { files: [path.includes(OTHER) ? "app.ts" : "src/app.ts"], truncated: false } });
  const explorer = new Explorer(temp());
  const reply = await invoke(explorer, ctx, "search", { projects: [PROJECT, GONE, OTHER], query: "app" });
  assert.deepEqual(reply.files.map((f: string[]) => [f[2], f[0]]), [[OTHER, "app.ts"], [PROJECT, "src/app.ts"]]);
  assert.deepEqual(await invoke(explorer, ctx, "search", { projects: [GONE], query: "app" }), { error: "sumiu" });
  const before = calls.length;
  assert.ok((await invoke(explorer, ctx, "search", { projects: ["../tasks"], query: "app" })).error);
  assert.equal(calls.length, before);
});

test("os espaços de trabalho chegam à tela só com nome e projetos, e as pastas abertas de cada um são guardadas", async () => {
  const dir = temp();
  const space = { id: PROJECT, name: "Loja", projects: [PROJECT] };
  const { ctx } = daemon((_, path) => ({ status: 200, body: path === "/api/workspaces" ? [{ ...space, instructions: "segredo" }] : [] }));
  const open = [PROJECT, `${PROJECT}/src`];
  await invoke(new Explorer(dir), ctx, "save_view", { view: `ws:${PROJECT}`, fixed: `ws:${PROJECT}`, expanded: open });
  const state = await invoke(new Explorer(dir), ctx, "state");
  assert.deepEqual(state.workspaces, [space]);
  assert.deepEqual(state.view, { fixed: `ws:${PROJECT}`, expanded: { [`ws:${PROJECT}`]: open } });
  assert.ok((await invoke(new Explorer(dir), ctx, "save_view", { view: "ws:../x", fixed: null, expanded: [] })).error);
});

test("o script da tela compila", () => {
  const html = readFileSync(new URL("../ui/explorer.html", import.meta.url), "utf8");
  assert.doesNotThrow(() => new Script(html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"))));
});

test("com milhares de arquivos mudados, a resposta cabe numa linha do protocolo e diz que foi cortada", async () => {
  const files = Array.from({ length: 30_000 }, (_, i) => ({ path: `src/uma/pasta/qualquer/arquivo-${i}.ts`, status: "modified" }));
  const api = async () => ({ status: 200, body: { git: true, truncated: false, files } });
  const ctx = { config: {}, api, get: api } as unknown as Context;
  const result = await new Explorer(temp()).invoke(ctx, "status", { project: PROJECT });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1024 * 1024);
  const status = JSON.parse(result.content[0]!.text as string);
  assert.ok(status.truncated && status.files.length > 5_000 && status.files.length < files.length);
});
