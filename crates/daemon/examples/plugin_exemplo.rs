//! Plugin de exemplo do agent-vision: o mínimo de um plugin de verdade, escrito sobre o SDK em Rust
//! (`crates/plugin-sdk`), usado nos testes do hospedeiro e citado em `docs/referencia/plugins.md`.
//!
//! - O SDK fala o JSON-RPC na entrada e na saída padrão e atende cada pedido na própria thread: o `tools/call`
//!   de `contar_tarefas` faz um pedido `api` e espera a resposta enquanto outros pedidos chegam.
//! - `initialize`: responde o que implementa (a configuração fica no `Context`).
//! - `changes`: registra cada mudança no log e confirma (ou recusa, com a configuração `recusar_mudancas`,
//!   para testar o cursor).
//! - `tools/list` e `tools/call`: `eco` (devolve o texto) e `contar_tarefas` (chama `GET /api/tasks/counts`
//!   pela ponte, que pede o escopo `tasks:read`).
//! - `work_items/*`: uma fonte de work items em memória (`EX-1` e `EX-2`), com busca pelo título,
//!   comentários e os estados `todo`, `doing` e `done`. A descrição cita o projeto pedido: a fonte vale para
//!   todo projeto cadastrado, e o plugin decide o que devolver para cada um.
//! - `config_changed` e `shutdown`.
//!
//! Compile com `cargo build -p av-daemon --example plugin_exemplo` (o `cargo test` também compila) e
//! copie `target/debug/examples/plugin_exemplo` para `bin/plugin` na pasta do plugin, ao lado de
//! `plugin.toml` e `settings.schema.json` (em `crates/daemon/examples/plugin-exemplo/`). Só depende das
//! bibliotecas do sistema, que o sandbox monta.

use std::sync::Mutex;

use av_plugin_sdk::{
    Changes, Comment, Context, Error, Init, Plugin, Project, State, Tool, ToolList, ToolResult, WorkItem, codes,
};
use serde_json::{Map, Value, json};

/// Estados da fonte de exemplo: `(id, rótulo)`.
const STATES: [(&str, &str); 3] = [("todo", "A fazer"), ("doing", "Fazendo"), ("done", "Feito")];

struct Exemplo {
    /// Os work items de exemplo (mudam com `work_items/comment` e `work_items/set_state`).
    items: Mutex<Vec<WorkItem>>,
}

fn sample_items() -> Vec<WorkItem> {
    ["Primeiro item de exemplo", "Segundo item de exemplo"]
        .iter()
        .enumerate()
        .map(|(i, title)| {
            let id = format!("EX-{}", i + 1);
            WorkItem {
                kind: Some("Tarefa".into()),
                state: Some("todo".into()),
                url: Some(format!("https://exemplo.invalid/itens/{id}")),
                labels: vec!["exemplo".into()],
                updated_at: Some("2026-11-28T12:00:00Z".into()),
                ..WorkItem::new(id, *title)
            }
        })
        .collect()
}

fn not_found() -> Error {
    Error::with_code(codes::INVALID_PARAMS, "item não encontrado")
}

impl Plugin for Exemplo {
    fn initialize(&self, ctx: &Context, init: Init) -> Result<Map<String, Value>, Error> {
        ctx.info(format!("iniciado: {:?} {:?}", init.plugin.id, init.plugin.version));
        let info = json!({ "name": "plugin-exemplo", "implements": ["changes", "tools", "work_items", "config_changed", "shutdown"] });
        Ok(info.as_object().cloned().unwrap_or_default())
    }

    fn changes(&self, ctx: &Context, changes: Changes) -> Result<(), Error> {
        if ctx.config().get("recusar_mudancas") == Some(&json!(true)) {
            return Err(Error::new("recusando as mudanças (recusar_mudancas)"));
        }
        if changes.reset {
            ctx.warn("o feed perdeu mudanças (reset): relendo as listas");
        }
        for change in &changes.changes {
            ctx.info(format!(
                "mudança {}: tarefa {} {} {} -> {}",
                change.seq,
                change.task_id,
                change.kind,
                change.from_status.as_deref().unwrap_or("-"),
                change.to_status.as_deref().unwrap_or("-"),
            ));
        }
        Ok(())
    }

    fn tools(&self, _ctx: &Context) -> Result<ToolList, Error> {
        Ok(ToolList::new(vec![
            Tool::new(
                "eco",
                "Devolve o texto recebido.",
                json!({ "type": "object", "properties": { "texto": { "type": "string" } }, "required": ["texto"] }),
            ),
            Tool::new("contar_tarefas", "Conta as tarefas do agent-vision por estado.", json!({ "type": "object", "properties": {} })),
        ])
        .with_instructions("Ferramentas de exemplo: eco e contar_tarefas."))
    }

    fn call_tool(&self, ctx: &Context, name: &str, arguments: Value) -> Result<ToolResult, Error> {
        match name {
            "eco" => Ok(ToolResult::text(arguments["texto"].as_str().unwrap_or_default())),
            "contar_tarefas" => {
                let reply = ctx.get("/api/tasks/counts")?;
                Ok(ToolResult::text(format!("status {}: {}", reply.status, reply.body)))
            }
            _ => Ok(ToolResult::error("ferramenta desconhecida")),
        }
    }

    fn list_work_items(&self, _ctx: &Context, _project: &Project, query: Option<&str>) -> Result<Vec<WorkItem>, Error> {
        let query = query.unwrap_or_default().to_lowercase();
        let items = self.items.lock().unwrap();
        Ok(items.iter().filter(|i| i.title.to_lowercase().contains(&query)).cloned().collect())
    }

    fn get_work_item(&self, _ctx: &Context, project: &Project, id: &str) -> Result<Option<WorkItem>, Error> {
        let items = self.items.lock().unwrap();
        Ok(items.iter().find(|i| i.id == id).map(|item| WorkItem {
            body: Some(format!("Item de exemplo do projeto {}.", project.name)),
            ..item.clone()
        }))
    }

    fn comment_work_item(&self, _ctx: &Context, _project: &Project, id: &str, body: &str) -> Result<(), Error> {
        let mut items = self.items.lock().unwrap();
        let item = items.iter_mut().find(|i| i.id == id).ok_or_else(not_found)?;
        item.comments.push(Comment { author: Some("exemplo".into()), created_at: None, body: body.into() });
        Ok(())
    }

    fn work_item_states(&self, _ctx: &Context, _project: &Project, id: &str) -> Result<Vec<State>, Error> {
        let items = self.items.lock().unwrap();
        let item = items.iter().find(|i| i.id == id).ok_or_else(not_found)?;
        Ok(STATES
            .iter()
            .map(|(state, label)| State { id: (*state).into(), label: (*label).into(), current: item.state.as_deref() == Some(*state) })
            .collect())
    }

    fn set_work_item_state(&self, _ctx: &Context, _project: &Project, id: &str, state: &str) -> Result<(), Error> {
        if !STATES.iter().any(|(known, _)| *known == state) {
            return Err(Error::invalid_params(format!("estado desconhecido: {state}")));
        }
        let mut items = self.items.lock().unwrap();
        let item = items.iter_mut().find(|i| i.id == id).ok_or_else(not_found)?;
        item.state = Some(state.into());
        Ok(())
    }

    fn config_changed(&self, ctx: &Context, _config: &Map<String, Value>) {
        ctx.info("configuração alterada");
    }

    fn shutdown(&self, ctx: &Context) {
        ctx.info("encerrando a pedido do daemon");
    }
}

fn main() {
    eprintln!("plugin de exemplo no ar (AV_PLUGIN_ID={})", std::env::var("AV_PLUGIN_ID").unwrap_or_default());
    if let Err(e) = av_plugin_sdk::run(Exemplo { items: Mutex::new(sample_items()) }) {
        eprintln!("plugin de exemplo: {e}");
        std::process::exit(1);
    }
}
