//! Rotas das pendências: as decisões que as tarefas pedem à pessoa (`av_core::pending`). As regras ficam no core
//! (`manager/pending.rs`).
//!
//! - **Leitura** (lista, contagem, detalhe, imagens e série) tem o escopo `pending:read` em `scopes.rs`.
//! - **Escrita é só do token mestre** (sem linha em `scopes.rs`): responder, corrigir, cancelar e seguir as
//!   recomendações são decisões da pessoa. Token de tarefa e MCP nunca chegam aqui; criar é só pelo MCP.
//! - Responder ou cancelar uma fechada é `409`, com quem fechou e quando; corrigir fora dos 2 minutos também.
//! - A imagem sai da cópia que o daemon guardou, pelo id e pela posição, nunca por um caminho do cliente, com
//!   `nosniff` e `no-store`.
//! - `{id}` aceita o id ou o número (`12`).
//! - **Rodar um pedido de workflow** (`/run-workflow`, ADR 0063): a pendência que a conversa criou ao pedir um workflow
//!   acima da autonomia dela, com as entradas e os anexos ajustados pela pessoa. É a opção «Rodar» com outros valores;
//!   como responder, só o token mestre.

use av_core::pending::{Pending, PendingAnswerInput, PendingCount, PendingFilter, PendingFollowItem, PendingFollowResult};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use uuid::Uuid;

use super::{ApiResult, blocking, error};
use crate::AppState;

/// Maior corpo de uma resposta da pessoa.
const ANSWER_BODY: usize = 16 << 10;

pub(crate) fn routes() -> Router<AppState> {
    let small = DefaultBodyLimit::max(ANSWER_BODY);
    Router::new()
        .route("/api/pending", get(list))
        .route("/api/pending/count", get(count))
        .route("/api/pending/series/{key}", get(series))
        .route("/api/pending/follow-recommendations", post(follow).layer(small))
        .route("/api/pending/{id}", get(detail))
        .route("/api/pending/{id}/attachments/{n}", get(attachment))
        .route("/api/pending/{id}/answer", post(answer).layer(small))
        .route("/api/pending/{id}/correct", post(correct).layer(small))
        .route("/api/pending/{id}/cancel", post(cancel).layer(small))
        .route("/api/pending/{id}/run-workflow", post(run_workflow).layer(DefaultBodyLimit::max(RUN_BODY)))
}

/// Maior corpo de «Ajustar entradas»: as entradas levam o contexto do chamado, que é grande.
const RUN_BODY: usize = 1 << 20;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RunWorkflowBody {
    #[serde(default)]
    inputs: std::collections::HashMap<String, String>,
    /// Nomes de `POST /api/attachments`.
    #[serde(default)]
    attachments: Vec<String>,
}

async fn run_workflow(State(s): State<AppState>, Path(id): Path<String>, Json(body): Json<RunWorkflowBody>) -> ApiResult<Json<Pending>> {
    let id = resolve(&s, id).await?;
    Ok(Json(blocking(&s.manager, move |m| m.workflow_request_run(id, body.inputs, &body.attachments)).await?))
}

#[derive(Deserialize)]
struct ProjectQuery {
    #[serde(default)]
    project: Option<Uuid>,
}

#[derive(Deserialize, Default)]
struct CancelBody {
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Deserialize)]
struct FollowBody {
    items: Vec<PendingFollowItem>,
}

async fn list(State(s): State<AppState>, Query(filter): Query<PendingFilter>) -> ApiResult<Json<Vec<Pending>>> {
    Ok(Json(blocking(&s.manager, move |m| m.pending_list(&filter)).await?))
}

async fn count(State(s): State<AppState>, Query(q): Query<ProjectQuery>) -> ApiResult<Json<PendingCount>> {
    Ok(Json(blocking(&s.manager, move |m| m.pending_count(q.project)).await?))
}

async fn series(State(s): State<AppState>, Path(key): Path<String>, Query(q): Query<ProjectQuery>) -> ApiResult<Json<Vec<Pending>>> {
    Ok(Json(blocking(&s.manager, move |m| m.pending_series(&key, q.project)).await?))
}

async fn detail(State(s): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Pending>> {
    Ok(Json(blocking(&s.manager, move |m| m.pending_find(&id)).await?))
}

async fn attachment(State(s): State<AppState>, Path((id, n)): Path<(String, usize)>) -> ApiResult {
    let manager = s.manager.clone();
    let found = super::off_runtime(move || {
        let pending = manager.pending_find(&id)?;
        let path = manager.pending_attachment(pending.id, n)?;
        Ok::<_, av_core::ManagerError>(std::fs::read(path))
    })
    .await??;
    let bytes = found.map_err(|_| error(StatusCode::NOT_FOUND, "a cópia da imagem não existe mais"))?;
    Ok(png(bytes))
}

fn png(bytes: Vec<u8>) -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response()
}

/// O id da pendência de `{id}` (id ou número).
async fn resolve(s: &AppState, id: String) -> Result<Uuid, av_core::ManagerError> {
    blocking(&s.manager, move |m| m.pending_find(&id).map(|p| p.id)).await
}

async fn answer(State(s): State<AppState>, Path(id): Path<String>, Json(input): Json<PendingAnswerInput>) -> ApiResult<Json<Pending>> {
    let id = resolve(&s, id).await?;
    Ok(Json(blocking(&s.manager, move |m| m.pending_answer(id, &input)).await?))
}

async fn correct(State(s): State<AppState>, Path(id): Path<String>, Json(input): Json<PendingAnswerInput>) -> ApiResult<Json<Pending>> {
    let id = resolve(&s, id).await?;
    Ok(Json(blocking(&s.manager, move |m| m.pending_correct(id, &input)).await?))
}

/// O corpo (`{reason?}`) é opcional.
async fn cancel(State(s): State<AppState>, Path(id): Path<String>, body: axum::body::Bytes) -> ApiResult<Json<Pending>> {
    let body: CancelBody = if body.iter().all(u8::is_ascii_whitespace) {
        CancelBody::default()
    } else {
        serde_json::from_slice(&body).map_err(|e| error(StatusCode::BAD_REQUEST, &format!("corpo inválido: {e}")))?
    };
    let id = resolve(&s, id).await?;
    let reason = body.reason;
    Ok(Json(blocking(&s.manager, move |m| m.pending_cancel(id, reason.as_deref())).await?))
}

async fn follow(State(s): State<AppState>, Json(body): Json<FollowBody>) -> ApiResult<Json<Vec<PendingFollowResult>>> {
    Ok(Json(blocking(&s.manager, move |m| m.pending_follow_recommendations(&body.items)).await?))
}

#[cfg(test)]
mod tests {
    use av_core::pending::{PendingInput, PendingOptionInput};
    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use crate::{Config, TEST_TOKEN, router};

    async fn send(app: &axum::Router, method: &str, uri: &str, token: &str, body: Option<Value>) -> (StatusCode, Value) {
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, "127.0.0.1:7317")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// Um daemon com uma tarefa agendada (nenhuma CLI roda) que pediu uma decisão.
    fn setup() -> (axum::Router, av_core::Manager, av_core::Task, av_core::pending::Pending) {
        let manager = av_core::Manager::with_binaries(
            av_core::Store::in_memory().unwrap(),
            [(av_core::AgentKind::ClaudeCode, std::env::current_exe().unwrap())].into(),
        )
        .unwrap();
        manager.set_attachments_dir(std::env::temp_dir().join(format!("av-pendencias-{}", uuid::Uuid::new_v4())));
        let spec = serde_json::from_value(json!({
            "agent": "claude_code", "prompt": "p", "cwd": std::env::temp_dir(), "autonomy": "edit",
            "start_at": chrono::Utc::now() + chrono::Duration::days(1)
        }))
        .unwrap();
        let task = manager.submit(spec).unwrap();
        let input = PendingInput {
            title: "Qual banco?".into(),
            context: "O cache precisa de um banco.".into(),
            options: vec![
                PendingOptionInput { label: "SQLite".into(), detail: None, recommended: true },
                PendingOptionInput { label: "Postgres".into(), detail: None, recommended: false },
            ],
            recommendation_reason: Some("Já é o do daemon.".into()),
            ..Default::default()
        };
        let pending = manager.pending_create(task.id, input).unwrap().pending;
        (router(manager.clone(), &Config::for_tests()), manager, task, pending)
    }

    #[tokio::test]
    async fn token_de_tarefa_nao_responde_e_fechada_da_409_com_quem_e_quando() {
        let (app, manager, task, pending) = setup();
        let uri = format!("/api/pending/{}/answer", pending.id);
        let body = json!({ "form": "option", "option": "A" });
        // O token da tarefa só vale no MCP dela: aqui é recusado.
        let task_token = manager.issue_task_token_for_tests(task.id);
        let (status, _) = send(&app, "POST", &uri, &task_token, Some(body.clone())).await;
        assert!(matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN), "{status}");
        assert_eq!(manager.pending_get(pending.id).unwrap().state, av_core::pending::PendingState::Open);

        let (status, answered) = send(&app, "POST", &uri, TEST_TOKEN, Some(body.clone())).await;
        assert_eq!(status, StatusCode::OK, "{answered}");
        assert_eq!(answered["followed_recommendation"], true);
        let (status, again) = send(&app, "POST", &uri, TEST_TOKEN, Some(body)).await;
        assert_eq!(status, StatusCode::CONFLICT);
        let message = again["error"].as_str().unwrap();
        assert!(message.contains("respondida pela pessoa (app) em"), "{message}");
        // Pelo número também.
        let (status, by_seq) = send(&app, "GET", &format!("/api/pending/{}", pending.seq), TEST_TOKEN, None).await;
        assert_eq!((status, by_seq["id"].as_str()), (StatusCode::OK, Some(pending.id.to_string().as_str())));
        let (status, missing) = send(&app, "GET", "/api/pending/999", TEST_TOKEN, None).await;
        assert_eq!((status, missing["code"].as_str()), (StatusCode::NOT_FOUND, Some("pending_not_found")));
    }

    #[tokio::test]
    async fn escopo_pending_read_le_e_nao_escreve() {
        let (app, _manager, _task, pending) = setup();
        let (status, created) =
            send(&app, "POST", "/api/tokens", TEST_TOKEN, Some(json!({ "name": "leitor", "scopes": ["pending:read"] }))).await;
        assert!(status.is_success(), "{created}");
        let reader = created["token"].as_str().unwrap().to_owned();
        let (status, list) = send(&app, "GET", "/api/pending?state=open", &reader, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(list.as_array().unwrap().len(), 1);
        let (status, count) = send(&app, "GET", "/api/pending/count", &reader, None).await;
        assert_eq!((status, count["open"].as_u64(), count["questions"].as_u64()), (StatusCode::OK, Some(1), Some(1)));
        assert_eq!(send(&app, "GET", &format!("/api/pending/{}", pending.id), &reader, None).await.0, StatusCode::OK);
        assert_eq!(send(&app, "GET", "/api/pending/series/cache", &reader, None).await.0, StatusCode::OK);
        for (uri, body) in [
            (format!("/api/pending/{}/answer", pending.id), json!({ "form": "option", "option": "A" })),
            (format!("/api/pending/{}/correct", pending.id), json!({ "form": "option", "option": "A" })),
            (format!("/api/pending/{}/cancel", pending.id), json!({})),
            ("/api/pending/follow-recommendations".to_owned(), json!({ "items": [{ "id": pending.id, "option": "A" }] })),
        ] {
            let (status, body) = send(&app, "POST", &uri, &reader, Some(body)).await;
            assert_eq!((status, body["code"].as_str()), (StatusCode::FORBIDDEN, Some("forbidden")), "{uri}");
        }
    }

    #[tokio::test]
    async fn seguir_as_recomendacoes_e_cancelar_pelo_mestre() {
        let (app, manager, _task, pending) = setup();
        let (status, results) = send(
            &app,
            "POST",
            "/api/pending/follow-recommendations",
            TEST_TOKEN,
            Some(json!({ "items": [{ "id": pending.id, "option": "A" }] })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{results}");
        assert_eq!(results[0]["outcome"], "answered");
        let (status, _) = send(&app, "POST", &format!("/api/pending/{}/cancel", pending.id), TEST_TOKEN, None).await;
        assert_eq!(status, StatusCode::CONFLICT);
        let (status, _) = send(&app, "GET", &format!("/api/pending/{}/attachments/0", pending.id), TEST_TOKEN, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert!(manager.pending_get(pending.id).unwrap().answer.is_some());
    }

    #[tokio::test]
    async fn imagem_sai_da_copia_com_nosniff_e_no_store() {
        let (app, manager, task, _) = setup();
        let name = format!("av-pendencia-{}.png", uuid::Uuid::new_v4());
        let png: &[u8] = &[0x89, b'P', b'N', b'G', 13, 10, 0x1a, 10, 0, 0, 0, 13, b'I', b'H', b'D', b'R'];
        std::fs::write(std::env::temp_dir().join(&name), png).unwrap();
        let input = PendingInput {
            kind: av_core::pending::PendingKind::Design,
            title: "Tela nova".into(),
            context: "Aprovar a home.".into(),
            attachments: vec![av_core::pending::PendingAttachmentInput { path: name.clone(), caption: None }],
            ..Default::default()
        };
        let design = manager.pending_create(task.id, input).unwrap().pending;
        let _ = std::fs::remove_file(std::env::temp_dir().join(&name));
        assert_eq!(design.attachments.len(), 1, "{:?}", design.warnings);
        let req = Request::get(format!("/api/pending/{}/attachments/0", design.id))
            .header(header::HOST, "127.0.0.1:7317")
            .header(header::AUTHORIZATION, format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(resp.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "image/png");
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        assert_eq!(&bytes[..], png);
    }
}
