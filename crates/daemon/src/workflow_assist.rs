//! "Pedir para a IA" dos workflows: `POST /api/workflows/assist` abre um job (decisão 0017) que junta o catálogo desta
//! máquina, pede o YAML a uma CLI e o devolve conferido em `result`
//! (`av_core::workflow_assist::WorkflowProposal`). O pedido e a leitura da resposta são do core.
//!
//! - **Nada é salvo, aprovado nem executado.** O app mostra o rascunho, e o usuário o salva pelo editor.
//! - Quem escreve é o nível de modelo escolhido (forte, sem escolha). A CLI abre só leitura, na pasta do projeto ou numa
//!   pasta vazia, pelo [`crate::agent_cli`].
//! - Com erro de validação, o modelo tenta de novo com a lista deles ([`ATTEMPTS`]); se ainda sobrar, o rascunho sai
//!   assim mesmo, e o editor mostra os problemas.
//! - O que não dá para ler do catálogo (Dify fora do ar, cofre trancado) fica de fora, sem impedir o resto.
//! - Só o token mestre (sem linha em `scopes.rs`): lê o projeto e cada pedido custa.

use std::time::Duration;

use av_core::ManagerError;
use av_core::jobs::JobSpec;
use av_core::levels::ModelLevel;
use av_core::workflow_assist::{self as assist, Catalog, Item, Request};
use axum::Json;
use axum::extract::State;
use axum::response::Response;
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::AppState;
use crate::routes::{blocking, manager_error, respond};

const JOB: &str = "workflows.assist";
const TIMEOUT: Duration = Duration::from_secs(600);
/// O catálogo não espera o Dify mais que isto.
const DIFY_TIMEOUT: Duration = Duration::from_secs(8);
const ATTEMPTS: usize = 3;
const MAX_MODELS: usize = 40;

pub(crate) fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/api/workflows/assist", post(start))
        .route("/api/model-levels", get(levels).put(save_levels))
}

async fn levels(State(s): State<AppState>) -> Response {
    respond(blocking(&s.manager, |m| m.model_levels()).await)
}

async fn save_levels(State(s): State<AppState>, Json(body): Json<av_core::levels::ModelLevels>) -> Response {
    respond(blocking(&s.manager, move |m| m.save_model_levels(body)).await)
}

#[derive(Deserialize)]
struct AssistBody {
    request: String,
    name: String,
    #[serde(default)]
    project: Option<Uuid>,
    #[serde(default)]
    level: Option<ModelLevel>,
    #[serde(default)]
    current: Option<String>,
    #[serde(default)]
    case_stage: Option<String>,
    #[serde(default)]
    language: Option<String>,
}

async fn start(State(s): State<AppState>, Json(body): Json<AssistBody>) -> Response {
    let invalid = |message: &str| manager_error(ManagerError::Invalid(message.into()));
    if body.request.trim().is_empty() || body.request.len() > assist::MAX_REQUEST {
        return invalid("descreva o que o workflow deve fazer, em até 8000 caracteres");
    }
    if !av_core::manager::valid_workflow_name(&body.name) {
        return invalid("nome de workflow inválido");
    }
    if body.current.as_ref().is_some_and(|c| c.len() > av_core::workflows::MAX_FILE_BYTES) {
        return invalid("o workflow atual é grande demais");
    }
    let (project_id, level) = (body.project, body.level.unwrap_or(ModelLevel::Strong));
    let found = blocking(&s.manager, move |m| {
        let project = project_id.map(|id| m.project(id)).transpose()?;
        Ok((project, m.model_levels()?.get(level).clone()))
    });
    let (project, target) = match found.await {
        Ok(found) => found,
        Err(e) => return manager_error(e),
    };
    if s.manager.resolve_binary(target.agent).is_none() {
        return invalid(&format!("`{}`, que atende o nível escolhido, não foi encontrado no PATH do daemon", target.agent.binary()));
    }
    let manager = s.manager.clone();
    // Um pedido por vez em cada lugar: o projeto, ou o global.
    let scope = project.as_ref().map_or_else(|| "global".to_owned(), |p| p.id.to_string());
    let spec = JobSpec::new(JOB, scope).cancellable().subject(body.name.clone());
    crate::routes::jobs::accepted(manager.start_job(spec, move |job| async move {
        let total = ATTEMPTS as u32 + 1;
        job.progress(1, total, Some("read".into()));
        let catalog = catalog(&s, project.as_ref().map(|p| p.id)).await?;
        let empty = tempfile::tempdir().map_err(anyhow::Error::from)?;
        let cwd = project.as_ref().map_or_else(|| empty.path().to_owned(), |p| p.path.clone().into());
        let language = body.language.unwrap_or_default();
        let mut previous: Option<(assist::WorkflowProposal, Vec<av_core::workflows::Diagnostic>)> = None;
        let mut cost = None;
        for attempt in 0..ATTEMPTS {
            job.check_cancelled()?;
            job.progress(attempt as u32 + 2, total, Some(if attempt == 0 { "model" } else { "fix" }.into()));
            let prompt = assist::prompt(
                &Request {
                    request: &body.request,
                    name: &body.name,
                    project: project.as_ref().map(|p| p.name.as_str()),
                    case_stage: body.case_stage.as_deref(),
                    current: body.current.as_deref(),
                    previous: previous.as_ref().map(|(p, problems)| (p.source.as_str(), problems.as_slice())),
                    language: &language,
                },
                &catalog,
            );
            let ask = crate::agent_cli::Ask {
                agent: target.agent,
                model: target.model.as_deref(),
                effort: target.effort.as_deref(),
                cwd: &cwd,
                prompt: &prompt,
                timeout: TIMEOUT,
                what: "a IA do workflow",
            };
            let reply = crate::agent_cli::ask(&s.manager, ask, || job.is_cancelled()).await.map_err(ManagerError::Internal)?;
            cost = reply.cost_usd.map(|c| c + cost.unwrap_or(0.0)).or(cost);
            job.cost(cost);
            let mut proposal = assist::parse_reply(&reply.text).map_err(ManagerError::Invalid)?;
            proposal.source = av_core::workflows::templates::with_name(&proposal.source, &body.name);
            let problems = av_core::manager::check_workflow(Some(&body.name), &proposal.source);
            let failed = problems.iter().any(|d| d.is_error());
            previous = Some((proposal, problems));
            if !failed {
                break;
            }
        }
        Ok(previous.map(|(proposal, _)| json!(proposal)))
    }))
}

/// A primeira frase de uma descrição de ferramenta.
fn first_sentence(doc: &str) -> &str {
    doc.split_once(". ").map_or(doc, |(first, _)| first)
}

async fn catalog(s: &AppState, project: Option<Uuid>) -> Result<Catalog, ManagerError> {
    let mut catalog = blocking(&s.manager, move |m| {
        let agents = m.agents().into_iter().filter(|a| a.available).map(|a| {
            let models: Vec<String> = m.cached_models(a.kind).into_iter().filter(|m| !m.blocked).take(MAX_MODELS).map(|m| m.id).collect();
            // O YAML chama o Claude Code de `claude` e o Antigravity de `antigravity`, e aceita os apelidos.
            (a.kind.as_str().to_owned(), models)
        });
        let agents = agents.map(|(name, models)| Item::new(name, models.join(", "))).collect();
        let presets = m.presets()?.into_iter().map(|p| {
            let skills = if p.skills.is_empty() { String::new() } else { format!(" Skills: {}.", p.skills.join(", ")) };
            let connections = if p.connections.is_empty() { String::new() } else { format!(" Conexões: {}.", p.connections.join(", ")) };
            Item::new(p.name, format!("({}){skills}{connections} {}", p.agent.label(), p.description))
        });
        let tools = av_core::orchestration::TOOLS.iter().chain(av_core::orchestration::SERVICE_TOOLS).chain(av_core::orchestration::ENVIRONMENT_TOOLS);
        Ok(Catalog {
            levels: m.model_levels()?,
            agents,
            presets: presets.collect(),
            skills: m.skills()?.into_iter().map(|s| Item::new(s.name, s.description)).collect(),
            tools: tools.map(|t| Item::new(t.name, first_sentence(t.doc))).collect(),
            workflows: m.workflow_files(project)?.into_iter().map(|f| {
                let about = av_core::workflows::parse(&f.source).ok().and_then(|w| w.description.or(w.title));
                Item::new(f.name, about.unwrap_or_default())
            }).collect(),
            ..Catalog::default()
        })
    })
    .await?;
    let vault = s.vault.clone();
    if let Ok(Ok(names)) = tokio::task::spawn_blocking(move || vault.list_names()).await {
        catalog.secrets = names.into_iter().map(|n| Item::new(n.name, "")).collect();
    }
    if let Ok(Ok(list)) = tokio::time::timeout(DIFY_TIMEOUT, s.dify.apps()).await {
        for app in list.apps.into_iter().filter(|a| a.has_key) {
            catalog.dify.push(Item::new(app.id, format!("{}. {}", app.name, app.description.unwrap_or_default())));
        }
    }
    Ok(catalog)
}
