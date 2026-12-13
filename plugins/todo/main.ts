import { join } from "node:path";
import { run, PluginError } from "./av-plugin-sdk.ts";
import { Agenda } from "./database.ts";
import { render, type Interaction } from "./views.ts";

let db: Agenda;
void run({
  initialize(_, init) {
    db = new Agenda(join(init.data_dir, "todo.db"));
    return { name: "My TODO" };
  },
  extension(ctx, method, params) {
    if (method !== "ui/render" && method !== "ui/action") return;
    const id = String(params.id);
    if (!(method === "ui/render" ? id === "agenda" : ["capture", "pending", "review"].includes(id))) {
      throw PluginError.invalidParams("Ação desconhecida.");
    }
    const task = id === "review" ? String(params.task_id ?? "") : "";
    if (id === "review" && !/^[\da-f-]{36}$/i.test(task)) throw PluginError.invalidParams("Tarefa inválida.");
    return render(db, ctx.config, { id, task_id: task, interaction: params.interaction as Interaction | undefined });
  },
  shutdown() { db.close(); },
});
