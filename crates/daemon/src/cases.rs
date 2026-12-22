//! Os chamados e o ai-memory (ADR 0059): o core monta os textos (`av_core::cases`), e aqui eles vão e vêm pela CLI.
//!
//! - **Uma página por chamado**, reescrita a cada mudança de etapa e a cada resposta de uma conversa dele. O conteúdo
//!   é montado por código, sem chamar modelo, e passa pelo filtro de segredos.
//! - **Projeto sempre explícito** ([`MemoryScope`], da configuração dos chamados): a pasta deles não costuma ser um
//!   repositório, e sem o nome o servidor gravaria no último projeto ativo.
//! - **Ao abrir uma conversa**, a busca por trabalhos parecidos entra no contexto dela como histórico.
//! - **Nada aqui impede o trabalho:** com a memória desligada, sem a CLI ou com o servidor parado, a conversa abre e a
//!   etapa muda do mesmo jeito; a falha da gravação fica no chamado (`Case::memory`), para a tela mostrar.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use av_core::cases::CaseView;
use av_core::{BusMessage, Manager, ManagerError, Task};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::ai_memory::{MemoryScope, call_tool_in};
use crate::ai_memory_status;
use crate::routes::blocking;

/// Trabalhos parecidos que a busca traz.
const SIMILAR: usize = 5;

const STEP_DELAY: std::time::Duration = std::time::Duration::from_secs(2);

/// O chamado de uma conversa; só o daemon grava esta `meta`.
pub(crate) fn case_of(task: &Task) -> Option<Uuid> {
    (task.spec.chat && task.parent_id.is_none()).then(|| task.meta.get("case.id")?.parse().ok()).flatten()
}

/// A execução de workflow de que a tarefa é um passo.
fn workflow_of(task: &Task) -> Option<Uuid> {
    task.meta.get("workflow.run")?.parse().ok()
}

/// O projeto da memória para as ferramentas de uma conversa de chamado.
pub(crate) fn task_scope(manager: &Manager, task: &Task) -> Option<MemoryScope> {
    case_of(task)?;
    let (workspace, project) = manager.case_settings().ok()?.memory_scope();
    Some(MemoryScope { workspace, project })
}

/// A CLI e o projeto, quando a memória dos chamados está ligada; `Err` é o motivo para mostrar.
async fn target(manager: &Manager, bin: &Path) -> Result<Option<(PathBuf, MemoryScope)>, String> {
    let (cases, general) =
        blocking(manager, |m| Ok((m.case_settings()?, ai_memory_status::effective(m)))).await.map_err(|e: ManagerError| e.to_string())?;
    if !cases.memory || !general.enabled {
        return Ok(None);
    }
    let Some(bin) = ai_memory_status::resolve_binary(bin) else { return Err("a CLI do ai-memory não foi encontrada".into()) };
    let (workspace, project) = cases.memory_scope();
    Ok(Some((bin, MemoryScope { workspace, project })))
}

/// Os trabalhos parecidos com `title` (menos o próprio chamado), em texto; `None` quando não há ou não deu.
pub(crate) async fn similar(manager: &Manager, bin: &Path, id: Uuid, title: &str) -> Option<String> {
    let (bin, scope) = match target(manager, bin).await {
        Ok(found) => found?,
        Err(e) => {
            tracing::debug!("busca na memória dos chamados: {e}");
            return None;
        }
    };
    // Só palavras: o texto vira uma busca FTS, e aspas ou operadores do título a quebrariam.
    let words: Vec<&str> = title.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() > 3).take(8).collect();
    if words.is_empty() {
        return None;
    }
    let arguments = json!({ "query": words.join(" OR "), "limit": SIMILAR + 1 });
    match call_tool_in(&bin, &std::env::temp_dir(), "memory_query", &arguments, &scope).await {
        Ok(text) => hits(&text, &av_core::cases::memory_path(id)),
        Err(e) => {
            tracing::debug!("busca na memória dos chamados: {e}");
            None
        }
    }
}

/// Título, caminho e trecho de cada achado.
fn hits(text: &str, own: &str) -> Option<String> {
    let value: Value = serde_json::from_str(text).ok()?;
    let list = value.as_array().or_else(|| value["hits"].as_array()).or_else(|| value["results"].as_array())?;
    let lines: Vec<String> = list
        .iter()
        .filter_map(|hit| {
            let path = hit["path"].as_str()?;
            let title = hit["title"].as_str().unwrap_or(path);
            let snippet = hit["snippet"].as_str().unwrap_or_default().replace("<mark>", "").replace("</mark>", "");
            let snippet: String = snippet.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(400).collect();
            (path != own).then(|| format!("- {title} ({path}): {snippet}"))
        })
        .take(SIMILAR)
        .collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// Grava a página do chamado e guarda nele se deu certo. `None`: a memória está desligada.
pub(crate) async fn remember(manager: &Manager, bin: &Path, id: Uuid) -> Result<Option<CaseView>, ManagerError> {
    let error = match target(manager, bin).await {
        Ok(None) => return Ok(None),
        Err(e) => Some(e),
        Ok(Some((bin, scope))) => {
            let (path, body) = blocking(manager, move |m| m.case_memory_page(id)).await?;
            let arguments = json!({ "path": path, "body": body, "kind": "case", "tier": "semantic", "tags": ["case"] });
            call_tool_in(&bin, &std::env::temp_dir(), "memory_write_page", &arguments, &scope).await.err()
        }
    };
    if let Some(e) = &error {
        tracing::warn!(case = %id, "memória do chamado: {e}");
    }
    blocking(manager, move |m| m.set_case_memory(id, error)).await.map(Some)
}

/// Segue o barramento e reescreve a página quando termina um turno de conversa, ou um passo de workflow, do chamado.
pub(crate) fn spawn(manager: Manager, bin: PathBuf) -> JoinHandle<()> {
    let mut bus = manager.subscribe();
    tokio::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        // O fim de turno já gravado por tarefa: anotar ou renomear a conversa não reescreve a página.
        let mut seen: HashMap<Uuid, Option<DateTime<Utc>>> = HashMap::new();
        loop {
            match bus.recv().await {
                Ok(BusMessage::TaskUpdated(task)) => {
                    if !task.status.is_idle() || task.summary.is_none() || !(case_of(&task).is_some() || workflow_of(&task).is_some()) {
                        continue;
                    }
                    if seen.insert(task.id, task.finished_at) == Some(task.finished_at) {
                        continue;
                    }
                    let id = match workflow_of(&task) {
                        None => case_of(&task),
                        Some(run) => {
                            // A saída do passo é gravada na execução logo depois deste aviso.
                            tokio::time::sleep(STEP_DELAY).await;
                            blocking(&manager, move |m| m.case_of_workflow(run)).await.ok().flatten()
                        }
                    };
                    let Some(id) = id else { continue };
                    if let Err(e) = remember(&manager, &bin, id).await {
                        tracing::debug!(case = %id, "memória do chamado: {e}");
                    }
                }
                Ok(_) | Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => break,
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use av_core::Store;
    use av_core::cases::CaseSettings;

    #[test]
    fn achados_viram_texto_sem_o_proprio_chamado() {
        let text = json!({ "hits": [
            { "path": "cases/eu.md", "title": "eu", "snippet": "x" },
            { "path": "cases/outro.md", "title": "Outro", "snippet": "causa\n  era timeout" },
        ] })
        .to_string();
        assert_eq!(hits(&text, "cases/eu.md").unwrap(), "- Outro (cases/outro.md): causa era timeout");
        assert_eq!(hits("[]", "x"), None);
        assert_eq!(hits("erro", "x"), None);
    }

    #[tokio::test]
    async fn grava_no_projeto_dos_chamados_e_guarda_a_falha() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("log");
        let script = format!("echo \"$@\" >> '{}'\necho '{{}}'\n", av_fake_cli::sh_path(&log));
        av_fake_cli::sh(&dir.path().join("ai-memory"), &script);
        let bin = av_fake_cli::program(&dir.path().join("ai-memory"));
        let m = Manager::new(Store::in_memory().unwrap()).unwrap();
        m.set_case_settings(CaseSettings { memory_project: "time/casos".into(), ..CaseSettings::default() }).unwrap();
        let case = m.create_case(serde_json::from_value(json!({ "title": "PoC de cache", "kind": "poc" })).unwrap()).unwrap();
        let saved = remember(&m, &bin, case.case.id).await.unwrap().unwrap();
        assert_eq!(saved.case.memory.unwrap().error, None);
        let sent = std::fs::read_to_string(&log).unwrap();
        for part in ["memory_write_page", "\"workspace\":\"time\"", "\"project\":\"casos\"", "PoC de cache"] {
            assert!(sent.contains(part), "{part}: {sent}");
        }
        // Sem a CLI, o motivo fica no chamado, e nada quebra.
        let saved = remember(&m, &dir.path().join("sumiu"), case.case.id).await.unwrap().unwrap();
        assert!(saved.case.memory.unwrap().error.is_some());
        let off = CaseSettings { memory: false, ..m.case_settings().unwrap() };
        m.set_case_settings(off).unwrap();
        assert!(remember(&m, &bin, case.case.id).await.unwrap().is_none());
    }
}
