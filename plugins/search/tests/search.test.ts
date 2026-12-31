import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Script } from "node:vm";
import type { Context } from "../av-plugin-sdk.ts";
import { catalog, SearchView, whileTyping } from "../tools.ts";

const PROJECT = "0198f0a4-7b7e-7d0e-9d5b-0123456789ab";
const temp = () => mkdtempSync(join(tmpdir(), "search-"));

function daemon(answer: (path: string) => { status: number; body: unknown }, config = {}) {
  const calls: { path: string; body?: any }[] = [];
  const reply = async (path: string, body?: unknown) => { calls.push({ path, body }); return answer(path); };
  return { ctx: { config, get: reply, post: reply } as unknown as Context, calls };
}
async function invoke(view: SearchView, ctx: Context, name: string, args = {}) {
  const result = await view.invoke(ctx, name, args);
  const text = result.content[0]!.text as string;
  return result.isError ? { error: text } : JSON.parse(text);
}

test("nenhuma ferramenta entra no contexto dos agents", () => {
  for (const tool of catalog()) assert.deepEqual((tool._meta as any).ui.visibility, ["app"], tool.name);
});

test("a pesquisa leva as opções e soma o que a configuração exclui", async () => {
  const { ctx, calls } = daemon(() => ({ status: 200, body: { files: [] } }), { exclude: "*.lock" });
  const view = new SearchView(temp());
  const query = { project: PROJECT, text: "a", match_case: true, include: "src", exclude: "docs" };
  await invoke(view, ctx, "search", query);
  const search = { text: "a", regex: false, match_case: true, whole_word: false, include: "src", exclude: "docs,*.lock" };
  assert.deepEqual(calls[0], { path: `/api/projects/${PROJECT}/search`, body: { search } });
  const files = [{ path: "a.ts", revision: "r", matches: [0] }];
  await invoke(view, ctx, "replace", { ...query, replacement: "b", preserve_case: true, files });
  assert.deepEqual(calls[1], { path: `/api/projects/${PROJECT}/replace`, body: { search, replacement: { text: "b", preserve_case: true }, files } });
});

test("recusa um projeto que não é um id e repassa o erro do daemon", async () => {
  const { ctx, calls } = daemon(() => ({ status: 400, body: { error: "expressão regular inválida" } }));
  const view = new SearchView(temp());
  assert.match((await invoke(view, ctx, "search", { project: "../tokens", text: "a" })).error, /inválido/);
  assert.equal(calls.length, 0);
  assert.equal((await invoke(view, ctx, "search", { project: PROJECT, text: "(" })).error, "expressão regular inválida");
});

test("as preferências voltam ao reabrir", async () => {
  const dir = temp();
  const { ctx } = daemon(() => ({ status: 403, body: null }));
  await invoke(new SearchView(dir), ctx, "save_view", { fixed: PROJECT, tree: true, include: "src", exclude: "" });
  const state = await invoke(new SearchView(dir), ctx, "state");
  assert.deepEqual([state.view.fixed, state.view.tree, state.view.regex, state.view.include, state.projects], [PROJECT, true, false, "src", []]);
  assert.deepEqual([whileTyping({}), whileTyping({ while_typing: false })], [true, false]);
});

test("a tela pode ficar num projeto, num espaço de trabalho ou em todos", async () => {
  const space = { id: PROJECT, name: "Loja", projects: [PROJECT], created_at: "x" };
  const { ctx } = daemon((path) => ({ status: 200, body: path === "/api/workspaces" ? [space] : [{ id: PROJECT, name: "a", path: "/a", x: 1 }] }));
  const view = new SearchView(temp());
  for (const fixed of [`ws:${PROJECT}`, "all", PROJECT, null]) {
    await invoke(view, ctx, "save_view", { fixed });
    assert.equal((await invoke(view, ctx, "state")).view.fixed, fixed);
  }
  const state = await invoke(view, ctx, "state");
  assert.deepEqual(state.workspaces, [{ id: PROJECT, name: "Loja", projects: [PROJECT] }]);
  for (const fixed of ["ws:../x", "tudo"]) assert.match((await invoke(view, ctx, "save_view", { fixed })).error, /inválido/);
});

test("a tela compila e tem os mesmos textos nas duas línguas", () => {
  const html = readFileSync(new URL("../ui/search.html", import.meta.url), "utf8");
  const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
  new Script(script);
  const keys = (name: string) => {
    const block = new RegExp(`const ${name} = (\\{[\\s\\S]*?\\n  \\});`).exec(script)![1]!;
    return Object.keys(new Script(`(${block})`).runInNewContext()).sort();
  };
  assert.deepEqual(keys("PT"), keys("EN"));
  for (const [, key] of script.matchAll(/\bT\.(\w+)/g)) assert.ok(keys("PT").includes(key!), key);
});
