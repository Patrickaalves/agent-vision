//! Rotas do ai-memory (ADR 0045): o estado da integração em `GET /api/ai-memory/status`, as
//! preferências em `GET`/`PUT /api/ai-memory/settings`, a ligação nas CLIs (`wiring`, `cli/preview` e
//! `cli/apply`), o servidor em Docker (`docker`) e o marcador `.ai-memory.toml` do projeto (consultar se existe e
//! criar). Só o token mestre (fora de `scopes::ROUTES`).
//!
//! A sonda roda no daemon (`ai_memory_status.rs`) e nunca fala com host fora de loopback; o token do
//! servidor nunca é lido aqui. A ligação fica em `ai_memory_setup.rs`: a prévia roda sem `--apply` e
//! não altera nada; aplicar exige `confirm: true` na rota e roda como job. O daemon nunca edita a
//! configuração das CLIs à mão.

use std::path::Path;

use av_core::AgentKind;
use axum::body::Bytes;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use uuid::Uuid;

use super::{ApiResult, blocking, error, off_runtime};
use crate::AppState;
use crate::ai_memory_setup::{self, DockerAction, SetupError};
use crate::ai_memory_status::{self, AiMemorySettings};

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-memory/status", get(status))
        .route("/api/ai-memory/settings", get(get_settings).put(save_settings))
        .route("/api/ai-memory/wiring", get(wiring))
        .route("/api/ai-memory/cli/preview", post(preview))
        .route("/api/ai-memory/cli/apply", post(apply))
        .route("/api/ai-memory/docker", get(docker_state).post(docker_action))
        .route("/api/projects/{id}/ai-memory-marker", get(marker_state).post(create_marker))
}

/// Estado da sonda; nunca falha por causa do ai-memory: cada problema vira estado + texto do que fazer.
async fn status(State(s): State<AppState>) -> ApiResult {
    let settings = blocking(&s.manager, |m| Ok(ai_memory_status::effective(m))).await?;
    Ok(Json(s.ai_memory_probe.check(settings.enabled).await).into_response())
}

async fn get_settings(State(s): State<AppState>) -> ApiResult {
    let settings = blocking(&s.manager, |m| Ok(ai_memory_status::settings(m))).await?;
    Ok(Json(settings).into_response())
}

async fn save_settings(State(s): State<AppState>, Json(settings): Json<AiMemorySettings>) -> Response {
    let saved = settings;
    match blocking(&s.manager, move |m| {
        m.save_setting(ai_memory_status::SETTINGS_KEY, &saved)?;
        Ok(saved)
    })
    .await
    {
        Ok(settings) => Json(settings).into_response(),
        Err(e) => super::manager_error(e),
    }
}

/// Matriz de ligação por CLI (hooks e MCP), lida das simulações sem `--apply`.
async fn wiring(State(s): State<AppState>) -> ApiResult {
    let codex_home = {
        let homes = s.manager.session_homes_handle();
        homes.read().ok().and_then(|homes| homes.clone()).map(|homes| homes.codex)
    };
    let wiring = s.ai_memory_setup.wiring(codex_home.as_deref()).await.map_err(setup_error)?;
    Ok(Json(wiring).into_response())
}

#[derive(Deserialize)]
struct CliRequest {
    agent: AgentKind,
    kind: ai_memory_setup::Kind,
}

/// Prévia da ligação (`install-hooks`/`install-mcp` sem `--apply`): só mostra o que seria feito.
async fn preview(State(s): State<AppState>, Json(req): Json<CliRequest>) -> ApiResult {
    let out = s
        .ai_memory_setup
        .run_install(req.agent, req.kind, false, false)
        .await
        .map_err(setup_error)?;
    Ok(Json(out).into_response())
}

#[derive(Deserialize)]
struct ApplyRequest {
    agent: AgentKind,
    kind: ai_memory_setup::Kind,
    #[serde(default)]
    confirm: bool,
}

/// Aplica a ligação depois da confirmação da prévia, como job (`ai_memory.cli`).
async fn apply(State(s): State<AppState>, Json(req): Json<ApplyRequest>) -> ApiResult {
    let setup = s.ai_memory_setup.clone();
    setup.validate_install(req.agent, req.kind, true, req.confirm).map_err(setup_error)?;
    let spec = av_core::jobs::JobSpec::new("ai_memory.cli", format!("{}.{}", req.agent.as_str(), req.kind.as_str()))
        .subject(format!("{} · {}", req.agent.label(), req.kind.as_str()));
    let job = s.manager.start_job(spec, move |handle| async move {
        handle.check_cancelled()?;
        let out = setup.run_install(req.agent, req.kind, true, true).await.map_err(job_error)?;
        Ok(serde_json::to_value(out).ok())
    });
    Ok(super::jobs::accepted(job))
}

/// Estado do Docker e do contêiner do servidor; nunca falha, o problema vira texto do que fazer.
async fn docker_state(State(s): State<AppState>) -> Json<ai_memory_setup::DockerState> {
    Json(s.ai_memory_setup.docker_state().await)
}

#[derive(Deserialize)]
struct DockerRequest {
    action: String,
}

/// Inicia ou para o servidor em Docker, como job (`ai_memory.docker`), depois de conferir o estado.
async fn docker_action(State(s): State<AppState>, Json(req): Json<DockerRequest>) -> ApiResult {
    let action = DockerAction::parse(&req.action).map_err(setup_error)?;
    let setup = s.ai_memory_setup.clone();
    setup.validate_docker(action).await.map_err(setup_error)?;
    let spec = av_core::jobs::JobSpec::new("ai_memory.docker", action.as_str()).subject(action.subject());
    let job = s.manager.start_job(spec, move |handle| async move {
        handle.check_cancelled()?;
        let out = setup.docker_run(action).await.map_err(job_error)?;
        Ok(serde_json::to_value(out).ok())
    });
    Ok(super::jobs::accepted(job))
}

#[derive(Deserialize, Default)]
struct MarkerInput {
    #[serde(default)]
    workspace: Option<String>,
    #[serde(default)]
    project: Option<String>,
}

/// Cria o `.ai-memory.toml` do projeto a pedido; não sobrescreve um marcador que já existe.
/// Se o projeto já tem o `.ai-memory.toml`, sem ler o conteúdo (é arquivo do projeto, não confiável).
async fn marker_state(State(s): State<AppState>, AxumPath(id): AxumPath<Uuid>) -> ApiResult {
    let project = blocking(&s.manager, move |m| m.project(id)).await?;
    let state = off_runtime(move || ai_memory_setup::marker_state(Path::new(&project.path))).await?;
    Ok(Json(state).into_response())
}

async fn create_marker(State(s): State<AppState>, AxumPath(id): AxumPath<Uuid>, body: Bytes) -> ApiResult {
    let input: MarkerInput = if body.iter().all(u8::is_ascii_whitespace) {
        MarkerInput::default()
    } else {
        serde_json::from_slice(&body).map_err(|e| av_core::ManagerError::Invalid(format!("corpo inválido: {e}")))?
    };
    let project = blocking(&s.manager, move |m| m.project(id)).await?;
    let (workspace, name) = (input.workspace, input.project);
    let created = off_runtime(move || {
        ai_memory_setup::write_marker(Path::new(&project.path), workspace.as_deref(), name.as_deref())
    })
    .await?;
    match created {
        Ok(created) => Ok((StatusCode::CREATED, Json(created)).into_response()),
        Err(e) => Err(setup_error(e).into()),
    }
}

fn setup_error(e: SetupError) -> Response {
    match e {
        SetupError::Invalid(message) => super::manager_error(av_core::ManagerError::Invalid(message)),
        SetupError::Conflict(message) => super::manager_error(av_core::ManagerError::Conflict(message)),
        SetupError::Failed(message) => error(StatusCode::BAD_GATEWAY, &message),
    }
}

fn job_error(e: SetupError) -> av_core::ManagerError {
    match e {
        SetupError::Invalid(message) | SetupError::Conflict(message) => av_core::ManagerError::Invalid(message),
        SetupError::Failed(message) => av_core::ManagerError::Internal(anyhow::anyhow!(message)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{Method, header};
    use tower::ServiceExt;

    async fn call(app: &Router, method: Method, uri: &str, body: Option<serde_json::Value>) -> (StatusCode, serde_json::Value) {
        let request = axum::http::Request::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, "127.0.0.1:7317")
            .header(header::AUTHORIZATION, format!("Bearer {}", crate::TEST_TOKEN))
            .header(header::CONTENT_TYPE, "application/json")
            .body(axum::body::Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
            .unwrap();
        let resp = app.clone().oneshot(request).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    #[tokio::test]
    async fn status_desligado_e_preferencias_do_ai_memory() {
        let manager = av_core::Manager::new(av_core::Store::in_memory().unwrap()).unwrap();
        let app = crate::router(manager, &crate::Config::for_tests());

        let (status, body) = call(&app, Method::GET, "/api/ai-memory/settings", None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, serde_json::json!({ "enabled": true, "handoff": true }));

        // Desligar só o handoff mantém o resto ligado; sem `enable`, vale o padrão.
        let (status, body) = call(&app, Method::PUT, "/api/ai-memory/settings", Some(serde_json::json!({ "handoff": false }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, serde_json::json!({ "enabled": true, "handoff": false }));

        let (status, body) =
            call(&app, Method::PUT, "/api/ai-memory/settings", Some(serde_json::json!({ "enabled": false, "handoff": false }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, serde_json::json!({ "enabled": false, "handoff": false }));

        let (status, body) = call(&app, Method::GET, "/api/ai-memory/status", None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["state"], "off");
        assert!(body["problem"].as_str().is_some_and(|text| text.contains("desligado")));
    }

    #[tokio::test]
    async fn aplicar_exige_confirmacao_e_oh_my_pi_nao_tem_suporte() {
        let manager = av_core::Manager::new(av_core::Store::in_memory().unwrap()).unwrap();
        let app = crate::router(manager.clone(), &crate::Config::for_tests());

        // Sem confirmar, nem chega a validar o resto; nada roda.
        let (status, body) =
            call(&app, Method::POST, "/api/ai-memory/cli/apply", Some(serde_json::json!({ "agent": "claude_code", "kind": "hooks" }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(body["error"].as_str().is_some_and(|text| text.contains("confirme")), "{body}");
        assert!(manager.jobs().is_empty(), "nenhum job aberto sem confirmação");

        let (status, body) = call(
            &app,
            Method::POST,
            "/api/ai-memory/cli/apply",
            Some(serde_json::json!({ "agent": "omp", "kind": "hooks", "confirm": true })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(body["error"].as_str().is_some_and(|text| text.contains("Oh My Pi")), "{body}");
        assert!(manager.jobs().is_empty());

        let (status, body) =
            call(&app, Method::POST, "/api/ai-memory/cli/preview", Some(serde_json::json!({ "agent": "omp", "kind": "mcp" }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(body["error"].as_str().is_some_and(|text| text.contains("não tem suporte")), "{body}");
    }

    #[tokio::test]
    async fn marcador_do_projeto_pela_rota_e_criado_uma_vez() {
        let dir = tempfile::tempdir().unwrap();
        let project_dir = dir.path().join("projeto");
        std::fs::create_dir_all(&project_dir).unwrap();
        let manager = av_core::Manager::new(av_core::Store::in_memory().unwrap()).unwrap();
        let project = manager.add_project(project_dir.to_str().unwrap(), Some("Projeto".into())).unwrap();
        let app = crate::router(manager, &crate::Config::for_tests());

        let uri = format!("/api/projects/{}/ai-memory-marker", project.id);
        let (status, body) = call(&app, Method::POST, &uri, None).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        assert_eq!(body["workspace"], "default");
        assert_eq!(body["project"], "projeto");
        let marker = project_dir.join(".ai-memory.toml");
        assert!(marker.is_file());
        assert!(std::fs::read_to_string(&marker).unwrap().contains("project = \"projeto\""));

        let (status, body) = call(&app, Method::POST, &uri, Some(serde_json::json!({ "workspace": "time" }))).await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");

        let (status, body) = call(&app, Method::GET, &uri, None).await;
        assert_eq!((status, &body["exists"]), (StatusCode::OK, &serde_json::json!(true)), "{body}");
        std::fs::remove_file(&marker).unwrap();
        let (_, body) = call(&app, Method::GET, &uri, None).await;
        assert_eq!(body["exists"], false);
        assert!(body["path"].as_str().unwrap().ends_with(".ai-memory.toml"));
    }
}
