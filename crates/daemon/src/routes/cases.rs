//! Rotas dos chamados (ADR 0059). As regras ficam no core (`av_core::cases`, `manager/cases.rs`).
//!
//! - **Só o token mestre** (sem linha em `scopes.rs`): elas leem nomes de arquivos do disco e criam pastas.
//! - Avançar com passo em aberto é `409` `case_incomplete`, com um passo por linha; `confirm: true` segue assim mesmo.

use av_core::Task;
use av_core::cases::{CaseBoard, CaseCandidate, CaseChatInput, CaseEdit, CaseImport, CaseInput, CaseRunInput, CaseSettings, CaseView};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use uuid::Uuid;

use super::{ApiResult, blocking};
use crate::{AppState, ai_memory, cases};

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/cases", get(board).post(create))
        .route("/api/cases/settings", put(save_settings))
        .route("/api/cases/candidates", get(candidates))
        .route("/api/cases/import", post(import))
        .route("/api/cases/{id}", get(detail).put(edit).delete(remove))
        .route("/api/cases/{id}/files", get(files))
        .route("/api/cases/{id}/file", get(file))
        .route("/api/cases/{id}/file-image", get(file_image))
        .route("/api/cases/{id}/move", post(move_to))
        .route("/api/cases/{id}/steps", put(check_step))
        .route("/api/cases/{id}/chats", post(open_chat))
        .route("/api/cases/{id}/context", get(context))
        .route("/api/cases/{id}/runs", post(add_run))
        .route("/api/cases/{id}/memory", post(remember))
        .route("/api/cases/{id}/item", get(crate::integrations::case_item))
        .route("/api/cases/{id}/comment", post(crate::integrations::comment_on_case))
}

async fn board(State(s): State<AppState>) -> ApiResult<Json<CaseBoard>> {
    Ok(Json(blocking(&s.manager, |m| m.case_board()).await?))
}

async fn create(State(s): State<AppState>, Json(input): Json<CaseInput>) -> ApiResult {
    let case = blocking(&s.manager, move |m| m.create_case(input)).await?;
    Ok((StatusCode::CREATED, Json(case)).into_response())
}

async fn save_settings(State(s): State<AppState>, Json(settings): Json<CaseSettings>) -> ApiResult<Json<CaseSettings>> {
    Ok(Json(blocking(&s.manager, move |m| m.set_case_settings(settings)).await?))
}

async fn candidates(State(s): State<AppState>) -> ApiResult<Json<Vec<CaseCandidate>>> {
    Ok(Json(blocking(&s.manager, |m| m.case_candidates()).await?))
}

async fn import(State(s): State<AppState>, Json(imports): Json<Vec<CaseImport>>) -> ApiResult<Json<Vec<CaseView>>> {
    Ok(Json(blocking(&s.manager, move |m| m.import_cases(imports)).await?))
}

async fn detail(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<CaseView>> {
    Ok(Json(blocking(&s.manager, move |m| m.case(id)).await?))
}

async fn edit(State(s): State<AppState>, Path(id): Path<Uuid>, Json(edit): Json<CaseEdit>) -> ApiResult<Json<CaseView>> {
    Ok(Json(blocking(&s.manager, move |m| m.edit_case(id, edit)).await?))
}

async fn remove(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult {
    blocking(&s.manager, move |m| m.delete_case(id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn files(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<Vec<String>>> {
    Ok(Json(blocking(&s.manager, move |m| m.case_files(id)).await?))
}

#[derive(Deserialize)]
struct FileQuery {
    path: String,
}

/// Um arquivo de texto da pasta do chamado (o painel Arquivos). Só os que a listagem mostra; só leitura.
async fn file(State(s): State<AppState>, Path(id): Path<Uuid>, Query(q): Query<FileQuery>) -> ApiResult<Json<serde_json::Value>> {
    let path = q.path.clone();
    let content = blocking(&s.manager, move |m| m.case_file_text(id, &q.path)).await?;
    Ok(Json(serde_json::json!({ "path": path, "content": content })))
}

/// Uma imagem da pasta do chamado, com o tipo tirado dos bytes.
async fn file_image(State(s): State<AppState>, Path(id): Path<Uuid>, Query(q): Query<FileQuery>) -> ApiResult {
    let (mime, bytes) = blocking(&s.manager, move |m| m.case_file_image(id, &q.path)).await?;
    Ok(([("content-type", mime), ("x-content-type-options", "nosniff")], bytes).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MoveBody {
    stage: String,
    #[serde(default)]
    confirm: bool,
}

async fn move_to(State(s): State<AppState>, Path(id): Path<Uuid>, Json(body): Json<MoveBody>) -> ApiResult<Json<CaseView>> {
    let moved = blocking(&s.manager, move |m| m.move_case(id, &body.stage, body.confirm)).await?;
    // Em segundo plano: a etapa já mudou, e a memória pode estar lenta ou fora do ar.
    let manager = s.manager.clone();
    tokio::spawn(async move { cases::remember(&manager, &ai_memory::bin(), id).await });
    Ok(Json(moved))
}

async fn open_chat(State(s): State<AppState>, Path(id): Path<Uuid>, Json(input): Json<CaseChatInput>) -> ApiResult {
    let title = blocking(&s.manager, move |m| m.case(id)).await?.case.title;
    let memory = cases::similar(&s.manager, &ai_memory::bin(), id, &title).await;
    let task: Task = blocking(&s.manager, move |m| m.open_case_chat(id, input, memory)).await?;
    Ok((StatusCode::CREATED, Json(task)).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ContextQuery {
    stage: String,
}

/// O que uma conversa ou um workflow desta etapa recebe das anteriores, para a tela mostrar e preencher as entradas.
async fn context(State(s): State<AppState>, Path(id): Path<Uuid>, Query(q): Query<ContextQuery>) -> ApiResult<Json<String>> {
    let title = blocking(&s.manager, move |m| m.case(id)).await?.case.title;
    let memory = cases::similar(&s.manager, &ai_memory::bin(), id, &title).await;
    Ok(Json(blocking(&s.manager, move |m| m.case_context(id, &q.stage, memory)).await?))
}

async fn add_run(State(s): State<AppState>, Path(id): Path<Uuid>, Json(input): Json<CaseRunInput>) -> ApiResult<Json<CaseView>> {
    Ok(Json(blocking(&s.manager, move |m| m.add_case_run(id, input)).await?))
}

/// «Guardar agora». Com a memória desligada, devolve o chamado como está.
async fn remember(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<CaseView>> {
    match cases::remember(&s.manager, &ai_memory::bin(), id).await? {
        Some(view) => Ok(Json(view)),
        None => Ok(Json(blocking(&s.manager, move |m| m.case(id)).await?)),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StepBody {
    stage: String,
    step: String,
    done: bool,
}

async fn check_step(State(s): State<AppState>, Path(id): Path<Uuid>, Json(body): Json<StepBody>) -> ApiResult<Json<CaseView>> {
    Ok(Json(blocking(&s.manager, move |m| m.check_case_step(id, &body.stage, &body.step, body.done)).await?))
}

#[cfg(test)]
mod tests {
    use av_core::cases::CaseSettings;
    use av_core::{Manager, Store};
    use axum::Router;
    use axum::http::{Method, Request, header};
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use crate::{Config, TEST_TOKEN, router};

    async fn call(app: &Router, method: Method, uri: &str, body: Option<Value>) -> (u16, Value) {
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, "127.0.0.1:7317")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {TEST_TOKEN}"))
            .body(axum::body::Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        let status = resp.status().as_u16();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// Com a memória desligada: ligada, mudar de etapa gravaria no ai-memory de quem roda os testes.
    fn app() -> Router {
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        manager.set_case_settings(CaseSettings { memory: false, ..CaseSettings::default() }).unwrap();
        router(manager, &Config::for_tests())
    }

    #[tokio::test]
    async fn arquivos_do_chamado_so_leitura_e_so_os_da_pasta() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        let root = dir.path().join("casos");
        std::fs::create_dir_all(&root).unwrap();
        manager.set_case_settings(CaseSettings { memory: false, root: root.to_string_lossy().into_owned(), ..CaseSettings::default() }).unwrap();
        let app = router(manager, &Config::for_tests());
        let (_, case) = call(&app, Method::POST, "/api/cases", Some(json!({ "title": "Erro", "folder": "123" }))).await;
        let folder = root.join("123");
        std::fs::create_dir_all(folder.join("1-analise")).unwrap();
        std::fs::write(folder.join("1-analise/resumo.md"), "# Resumo").unwrap();
        std::fs::write(folder.join("print.png"), b"\x89PNG\r\n\x1a\nresto").unwrap();
        std::fs::write(dir.path().join("fora.txt"), "segredo").unwrap();
        let uri = format!("/api/cases/{}", case["id"].as_str().unwrap());

        let (status, file) = call(&app, Method::GET, &format!("{uri}/file?path=1-analise/resumo.md"), None).await;
        assert_eq!((status, file["content"].as_str()), (200, Some("# Resumo")), "{file}");
        for bad in ["../fora.txt", "%2Fetc%2Fpasswd", "1-analise/../../fora.txt", "nao-existe.md"] {
            let (status, body) = call(&app, Method::GET, &format!("{uri}/file?path={bad}"), None).await;
            assert_eq!(status, 400, "{bad}: {body}");
        }
        let resp = app.clone().oneshot(
            Request::builder().uri(format!("{uri}/file-image?path=print.png")).header(header::HOST, "127.0.0.1:7317")
                .header(header::AUTHORIZATION, format!("Bearer {TEST_TOKEN}")).body(axum::body::Body::empty()).unwrap(),
        ).await.unwrap();
        assert_eq!((resp.status().as_u16(), resp.headers()["content-type"].to_str().unwrap()), (200, "image/png"));
        // Texto não vira imagem: o tipo sai dos bytes.
        assert_eq!(call(&app, Method::GET, &format!("{uri}/file-image?path=1-analise/resumo.md"), None).await.0, 400);
    }

    #[tokio::test]
    async fn contexto_e_execucoes_pela_api() {
        let app = app();
        let new = json!({ "title": "PoC de cache", "kind": "poc", "goal": "Cabe em 200 ms?",
            "details": [{ "id": "limits", "name": "Limites", "text": "Dois dias" }] });
        let (_, case) = call(&app, Method::POST, "/api/cases", Some(new)).await;
        let uri = format!("/api/cases/{}", case["id"].as_str().unwrap());
        let run = json!({ "kind": "dify", "stage": "analysis", "target": "app-1", "title": "Resumo", "output": "Cabe, com 120 ms." });
        assert_eq!(call(&app, Method::POST, &format!("{uri}/runs"), Some(run.clone())).await.0, 200);
        let (status, context) = call(&app, Method::GET, &format!("{uri}/context?stage=build"), None).await;
        let context = context.as_str().unwrap();
        assert!(status == 200 && context.contains("Hipótese: Cabe em 200 ms?") && context.contains("Limites: Dois dias") && context.contains("Cabe, com 120 ms."), "{context}");
        // Etapa fora do tipo, conversa registrada por fora e workflow que não existe não entram.
        for (key, value) in [("stage", "deploy"), ("kind", "chat"), ("kind", "workflow")] {
            let mut bad = run.clone();
            bad[key] = json!(value);
            assert_eq!(call(&app, Method::POST, &format!("{uri}/runs"), Some(bad)).await.0, 400, "{value}");
        }
        let chat = json!({ "stage": "analysis", "prompt": "oi", "agent": "claude_code", "cwd": "/etc" });
        assert_eq!(call(&app, Method::POST, &format!("{uri}/chats"), Some(chat)).await.0, 400);
        assert_eq!(call(&app, Method::POST, &format!("{uri}/memory"), None).await.0, 200);
    }

    #[tokio::test]
    async fn comentario_so_vai_a_item_do_proprio_chamado() {
        let app = app();
        let new = json!({ "title": "Erro", "links": [{ "provider": "azure_devops", "id": "226425", "url": "" }] });
        let (_, case) = call(&app, Method::POST, "/api/cases", Some(new)).await;
        let uri = format!("/api/cases/{}/comment", case["id"].as_str().unwrap());
        let (status, body) = call(&app, Method::POST, &uri, Some(json!({ "item": "999", "body": "oi" }))).await;
        assert!(status == 400 && body.to_string().contains("não está ligado a este chamado"), "{body}");
        let (status, _) = call(&app, Method::GET, &uri.replace("/comment", "/item?item=999"), None).await;
        assert_eq!(status, 400);
    }

    #[tokio::test]
    async fn cadastro_etapa_e_confirmacao_pela_api() {
        let app = app();
        let (status, case) = call(&app, Method::POST, "/api/cases", Some(json!({ "title": "Erro ao salvar" }))).await;
        assert_eq!((status, case["stage"].as_str()), (201, Some("analysis")));
        let uri = format!("/api/cases/{}", case["id"].as_str().unwrap());
        let (status, refused) = call(&app, Method::POST, &format!("{uri}/move"), Some(json!({ "stage": "setup" }))).await;
        assert_eq!((status, refused["code"].as_str()), (409, Some("case_incomplete")));
        let (status, moved) = call(&app, Method::POST, &format!("{uri}/move"), Some(json!({ "stage": "setup", "confirm": true }))).await;
        assert_eq!((status, moved["stage"].as_str()), (200, Some("setup")));
        let (_, board) = call(&app, Method::GET, "/api/cases", None).await;
        assert_eq!((board["cases"].as_array().unwrap().len(), board["settings"]["stages"].as_array().unwrap().len()), (1, 5));
        assert_eq!(call(&app, Method::GET, "/api/cases/candidates", None).await.0, 400);
        assert_eq!(call(&app, Method::DELETE, &uri, None).await.0, 204);
        assert_eq!(call(&app, Method::GET, &uri, None).await.0, 404);
    }

    #[tokio::test]
    async fn terminal_abre_na_pasta_do_chamado_e_nas_subpastas_dela() {
        let app = app();
        let root = std::env::temp_dir().join(format!("av-chamados-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let (_, board) = call(&app, Method::GET, "/api/cases", None).await;
        let mut settings = board["settings"].clone();
        settings["root"] = json!(root);
        assert_eq!(call(&app, Method::PUT, "/api/cases/settings", Some(settings)).await.0, 200);
        let (status, case) = call(&app, Method::POST, "/api/cases", Some(json!({ "title": "Erro", "folder": "226425" }))).await;
        assert_eq!(status, 201, "{case}");
        let folder = root.join("226425");
        std::fs::create_dir_all(folder.join("1-analise")).unwrap();
        let shell = |cwd: &std::path::Path| Some(json!({ "agent": null, "cwd": cwd, "session_id": null, "cols": 80, "rows": 24 }));
        for dir in [folder.clone(), folder.join("1-analise")] {
            let (status, info) = call(&app, Method::POST, "/api/terminals", shell(&dir)).await;
            assert_eq!(status, 201, "{info}");
            let id = info["id"].as_str().unwrap();
            assert_eq!(call(&app, Method::POST, &format!("/api/terminals/{id}/close"), None).await.0, 204);
        }
        // A raiz dos chamados não é um chamado, nem a pasta ao lado; `..` não sai pela tangente.
        for dir in [root.clone(), root.join("226425").join("..")] {
            assert_eq!(call(&app, Method::POST, "/api/terminals", shell(&dir)).await.0, 403, "{}", dir.display());
        }
        std::fs::remove_dir_all(root).ok();
    }
}
