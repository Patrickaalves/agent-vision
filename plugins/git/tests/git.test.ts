import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Script } from "node:vm";
import type { Context } from "../av-plugin-sdk.ts";
import { layout, type Commit } from "../layout.ts";
import { catalog, GitView, refreshSecs } from "../tools.ts";

const PROJECT = "0198f0a4-7b7e-7d0e-9d5b-0123456789ab";
const temp = () => mkdtempSync(join(tmpdir(), "git-"));
const commit = (id: string, ...parents: string[]): Commit => ({ id, parents, summary: id, author: "Ana", time: "2026-01-01T00:00:00Z" });
const tips = { head: null, branch: null, upstream: null, base: null };

function daemon(answer: (path: string, options: any) => { status: number; body: unknown }) {
  const calls: string[] = [];
  const api = async (_: string, path: string, options = {}) => { calls.push(`${path} ${JSON.stringify(options)}`); return answer(path, options); };
  return { ctx: { config: {}, api, get: (path: string) => api("GET", path) } as unknown as Context, calls };
}
async function invoke(view: GitView, ctx: Context, name: string, args = {}) {
  const result = await view.invoke(ctx, name, args);
  const text = result.content[0]!.text as string;
  return result.isError ? { error: text } : JSON.parse(text);
}

test("nenhuma ferramenta entra no contexto dos agents", () => {
  for (const tool of catalog()) assert.deepEqual((tool._meta as any).ui.visibility, ["app"], tool.name);
});

test("um histórico reto usa uma trilha só, que acaba no primeiro commit", () => {
  const rows = layout([commit("c", "b"), commit("b", "a"), commit("a")], { ...tips, head: "c" });
  assert.deepEqual(rows.map((row) => [row.column, row.color, row.kind]), [[0, 0, "head"], [0, 0, "commit"], [0, 0, "commit"]]);
  assert.deepEqual(rows[0]!.lines, [[0, 0, "bottom", 0]]);
  assert.deepEqual(rows[2]!.lines, [[0, 0, "top", 0]]);
  assert.deepEqual(rows[2]!.below, []);
});

test("o merge abre uma trilha para o segundo pai, e as duas se juntam na origem", () => {
  const rows = layout([commit("m", "b", "x"), commit("x", "a"), commit("b", "a"), commit("a")], { ...tips, head: "m" });
  assert.equal(rows[0]!.kind, "head");
  assert.deepEqual(rows[0]!.lines, [[0, 0, "bottom", 0], [0, 1, "bottom", 3]]);
  assert.deepEqual([rows[1]!.column, rows[1]!.color], [1, 3]);
  assert.deepEqual(rows[2]!.lines, [[0, 0, "top", 0], [1, 1, "through", 3], [0, 0, "bottom", 0]]);
  assert.deepEqual(rows[3]!.lines, [[0, 0, "top", 0], [1, 0, "top", 3]]);
});

test("uma trilha que acaba puxa as da direita, e a linha de baixo começa onde a de cima terminou", () => {
  const rows = layout([commit("p"), commit("m", "b", "x"), commit("s", "b"), commit("x"), commit("b")], tips);
  for (let i = 1; i < rows.length; i++) {
    const starts = rows[i]!.lines.filter(([, , part]) => part !== "bottom").map(([from, , , color]) => [from, color]);
    assert.deepEqual(starts, rows[i - 1]!.below.map((color, column) => [column, color]), `linha ${i}`);
  }
});

test("a branch atual, a remota dela e a principal têm cor própria", () => {
  const withRef = (c: Commit, name: string, kind: "branch" | "remote"): Commit => ({ ...c, refs: [{ name, kind }] });
  const rows = layout([
    withRef(commit("c", "b"), "tela", "branch"), withRef(commit("d", "a"), "origin/develop", "remote"),
    withRef(commit("b", "a"), "origin/tela", "remote"), commit("a"),
  ], { head: "c", branch: "tela", upstream: "origin/tela", base: "origin/develop" });
  assert.deepEqual(rows.map((row) => row.color), [0, 2, 1, 1]);
});

test("sem mudança nas branches, o grafo não é relido", async () => {
  const { ctx, calls } = daemon(() => ({ status: 200, body: { tips: "t1", commits: null } }));
  assert.deepEqual(await invoke(new GitView(temp()), ctx, "graph", { project: PROJECT, all: false, limit: 100, known: "t1" }), { git: true, same: true });
  assert.deepEqual(calls, [`/api/projects/${PROJECT}/history {"query":{"all":false,"limit":100,"known":"t1"}}`]);
});

test("o grafo junta a distância da remota e para no limite de commits", async () => {
  const { ctx } = daemon((path) => ({ status: 200, body: path.endsWith("/git") ? { ahead: 2, behind: 1 }
    : { tips: "t", head: "a", branch: "main", upstream: "origin/main", base: null, more: true, commits: [commit("a")] } }));
  const graph = (limit: number) => invoke(new GitView(temp()), ctx, "graph", { project: PROJECT, all: true, limit });
  const got = await graph(100);
  assert.deepEqual([got.ahead, got.behind, got.more, got.commits[0].kind], [2, 1, true, "head"]);
  assert.equal((await graph(9999)).more, false);
});

test("fora do git avisa, e um id que não é hash nem sai do plugin", async () => {
  const { ctx, calls } = daemon(() => ({ status: 200, body: null }));
  const view = new GitView(temp());
  assert.deepEqual(await invoke(view, ctx, "graph", { project: PROJECT, all: false, limit: 10 }), { git: false });
  calls.length = 0;
  assert.match((await invoke(view, ctx, "commit", { project: PROJECT, id: "../../health" })).error, /inválido/);
  assert.match((await invoke(view, ctx, "status", { project: "../x" })).error, /inválido/);
  assert.deepEqual(calls, []);
});

test("guarda as preferências da tela", async () => {
  const dir = temp();
  const { ctx } = daemon(() => ({ status: 403, body: {} }));
  await invoke(new GitView(dir), ctx, "save_view", { fixed: PROJECT, all: true, closed: ["changes", "outra"] });
  assert.deepEqual(await invoke(new GitView(dir), ctx, "state"), { projects: [], view: { fixed: PROJECT, all: true, closed: ["changes"] }, refresh: 5 });
  assert.deepEqual([refreshSecs({ refresh_secs: "0" }), refreshSecs({ refresh_secs: "15" }), refreshSecs({})], [0, 15, 5]);
});

test("o script da tela compila", () => {
  const html = readFileSync(new URL("../ui/git.html", import.meta.url), "utf8");
  assert.doesNotThrow(() => new Script(html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"))));
});

test("com milhares de arquivos mudados, a resposta cabe numa linha do protocolo e diz que foi cortada", async () => {
  const files = Array.from({ length: 30_000 }, (_, i) => ({ path: `src/uma/pasta/qualquer/arquivo-${i}.ts`, status: "modified" }));
  const api = async () => ({ status: 200, body: { git: true, truncated: false, files } });
  const ctx = { config: {}, api, get: api } as unknown as Context;
  const result = await new GitView(temp()).invoke(ctx, "status", { project: PROJECT });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1024 * 1024);
  const status = JSON.parse(result.content[0]!.text as string);
  assert.ok(status.truncated && status.files.length > 5_000 && status.files.length < files.length);
});
