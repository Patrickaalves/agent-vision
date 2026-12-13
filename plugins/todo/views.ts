import { createHash } from "node:crypto";
import type { Config } from "./av-plugin-sdk.ts";
import { Agenda, day, Invalid, priorities, views, type Filter, type Todo, type Values, type View } from "./database.ts";

const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([id, label]) => ({ id, label }));
const button = (id: string, label: string) => ({ type: "button", id, label });
const markdown = (text: string) => ({ type: "markdown", text });
const menu = options({ open: "Ver detalhes", edit: "Editar", tomorrow: "Adiar para amanhã", remove: "Excluir" });
const isView = (v: unknown): v is View => typeof v === "string" && Object.hasOwn(views, v);
const dateLabel = (due: string) => due ? due.split("-").reverse().join("/") : "Sem prazo";

function editor(id: string, values: Todo | Values, editing: boolean) {
  return {
    type: "form", id, label: editing ? "Salvar alterações" : "Criar TODO",
    inputs: [
      { id: "title", label: "Título", value: values.title, required: true },
      { id: "description", label: "Descrição em Markdown", value: values.description },
      { id: "priority", label: "Prioridade", kind: "select", required: true, options: options(priorities), value: values.priority },
      { id: "due", label: "Vencimento", kind: "date", value: values.due },
      { id: "category", label: "Categoria", value: values.category },
      { id: "tags", label: "Tags separadas por vírgula", value: values.tags },
    ],
  };
}

function item(row: Todo, today: string) {
  const due = row.due === today ? "Hoje" : dateLabel(row.due);
  const overdue = row.due && row.due < today && !row.done;
  const detail = [overdue ? "Atrasado · " + due : due, row.category, row.tags, row.task && "Tarefa " + row.task.slice(0, 8)];
  return { id: String(row.id), label: row.title, checked: !!row.done, detail: detail.filter(Boolean).join(" · ") };
}

export type Interaction = { id: string; values: Values };
type Request = { id: string; task_id?: string; interaction?: Interaction };
type Block = { type: string; id?: string; label?: string; [key: string]: unknown };

// A janela e a paleta podem mostrar filtros distintos. Só o identificador curto volta nos botões.
const searches = new Map<string, string>();
function remember(query: string) {
  if (!query) return "";
  const key = createHash("sha256").update(query).digest("hex").slice(0, 12);
  searches.set(key, query);
  if (searches.size > 128) searches.delete(searches.keys().next().value!);
  return key;
}

function listing(db: Agenda, filter: Filter, config: Config, today: string, notice = "") {
  const { rows, pages, page, total } = db.list(filter, today, config.completed !== false);
  const { pending, finished, total: daily } = db.stats(today);
  const { view, query } = filter;
  const suffix = [view, page, remember(query)].join("_");
  const progress = daily ? `${finished} de ${daily} concluídos hoje · ${Math.round(finished * 100 / daily)}%` : "Sem vencimentos hoje";
  const blocks: Block[] = [
    button("new_" + suffix, "Novo TODO"),
    { type: "form", id: "filter_" + suffix, label: "Aplicar filtros", inputs: [
      { id: "view", kind: "select", label: "Mostrar", value: view, required: true, options: options(views) },
      { id: "query", label: "Pesquisar", value: query },
    ] },
    markdown(`**${views[view]} · ${total}**` + (pages > 1 ? ` — Página ${page + 1} de ${pages}` : "")),
  ];
  if (!rows.length) blocks.push(markdown(query ? "Nenhum resultado para esta busca." : "Nenhum TODO nesta visão."));
  for (const { id, label } of options(priorities)) {
    const group = rows.filter((row) => row.priority === id);
    if (!group.length) continue;
    blocks.push(markdown("### Prioridade " + label.toLowerCase()), {
      type: "list", id: id + "_" + suffix, items: group.map((row) => item(row, today)), menu,
    });
  }
  if (page) blocks.push(button("prev_" + suffix, "Página anterior"));
  if (page + 1 < pages) blocks.push(button("next_" + suffix, "Próxima página"));
  if (query) blocks.push(button("clear_" + suffix, "Limpar pesquisa"));
  return { text: [notice, progress].filter(Boolean).join("\n"), badge: config.badge === false ? undefined : pending, blocks };
}

export function render(db: Agenda, config: Config, request: Request, now = new Date()): { text: string; blocks: Block[]; badge?: number } {
  const today = day(now);
  const { interaction, task_id: task = "" } = request;
  const [op, tab, page, key, target] = interaction?.id.split("_") ?? [];
  const values = interaction?.values ?? {};
  const initial = request.id === "pending" ? "pending" : isView(config.view) ? config.view : "today";
  const filter: Filter = {
    view: isView(tab) ? tab : initial, query: searches.get(key) ?? "",
    page: /^\d{1,9}$/.test(page) ? Number(page) : 0,
  };
  const list = (notice = "") => listing(db, filter, config, today, notice);
  const suffix = [filter.view, filter.page, remember(filter.query)].join("_");
  const back = button("back_" + suffix, "Voltar à lista");
  const defaults = {
    title: task ? "Revisar tarefa " + task.slice(0, 8) : "",
    due: today, priority: String(config.priority ?? "normal"),
  };
  if (op === "new" || (!interaction && (request.id === "capture" || request.id === "review"))) {
    return { text: task ? "Tarefa vinculada · " + task : "Novo TODO", blocks: [editor("save_" + suffix, defaults, false), back] };
  }
  if (!interaction || op === "back") return list();
  if (op === "filter" && isView(values.view)) {
    return listing(db, { view: values.view, query: values.query?.trim() ?? "", page: 0 }, config, today);
  }
  if (op === "clear" || op === "prev" || op === "next") {
    filter.page = op === "clear" ? 0 : Math.max(0, filter.page + (op === "next" ? 1 : -1));
    if (op === "clear") filter.query = "";
    return list();
  }
  try {
    if (op === "save") {
      const row = db.save(values, target ? Number(target) : undefined, task);
      if (request.id === "capture" || request.id === "review") {
        return { text: "TODO salvo · " + row.title, blocks: [button("new_" + suffix, "Criar outro"), back] };
      }
      return list("TODO salvo · " + row.title);
    }
    if (op === "delete") {
      db.remove(db.get(Number(target)).id);
      return list("TODO excluído.");
    }
    if (!Object.hasOwn(priorities, op) && op !== "edit") return list();
    const row = db.get(Number(target ?? values.item));
    const rowKey = suffix + "_" + row.id;
    if (op === "edit" || values.action === "edit") {
      return { text: "Editar TODO", blocks: [editor("save_" + rowKey, row, true), back] };
    }
    if (values.action === "open") {
      return { text: item(row, today).detail + (row.task ? "\nTarefa · " + row.task : ""), blocks: [
        markdown("## " + row.title + "\n\n" + row.description), button("edit_" + rowKey, "Editar"), back,
      ] };
    }
    if (values.action === "remove") {
      return { text: "Excluir “" + row.title + "”?", blocks: [button("delete_" + rowKey, "Confirmar exclusão"), back] };
    }
    if (values.action === "tomorrow") db.postpone(row.id, now);
    else if (values.checked === "true" || values.checked === "false") db.check(row.id, values.checked === "true");
    return list();
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return { text: error.message, blocks: op === "save" ? [editor(interaction.id, values, !!target), back] : [back] };
  }
}
