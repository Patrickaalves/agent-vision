import { DatabaseSync } from "node:sqlite";

export const priorities = { high: "Alta", normal: "Normal", low: "Baixa" };
export const views = {
  today: "Hoje", next: "Próximos", late: "Atrasados",
  all: "Todos", pending: "Pendentes", done: "Concluídos",
};
export type View = keyof typeof views;
export type Priority = keyof typeof priorities;
export type Filter = { view: View; query: string; page: number; scope?: { project: string; task: string; linked: boolean } };
export type Values = Record<string, string>;
export type Todo = {
  id: number; title: string; description: string; priority: Priority;
  clock: string; project: string; parent: number | null;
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

export function reference(id: string) {
  if (id && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw new Invalid("Referência inválida.");
  return id;
}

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
  const clock = values.clock ?? "";
  if (clock && (!due || !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock))) throw new Invalid("Informe a data e um horário válido.");
  return [title, description.trim(), priority, due, category.trim(), labels, clock, reference(values.project ?? "")];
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
    if (this.db.prepare("PRAGMA user_version").get()?.user_version === 0) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE todo ADD COLUMN clock TEXT NOT NULL DEFAULT '';
        ALTER TABLE todo ADD COLUMN project TEXT NOT NULL DEFAULT '';
        ALTER TABLE todo ADD COLUMN parent INTEGER REFERENCES todo(id) ON DELETE CASCADE;
        ALTER TABLE todo ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE todo ADD COLUMN last_event INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX todo_parent ON todo(parent);
        CREATE INDEX todo_task ON todo(task);
        PRAGMA user_version = 2;
        COMMIT;
      `);
    }
    this.db.exec("PRAGMA foreign_keys=ON; DELETE FROM todo WHERE deleted>0 AND deleted<unixepoch()-86400");
    this.db.function("normalize", (s) => normalize(String(s)));
  }

  close() { this.db.close(); }

  get(id: number) {
    const row = this.db.prepare("SELECT * FROM todo WHERE id=? AND deleted=0 AND (parent IS NULL OR parent IN (SELECT id FROM todo WHERE deleted=0))").get(id);
    if (!row) throw new Invalid("Este TODO não existe mais.");
    return row as Todo;
  }

  save(values: Values, id?: number, task = "", parent: number | null = null) {
    const old = id === undefined ? undefined : this.get(id);
    const fields = validate({ project: old?.project ?? "", clock: old?.clock ?? "", ...values });
    if (parent !== null && this.get(parent).parent !== null) throw new Invalid("Subtarefas aceitam apenas um nível.");
    if (id !== undefined) {
      this.db.prepare("UPDATE todo SET title=?, description=?, priority=?, due=?, category=?, tags=?, clock=?, project=? WHERE id=?")
        .run(...fields, id);
      return this.get(id);
    }
    const result = this.db.prepare("INSERT INTO todo(title,description,priority,due,category,tags,clock,project,task,parent) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(...fields, task, parent);
    return this.get(Number(result.lastInsertRowid));
  }

  children(id: number) {
    return this.db.prepare("SELECT * FROM todo WHERE parent=? AND deleted=0 ORDER BY id").all(id) as Todo[];
  }

  link(id: number, task: string) {
    this.get(id);
    this.db.prepare("UPDATE todo SET task=? WHERE id=?").run(reference(task), id);
  }

  finish(task: string, seq: number) {
    if (task) this.db.prepare("UPDATE todo SET done=1,last_event=? WHERE task=? AND deleted=0 AND last_event<?")
      .run(seq, task, seq);
  }

  check(id: number, checked: boolean) {
    this.get(id);
    this.db.prepare("UPDATE todo SET done=? WHERE id=?").run(Number(checked), id);
  }

  postpone(id: number, today: Date, days = 1) {
    this.db.prepare("UPDATE todo SET due=?, done=0 WHERE id=?").run(day(today, days), id);
  }

  remove(id: number) {
    this.db.prepare("UPDATE todo SET deleted=unixepoch() WHERE id=?").run(id);
  }

  restore(id: number) {
    this.db.prepare("UPDATE todo SET deleted=0 WHERE id=? AND deleted>=unixepoch()-86400").run(id);
    return this.get(id);
  }

  stats(today: string) {
    return this.db.prepare(`SELECT count(*) FILTER (WHERE done=0) AS pending,
      count(*) FILTER (WHERE due=?) AS total,
      count(*) FILTER (WHERE due=? AND done=1) AS finished
      FROM todo WHERE deleted=0 AND parent IS NULL`).get(today, today) as { pending: number; total: number; finished: number };
  }

  private selection(filter: Filter, today: string, completed: boolean, time: string) {
    const { view, query } = filter;
    let where = conditions[view];
    const args = where.includes("?") ? [today] : [];
    if (view === "late" && time) {
      where = "due != '' AND (due < ? OR (due = ? AND clock != '' AND clock < ?)) AND done=0";
      args.push(today, time);
    }
    where = "parent IS NULL AND deleted=0 AND " + where;
    if (!completed && view !== "done") where += " AND done=0";
    if (filter.scope) {
      const { project, task, linked } = filter.scope;
      if (linked) {
        where += " AND task=? AND task!=''";
        args.push(task);
      } else {
        where += " AND (project=? OR (task=? AND task!=''))";
        args.push(project, task);
      }
    }
    if (query) {
      where += " AND instr(normalize(title || ' ' || description || ' ' || tags || ' ' || category || ' ' || task), ?) > 0";
      args.push(normalize(query));
    }
    const total = Number(this.db.prepare("SELECT count(*) AS n FROM todo WHERE " + where).get(...args)?.n);
    return { where, args, total };
  }

  count(filter: Filter, today: string, completed: boolean, time: string) {
    return this.selection(filter, today, completed, time).total;
  }

  list(filter: Filter, today: string, completed: boolean, time = "") {
    const { where, args, total } = this.selection(filter, today, completed, time);
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages - 1, filter.page);
    const rows = this.db.prepare(`SELECT * FROM todo WHERE ${where}
      ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
      done, due='', due, clock='', clock, id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, page * pageSize) as Todo[];
    return { rows, page, pages, total };
  }
}
