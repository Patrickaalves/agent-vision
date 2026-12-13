import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agenda, day, Invalid, type Values, type View } from "../database.ts";
import { render } from "../views.ts";

const now = new Date(2026, 11, 31, 23, 59);
const today = "2026-12-31";
const draft = { title: "Revisar documentação", due: today, priority: "normal" };

function setup(t: TestContext) {
  const db = new Agenda(":memory:");
  t.after(() => db.close());
  const list = (view: View, query = "", completed = true) => db.list({ view, query, page: 0 }, today, completed).rows;
  const act = (id: string, values: Values = {}) => render(db, {}, { id: "agenda", interaction: { id, values } }, now);
  return { db, list, act };
}

test("persiste o vínculo, a edição e a conclusão após reiniciar", () => {
  const dir = mkdtempSync(join(tmpdir(), "av-todo-"));
  const path = join(dir, "todo.db");
  try {
    const db = new Agenda(path);
    const id = db.save(draft, undefined, "tarefa").id;
    db.save({ ...draft, title: "Revisão final" }, id);
    db.check(id, true);
    db.close();
    const reopened = new Agenda(path);
    try {
      assert.equal(reopened.get(id).task, "tarefa");
      assert.equal(reopened.get(id).title, "Revisão final");
      assert.deepEqual({ ...reopened.stats(today) }, { pending: 0, total: 1, finished: 1 });
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true }); }
});

test("usa a data local, separa itens sem data e adia na virada do ano", (t) => {
  const { db, list } = setup(t);
  assert.equal(day(now), today);
  const old = db.save({ ...draft, due: "2026-12-30" });
  const current = db.save(draft);
  db.save({ ...draft, due: "" });
  assert.deepEqual(list("late"), [old]);
  assert.deepEqual(list("today"), [current]);
  assert.equal(list("all").length, 3);
  db.check(old.id, true);
  assert.equal(list("late").length, 0);
  db.postpone(old.id, now);
  assert.equal(list("next")[0].due, "2027-01-01");
  assert.equal(list("pending").length, 3);
  db.check(current.id, true);
  assert.equal(list("today", "", false).length, 0);
  assert.equal(list("done", "", false).length, 1);
  db.check(current.id, false);
  assert.equal(list("done").length, 0);
});

test("ordena por prioridade e pesquisa texto literal sem distinguir caixa e acentos", (t) => {
  const { db, list } = setup(t);
  db.save({ ...draft, priority: "low" });
  db.save({ ...draft, description: "50% pronto", tags: "PR, #PR, CI", category: "Código" });
  db.save({ ...draft, priority: "high" });
  assert.deepEqual(list("all", "DOCUMENTACAO").map((r) => r.priority), ["high", "normal", "low"]);
  assert.equal(list("all", "codigo")[0].tags, "PR, CI");
  assert.equal(list("all", "%").length, 1);
  assert.equal(list("all", "' OR 1=1").length, 0);
});

test("recusa entrada inválida sem alterar o banco", (t) => {
  const { db, list } = setup(t);
  for (const change of [{ title: "  " }, { title: "ã".repeat(65) }, { priority: "constructor" }, { due: "2026-02-29" }]) {
    assert.throws(() => db.save({ ...draft, ...change }), Invalid);
  }
  assert.equal(list("all").length, 0);
});

test("mantém a pesquisa ao editar e só exclui com confirmação", (t) => {
  const { db, list, act } = setup(t);
  const item = String(db.save(draft).id);
  db.save({ ...draft, title: "Outro" });
  const filtered = act("filter_today_0_", { query: "revisar", view: "all" });
  const listId = String(filtered.blocks.find((b) => b.type === "list")?.id);
  const edit = act(listId, { item, action: "edit" });
  const saved = act(String(edit.blocks[0].id), { ...draft, description: "**Importante**" });
  assert.match(JSON.stringify(saved.blocks), /revisar/);
  assert.doesNotMatch(JSON.stringify(saved.blocks), /Outro/);
  assert.match(JSON.stringify(act(listId, { item, action: "open" })), /\*\*Importante\*\*/);
  const confirm = act(listId, { item, action: "remove" });
  assert.equal(list("all").length, 2);
  act(String(confirm.blocks[0].id));
  assert.equal(list("all").length, 1);
});

test("pagina, preserva o progresso global e permite esconder o contador", (t) => {
  const { db, act } = setup(t);
  for (let i = 0; i < 21; i++) db.save({ ...draft, title: "Item " + i });
  db.check(1, true);
  const first = render(db, { badge: false }, { id: "agenda" }, now);
  assert.ok(!("badge" in first) || first.badge === undefined);
  assert.match(first.text, /1 de 21/);
  const next = first.blocks.find((b) => b.label === "Próxima página");
  assert.ok(next);
  const second = act(String(next.id));
  assert.match(JSON.stringify(second.blocks), /Página 2 de 2/);
  assert.ok("badge" in second && second.badge === 20);
});

test("captura pela tarefa só grava após o envio e aplica a prioridade escolhida", (t) => {
  const { db, list } = setup(t);
  const params = { id: "review", task_id: "12345678-1234-1234-1234-123456789abc" };
  const capture = render(db, { priority: "low" }, params, now);
  assert.equal(list("all").length, 0);
  assert.match(JSON.stringify(capture.blocks), /"value":"low"/);
  render(db, {}, { ...params, interaction: { id: String(capture.blocks[0].id), values: draft } }, now);
  assert.equal(list("all")[0].task, params.task_id);
});
