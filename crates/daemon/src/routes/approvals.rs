//! Rotas da aprovação por conteúdo (`av_core::approvals`, `manager/approvals.rs`). As regras ficam no core.
//!
//! - **Só o token mestre** (sem linha em `scopes.rs`): aprovar, revogar e mudar a política são decisões do usuário.
//!   Token com escopo, plugin e token de tarefa (MCP) nunca alcançam estas rotas.
//! - `GET /api/approvals` lista pendentes e aprovadas (as revogadas saem); `GET /api/approvals/{id}/summary` devolve
//!   o resumo mostrado (também de uma revogada).
//! - `POST /api/approvals/approve` com `{kind, subject, project, hash, confirm}`: `confirm` precisa ser `true`, e o
//!   `hash` é o que a tela mostrou. Se o conteúdo pendente mudou, `409` `conflict`.
//! - `POST /api/approvals/{id}/revoke`: o mesmo conteúdo volta a pedir aprovação.
//! - `GET`/`PUT /api/projects/{id}/approval-policy` com `{policy}` (`ask`, `never` ou `always`).

use av_core::approvals::{Approval, ApprovalDecision, ApprovalKind, ApprovalPolicy, ApprovalSummary};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{ApiResult, blocking, error};
use crate::AppState;

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/approvals", get(list))
        .route("/api/approvals/approve", post(approve))
        .route("/api/approvals/{id}/summary", get(summary))
        .route("/api/approvals/{id}/revoke", post(revoke))
        .route("/api/projects/{id}/approval-policy", get(policy).put(set_policy))
}

async fn list(State(s): State<AppState>) -> ApiResult<Json<Vec<Approval>>> {
    Ok(Json(blocking(&s.manager, |m| m.approvals()).await?))
}

async fn summary(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<ApprovalSummary>> {
    Ok(Json(blocking(&s.manager, move |m| m.approval(id)).await?.summary))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApproveBody {
    kind: ApprovalKind,
    subject: String,
    #[serde(default)]
    project: Option<Uuid>,
    hash: String,
    #[serde(default)]
    confirm: bool,
}

async fn approve(State(s): State<AppState>, Json(body): Json<ApproveBody>) -> ApiResult<Json<Approval>> {
    if !body.confirm {
        return Err(error(StatusCode::BAD_REQUEST, "confirme a aprovação (confirm: true)").into());
    }
    let decision = ApprovalDecision { kind: body.kind, subject: body.subject, project: body.project, sha256: body.hash };
    Ok(Json(blocking(&s.manager, move |m| m.approve(decision)).await?))
}

async fn revoke(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<Approval>> {
    Ok(Json(blocking(&s.manager, move |m| m.revoke_approval(id)).await?))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PolicyBody {
    policy: ApprovalPolicy,
}

async fn policy(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<PolicyBody>> {
    let policy = blocking(&s.manager, move |m| m.approval_policy(id)).await?;
    Ok(Json(PolicyBody { policy }))
}

async fn set_policy(State(s): State<AppState>, Path(id): Path<Uuid>, Json(body): Json<PolicyBody>) -> ApiResult<Json<PolicyBody>> {
    let policy = blocking(&s.manager, move |m| m.set_approval_policy(id, body.policy)).await?;
    Ok(Json(PolicyBody { policy }))
}

#[cfg(test)]
mod tests {
    use av_core::approvals::{ApprovalCheck, ApprovalRequest, content_hash};
    use av_core::Manager;
    use axum::body::Body;
    use axum::http::{Method, Request, StatusCode, header};
    use serde_json::{Value, json};
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::*;
    use crate::{Config, TEST_TOKEN, router};

    const SUBJECT: &str = ".agent-vision/workflows/revisar.yaml";

    async fn call(app: &Router, method: Method, uri: &str, body: Option<Value>, token: Option<&str>) -> (StatusCode, Value) {
        let mut req = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, "127.0.0.1:7317")
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            req = req.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        let req = req.body(Body::from(body.map(|b| b.to_string()).unwrap_or_default())).unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// Um daemon com um projeto e um workflow pedindo aprovação com o conteúdo `v1`.
    fn setup() -> (Router, Manager, Uuid, Uuid, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(av_core::Store::in_memory().unwrap()).unwrap();
        let project = manager.add_project(&dir.path().to_string_lossy(), Some("p".into())).unwrap().id;
        let id = pending(&manager, project, b"v1");
        (router(manager.clone(), &Config::for_tests()), manager, project, id, dir)
    }

    fn pending(manager: &Manager, project: Uuid, content: &[u8]) -> Uuid {
        let request = ApprovalRequest {
            kind: ApprovalKind::Workflow,
            subject: SUBJECT.into(),
            project: Some(project),
            sha256: content_hash(content),
            summary: ApprovalSummary { title: "Revisar".into(), secrets: vec!["GITHUB_TOKEN".into()], ..Default::default() },
        };
        match manager.approval_check(request).unwrap() {
            ApprovalCheck::NeedsApproval { id } => id,
            other => panic!("{other:?}"),
        }
    }

    fn approve_body(project: Uuid, content: &[u8], confirm: bool) -> Value {
        json!({ "kind": "workflow", "subject": SUBJECT, "project": project, "hash": content_hash(content), "confirm": confirm })
    }

    #[tokio::test]
    async fn aprovar_listar_resumo_e_revogar() {
        let (app, _m, project, id, _dir) = setup();
        let master = Some(TEST_TOKEN);
        let (status, list) = call(&app, Method::GET, "/api/approvals", None, master).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(list[0]["state"], "pending");
        let (status, summary) = call(&app, Method::GET, &format!("/api/approvals/{id}/summary"), None, master).await;
        assert_eq!((status, &summary["title"], &summary["secrets"]), (StatusCode::OK, &json!("Revisar"), &json!(["GITHUB_TOKEN"])));

        // Sem confirmar, nada é aprovado.
        let (status, _) = call(&app, Method::POST, "/api/approvals/approve", Some(approve_body(project, b"v1", false)), master).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (status, approved) = call(&app, Method::POST, "/api/approvals/approve", Some(approve_body(project, b"v1", true)), master).await;
        assert_eq!((status, &approved["state"]), (StatusCode::OK, &json!("approved")), "{approved}");

        let (status, revoked) = call(&app, Method::POST, &format!("/api/approvals/{id}/revoke"), None, master).await;
        assert_eq!((status, &revoked["state"]), (StatusCode::OK, &json!("revoked")));
        let (_, list) = call(&app, Method::GET, "/api/approvals", None, master).await;
        assert!(list.as_array().unwrap().iter().all(|a| a["id"] != json!(id)), "revogada some da lista: {list}");
        let (status, body) = call(&app, Method::POST, &format!("/api/approvals/{}/revoke", Uuid::new_v4()), None, master).await;
        assert_eq!((status, &body["code"]), (StatusCode::NOT_FOUND, &json!("approval_not_found")));
    }

    #[tokio::test]
    async fn aprovar_com_hash_velho_da_409() {
        let (app, manager, project, _id, _dir) = setup();
        pending(&manager, project, b"v2");
        let (status, body) = call(&app, Method::POST, "/api/approvals/approve", Some(approve_body(project, b"v1", true)), Some(TEST_TOKEN)).await;
        assert_eq!((status, &body["code"]), (StatusCode::CONFLICT, &json!("conflict")), "{body}");
        let (status, _) = call(&app, Method::POST, "/api/approvals/approve", Some(approve_body(project, b"v2", true)), Some(TEST_TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn politica_do_projeto() {
        let (app, _m, project, _id, _dir) = setup();
        let uri = format!("/api/projects/{project}/approval-policy");
        let (status, body) = call(&app, Method::GET, &uri, None, Some(TEST_TOKEN)).await;
        assert_eq!((status, body), (StatusCode::OK, json!({ "policy": "ask" })));
        let (status, body) = call(&app, Method::PUT, &uri, Some(json!({ "policy": "never" })), Some(TEST_TOKEN)).await;
        assert_eq!((status, body), (StatusCode::OK, json!({ "policy": "never" })));
        let (status, _) = call(&app, Method::PUT, &uri, Some(json!({ "policy": "talvez" })), Some(TEST_TOKEN)).await;
        assert!(status.is_client_error());
        let (status, _) = call(&app, Method::GET, &format!("/api/projects/{}/approval-policy", Uuid::new_v4()), None, Some(TEST_TOKEN)).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn token_de_tarefa_e_token_com_escopo_sao_recusados() {
        let (app, manager, project, id, _dir) = setup();
        let task = manager.issue_task_token_for_tests(Uuid::new_v4());
        let (status, body) = call(&app, Method::POST, "/api/tokens", Some(json!({ "name": "ci", "scopes": crate::scopes::ALL.iter().map(|(n, _)| *n).collect::<Vec<_>>() })), Some(TEST_TOKEN)).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let scoped = body["token"].as_str().unwrap().to_owned();
        let routes = [
            (Method::GET, "/api/approvals".to_owned(), None),
            (Method::GET, format!("/api/approvals/{id}/summary"), None),
            (Method::POST, "/api/approvals/approve".to_owned(), Some(approve_body(project, b"v1", true))),
            (Method::POST, format!("/api/approvals/{id}/revoke"), None),
            (Method::GET, format!("/api/projects/{project}/approval-policy"), None),
            (Method::PUT, format!("/api/projects/{project}/approval-policy"), Some(json!({ "policy": "always" }))),
        ];
        for (method, uri, body) in routes {
            let (status, _) = call(&app, method.clone(), &uri, body.clone(), Some(&task)).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "token de tarefa em {method} {uri}");
            let (status, _) = call(&app, method.clone(), &uri, body, Some(&scoped)).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "token com escopo em {method} {uri}");
        }
        assert_eq!(manager.approval(id).unwrap().state, av_core::approvals::ApprovalState::Pending, "nada foi aprovado");
        assert_eq!(manager.approval_policy(project).unwrap(), ApprovalPolicy::Ask);
    }
}
