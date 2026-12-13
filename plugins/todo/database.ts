import { DatabaseSync } from "node:sqlite";

export const priorities = { high: "Alta", normal: "Normal", low: "Baixa" };
export const views = {
  today: "Hoje", next: "Próximos", late: "Atrasados",
  all: "Todos", pending: "Pendentes", done: "Concluídos",
};
export type View = keyof typeof views;
export type Priority = keyof typeof priorities;
export type Filter = { view: View; query: string; page: number };
export type Values = Record<string, string>;
export type Todo = {
  id: number; title: string; description: string; priority: Priority;
  due: string; tags: string; category: string; done: number; task: string;
};

export function day(date: Date, offset = 0) {
  const local = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
  return [local.getFullYear(), local.getMonth() + 1, local.getDate()]
    .map((n) => String(n).padStart(2, "0")).join("-");
}

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export class Invalid extends Error {}

function validate(values: Values) {
  const title = values.title?.trim();
  const { priority, due = "", description = "", category = "", tags = "" } = values;
  if (!title || /\p{Cc}/u.test(title) || Buffer.byteLength(title) > 128)
    throw new Invalid("Informe um título de até 128 bytes, sem quebras de linha.");
  if (!Object.hasOwn(priorities, priority)) throw new Invalid("Selecione uma prioridade.");
  if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || due.startsWith("0000") ||
    day(new Date(due + "T12:00:00")) !== due)) throw new Invalid("Confira a data de vencimento.");
  if (description.length > 1024 || Buffer.byteLength(category) > 100 || Buffer.byteLength(tags) > 300)
    throw new Invalid("Limites de 1024 caracteres na descrição, 100 bytes na categoria e 300 bytes nas tags.");
  const labels = [...new Set(tags.split(",").map((s) => s.trim().replace(/^#/, "")).filter(Boolean))].join(", ");
  if (Buffer.byteLength(labels) > 300) throw new Invalid("Reduza a quantidade de tags.");
  return [title, description.trim(), priority, due, category.trim(), labels];
}

const conditions: Record<View, string> = {
  today: "due = ?", next: "due > ?", late: "due != '' AND due < ? AND done = 0",
  pending: "done = 0", done: "done = 1", all: "1",
};
export const pageSize = 20;

export class Agenda {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS todo (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL, description TEXT NOT NULL,
        priority TEXT NOT NULL CHECK (priority IN ('high','normal','low')),
        due TEXT NOT NULL, category TEXT NOT NULL, tags TEXT NOT NULL,
        task TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS todo_due ON todo(due, done);
    `);
    this.db.function("normalize", (s) => normalize(String(s)));
  }

  close() { this.db.close(); }

  get(id: number) {
    const row = this.db.prepare("SELECT * FROM todo WHERE id=?").get(id);
    if (!row) throw new Invalid("Este TODO não existe mais.");
    return row as Todo;
  }

  save(values: Values, id?: number, task = "") {
    const fields = validate(values);
    if (id !== undefined) {
      this.db.prepare("UPDATE todo SET title=?, description=?, priority=?, due=?, category=?, tags=? WHERE id=?")
        .run(...fields, id);
      return this.get(id);
    }
    const result = this.db.prepare("INSERT INTO todo(title,description,priority,due,category,tags,task) VALUES(?,?,?,?,?,?,?)")
      .run(...fields, task);
    return this.get(Number(result.lastInsertRowid));
  }

  check(id: number, checked: boolean) {
    this.db.prepare("UPDATE todo SET done=? WHERE id=?").run(Number(checked), id);
  }

  postpone(id: number, today: Date) {
    this.db.prepare("UPDATE todo SET due=?, done=0 WHERE id=?").run(day(today, 1), id);
  }

  remove(id: number) {
    this.db.prepare("DELETE FROM todo WHERE id=?").run(id);
  }

  stats(today: string) {
    return this.db.prepare(`SELECT count(*) FILTER (WHERE done=0) AS pending,
      count(*) FILTER (WHERE due=?) AS total,
      count(*) FILTER (WHERE due=? AND done=1) AS finished
      FROM todo`).get(today, today) as { pending: number; total: number; finished: number };
  }

  list(filter: Filter, today: string, completed: boolean) {
    const { view, query } = filter;
    let where = conditions[view];
    const args = where.includes("?") ? [today] : [];
    if (!completed && view !== "done") where += " AND done=0";
    if (query) {
      where += " AND instr(normalize(title || ' ' || description || ' ' || tags || ' ' || category || ' ' || task), ?) > 0";
      args.push(normalize(query));
    }
    const total = Number(this.db.prepare("SELECT count(*) AS n FROM todo WHERE " + where).get(...args)?.n);
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages - 1, filter.page);
    const rows = this.db.prepare(`SELECT * FROM todo WHERE ${where}
      ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
      done, due='', due, id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, page * pageSize) as Todo[];
    return { rows, page, pages, total };
  }
}
