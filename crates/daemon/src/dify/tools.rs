//! As ferramentas MCP do Dify (`av_core::orchestration::DIFY_TOOLS`): `dify_apps`, `dify_run` e `dify_propose_import`.
//!
//! # Regras
//!
//! - **Só existem com o Dify configurado** (ligado e com endereço): quem monta o catálogo (`mcp.rs`) só acrescenta
//!   esta fonte nesse caso, e a configuração é relida a cada catálogo.
//! - **Nunca expõem chave.** As respostas trazem ids, nomes, entradas, saídas e se o app tem chave (`has_key`), nunca
//!   o valor nem o nome no cofre.
//! - `dify_run` fica de fora da tarefa só leitura (o app do Dify pode agir fora daqui). O prazo é
//!   [`DIFY_RUN_DEFAULT_SECS`], até [`DIFY_RUN_MAX_SECS`]; as entradas são um objeto de até [`MAX_INPUT_BYTES`].
//! - `dify_propose_import` só vale numa tarefa (abre uma pendência em nome dela, `proposal.rs`); fora do terminal.
//! - As saídas são texto de fora: passam pelo filtro de segredos (`av_core::redaction::redact`) e são cortadas em
//!   [`MAX_OUTPUT_CHARS`].

use std::sync::Arc;
use std::time::Duration;

use av_core::orchestration::{DIFY_EXECUTE, DIFY_INSTRUCTIONS, DIFY_TASK_ONLY, DIFY_RUN_DEFAULT_SECS, DIFY_RUN_MAX_SECS, DIFY_TOOLS, input_schema};
use futures_util::future::BoxFuture;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::Dify;
use super::client::RunOutcome;
use crate::tool_sources::{SourceCatalog, ToolSource, text_result};

/// Maior objeto de entradas de `dify_run`, serializado.
pub(crate) const MAX_INPUT_BYTES: usize = 256 << 10;
/// Maior resposta de `dify_run`, em caracteres.
pub(crate) const MAX_OUTPUT_CHARS: usize = 30_000;

/// A fonte das ferramentas do Dify de uma tarefa ou sessão do terminal.
pub(crate) struct DifySource {
    pub dify: Arc<Dify>,
    /// Por que `dify_run` fica de fora; `None`: vale.
    pub run_off: Option<&'static str>,
    /// A tarefa que chama; `None` na sessão do terminal, que não abre pendência.
    pub task: Option<Uuid>,
}

impl ToolSource for DifySource {
    fn id(&self) -> String {
        "dify".into()
    }

    fn trusted(&self) -> bool {
        true
    }

    fn catalog(&self) -> BoxFuture<'_, Result<SourceCatalog, String>> {
        Box::pin(async {
            let mut catalog = SourceCatalog { instructions: Some(DIFY_INSTRUCTIONS.to_owned()), ..Default::default() };
            for tool in DIFY_TOOLS {
                let off = match self.task {
                    None if DIFY_TASK_ONLY.contains(&tool.name) => Some("a proposta abre uma pendência, que só uma tarefa pede"),
                    _ => self.run_off.filter(|_| DIFY_EXECUTE.contains(&tool.name)),
                };
                match off {
                    Some(reason) => catalog.skipped.push((tool.name.to_owned(), reason.to_owned())),
                    None => catalog.tools.push(json!({ "name": tool.name, "description": tool.doc, "inputSchema": input_schema(tool) })),
                }
            }
            Ok(catalog)
        })
    }

    fn call<'a>(&'a self, tool: &'a str, arguments: &'a Value) -> BoxFuture<'a, Result<Value, String>> {
        Box::pin(async move {
            Ok(match self.answer(tool, arguments).await {
                Ok(text) => text_result(text, false),
                Err(text) => text_result(text, true),
            })
        })
    }
}

impl DifySource {
    async fn answer(&self, tool: &str, args: &Value) -> Result<String, String> {
        let app = args["app"].as_str().map(str::trim).filter(|a| !a.is_empty());
        match tool {
            "dify_apps" => {
                let value = match app {
                    Some(app) => serde_json::to_value(self.dify.app(app).await.map_err(|e| e.to_string())?),
                    None => serde_json::to_value(self.dify.apps().await.map_err(|e| e.to_string())?),
                };
                Ok(pretty(&value.map_err(|e| e.to_string())?))
            }
            "dify_run" => {
                if let Some(reason) = self.run_off {
                    return Err(format!("dify_run não vale aqui: {reason}"));
                }
                let app = app.ok_or("o argumento `app` é obrigatório")?;
                let inputs = run_inputs(&args["inputs"])?;
                let secs = args["timeout_seconds"].as_f64().filter(|s| *s >= 1.0).map_or(DIFY_RUN_DEFAULT_SECS, |s| s as u64);
                let deadline = Duration::from_secs(secs.min(DIFY_RUN_MAX_SECS));
                let outcome = self.dify.run(app, &inputs, deadline, |_| {}).await.map_err(|e| e.to_string())?;
                Ok(run_text(&outcome))
            }
            "dify_propose_import" => {
                let task = self.task.ok_or("a proposta abre uma pendência, que só uma tarefa pede")?;
                let dsl = args["dsl"].as_str().filter(|d| !d.trim().is_empty()).ok_or("o argumento `dsl` é obrigatório")?;
                let reason = args["reason"].as_str().map(str::trim).filter(|r| !r.is_empty());
                let proposal = self.dify.propose(task, dsl, reason).await.map_err(|e| e.to_string())?;
                let mut value = serde_json::to_value(&proposal).map_err(|e| e.to_string())?;
                value["pending"] = format!("#{}", proposal.pending).into();
                value["next"] = "Nada foi importado. Cite o número na conversa: o usuário responde na tela Decisões, e só a                     resposta A importa. O resultado fica na pendência (`pending_status`)."
                    .into();
                Ok(pretty(&value))
            }
            other => Err(format!("ferramenta desconhecida: {other}")),
        }
    }
}

/// As entradas de `dify_run`: um objeto (ou nada), até [`MAX_INPUT_BYTES`].
pub(crate) fn run_inputs(value: &Value) -> Result<Map<String, Value>, String> {
    let inputs = match value {
        Value::Null => Map::new(),
        Value::Object(map) => map.clone(),
        _ => return Err("`inputs` precisa ser um objeto {variável: valor}".into()),
    };
    if serde_json::to_vec(&inputs).map_or(usize::MAX, |b| b.len()) > MAX_INPUT_BYTES {
        return Err(format!("as entradas passam de {} KiB", MAX_INPUT_BYTES >> 10));
    }
    Ok(inputs)
}

/// O resultado de uma execução para o agent: filtrado e com teto.
pub(crate) fn run_text(outcome: &RunOutcome) -> String {
    let value = json!({
        "status": outcome.status,
        "outputs": outcome.outputs,
        "run_id": outcome.run_id,
        "version": outcome.workflow_id,
        "elapsed_secs": outcome.elapsed_secs,
        "total_tokens": outcome.total_tokens,
        "nodes": outcome.nodes.iter().map(|n| n.title.clone().unwrap_or_else(|| n.node_id.clone())).collect::<Vec<_>>(),
    });
    let text = av_core::redaction::redact(&pretty(&value));
    if text.chars().count() <= MAX_OUTPUT_CHARS {
        return text;
    }
    let mut cut: String = text.chars().take(MAX_OUTPUT_CHARS).collect();
    cut.push_str("\n[saída cortada: passou do limite de caracteres]");
    cut
}

/// O resultado de uma execução para a tela («Testar o app»): o mesmo de [`run_text`], em JSON. Cada texto das saídas
/// passa pelo filtro de segredos; acima de [`MAX_OUTPUT_CHARS`], as saídas viram o texto cortado e `truncated`.
pub(crate) fn run_view(outcome: &RunOutcome) -> Value {
    let mut outputs = Value::Object(outcome.outputs.clone());
    redact_strings(&mut outputs);
    let text = pretty(&outputs);
    let truncated = text.chars().count() > MAX_OUTPUT_CHARS;
    if truncated {
        outputs = Value::String(text.chars().take(MAX_OUTPUT_CHARS).collect());
    }
    json!({
        "status": outcome.status,
        "outputs": outputs,
        "truncated": truncated,
        "run_id": outcome.run_id,
        "version": outcome.workflow_id,
        "elapsed_secs": outcome.elapsed_secs,
        "total_tokens": outcome.total_tokens,
        "nodes": outcome.nodes.iter().map(|n| n.title.clone().unwrap_or_else(|| n.node_id.clone())).collect::<Vec<_>>(),
    })
}

fn redact_strings(value: &mut Value) {
    match value {
        Value::String(text) => *text = av_core::redaction::redact(text),
        Value::Array(items) => items.iter_mut().for_each(redact_strings),
        Value::Object(map) => map.values_mut().for_each(redact_strings),
        _ => {}
    }
}

fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
}

#[cfg(test)]
mod tests {
    use super::super::fake::{self, RunMode};
    use super::*;

    fn source(run_off: Option<&'static str>, dify: Arc<Dify>) -> DifySource {
        DifySource { dify, run_off, task: None }
    }

    #[tokio::test]
    async fn dify_run_pela_ferramenta_contra_o_falso() {
        let server = fake::start().await;
        let tools = source(None, fake::dify(&fake::config(&server.url), fake::secrets(), None));
        let names: Vec<String> = tools.catalog().await.unwrap().tools.iter().map(|t| t["name"].as_str().unwrap().to_owned()).collect();
        assert_eq!(names, ["dify_apps", "dify_run"], "o terminal não recebe a proposta");

        let result = tools.call("dify_run", &json!({ "app": "app-1", "inputs": { "texto": "abc" } })).await.unwrap();
        assert_eq!(result["isError"], false, "{result}");
        let text = result["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("\"resumo\": \"ABC\"") && text.contains("\"version\": \"wf-1\""), "{text}");
        assert!(!text.contains(fake::KEY));

        *server.state.run_mode.lock().unwrap() = RunMode::Http400;
        let result = tools.call("dify_run", &json!({ "app": "app-1" })).await.unwrap();
        assert_eq!(result["isError"], true);
        assert!(result["content"][0]["text"].as_str().unwrap().contains("texto is required"));

        let result = tools.call("dify_run", &json!({ "app": "app-1", "inputs": "texto" })).await.unwrap();
        assert_eq!(result["isError"], true, "entradas fora de objeto");

        let result = tools.call("dify_apps", &json!({ "app": "app-1" })).await.unwrap();
        let text = result["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("\"variable\": \"texto\"") && !text.contains(fake::KEY) && !text.contains("api-key"), "{text}");
    }

    #[tokio::test]
    async fn dify_tarefa_so_leitura_nao_recebe_dify_run() {
        let server = fake::start().await;
        let tools = source(Some("a tarefa só lê"), fake::dify(&fake::config(&server.url), fake::secrets(), None));
        let catalog = tools.catalog().await.unwrap();
        assert_eq!(catalog.tools.len(), 1);
        assert_eq!(catalog.skipped[0], ("dify_run".to_owned(), "a tarefa só lê".to_owned()));
        let result = tools.call("dify_run", &json!({ "app": "app-1" })).await.unwrap();
        assert_eq!(result["isError"], true);
        assert!(server.state.runs.lock().unwrap().is_empty());
    }
}
