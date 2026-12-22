//! Rotas dos workflows (ADR 0054): a biblioteca, as execuções e os rascunhos. As regras ficam no core
//! (`manager/workflows.rs` executa, `manager/workflow_library.rs` lê, grava e adota).
//!
//! - **Escopos** (`scopes.rs`): `workflows:read` lê a lista, as execuções e os rascunhos e valida um texto;
//!   `workflows:run` roda, cancela e retoma. Ler, criar, gravar e apagar o YAML, pedir a aprovação e adotar um rascunho
//!   são só do token mestre (sem linha): mexem em arquivos e o workflow global (criado ou adotado) vira confiável.
//!   Os modelos (`/api/workflow-templates`) são texto embutido: `workflows:read`.
//! - **Criar nunca substitui** um workflow que já existe (`409` `conflict`) e não aprova nada.
//! - **Nada aqui aprova.** Rodar (ou retomar) sem aprovação responde `409` com `code: "needs_approval"`, o id do pedido
//!   e o resumo, e nada roda; aprovar é na tela de Aprovações.
//! - Quem roda: o token mestre e o token com escopo rodam como o usuário; o plugin, com o teto de autonomia dele.
//! - Token de tarefa nunca chega aqui: a tarefa roda workflow pelo MCP, com a trava contra laço.

use std::collections::HashMap;

use av_core::manager::{
    WorkflowApproval, WorkflowDraft, WorkflowEntry, WorkflowFile, WorkflowHistoryFilter, WorkflowOrigin, WorkflowRequest, WorkflowRunDetail,
    WorkflowScope, WorkflowStart, check_workflow,
};
use av_core::store::WorkflowRunFilter;
use av_core::workflows::history::WorkflowHistoryEvent;
use av_core::workflows::templates::{self, WorkflowTemplate};
use av_core::workflows::{Diagnostic, WorkflowRun, WorkflowRunItem, WorkflowRunStatus, has_errors};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use super::{ApiResult, blocking};
use crate::AppState;
use crate::scopes::Caller;

/// Maior corpo: o YAML tem teto de 256 KiB, com folga para o JSON em volta.
const BODY_LIMIT: usize = 512 << 10;

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/workflows", get(list).post(create))
        .route("/api/workflows/validate", post(validate))
        .route("/api/workflows/{name}/yaml", get(read_yaml).put(save_yaml).delete(delete_yaml))
        .route("/api/workflow-templates", get(templates))
        .route("/api/workflows/{name}/run", post(run))
        .route("/api/workflows/{name}/approval", post(request_approval))
        .route("/api/workflow-runs", get(runs))
        .route("/api/workflow-runs/{id}", get(run_detail))
        .route("/api/workflow-runs/{id}/cancel", post(cancel))
        .route("/api/workflow-runs/{id}/resume", post(resume))
        .route("/api/workflow-history", get(history))
        .route("/api/workflow-drafts", get(drafts))
        .route("/api/workflow-drafts/{name}/adopt", post(adopt))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

#[derive(Deserialize)]
struct ProjectQuery {
    #[serde(default)]
    project: Option<Uuid>,
    /// Os de todos os projetos, além dos globais (a lista única da tela Automações). Vale no lugar de `project`.
    #[serde(default)]
    all: bool,
}

/// Quem pede a execução, a partir de quem chama a rota.
fn origin(caller: &Caller) -> WorkflowOrigin {
    match caller {
        Caller::Plugin { max_autonomy, .. } => WorkflowOrigin::Terminal(*max_autonomy),
        Caller::Master | Caller::External { .. } => WorkflowOrigin::User,
    }
}

/// O que o portão respondeu: `200` com a execução, ou `409` `needs_approval` com o pedido e o resumo.
fn started(start: WorkflowStart) -> Response {
    match start {
        WorkflowStart::Started { run } => Json(json!({ "status": "started", "run": run })).into_response(),
        WorkflowStart::NeedsApproval { approval, summary } => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "o workflow precisa de aprovação na tela de Aprovações antes de rodar",
                "code": "needs_approval",
                "status": "needs_approval",
                "approval": approval,
                "summary": summary,
            })),
        )
            .into_response(),
    }
}

async fn list(State(s): State<AppState>, Query(q): Query<ProjectQuery>) -> ApiResult<Json<Vec<WorkflowEntry>>> {
    Ok(Json(blocking(&s.manager, move |m| if q.all { m.workflow_library_all() } else { m.workflow_library(q.project) }).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ValidateBody {
    source: String,
    /// O nome do arquivo, para conferir o `name` de dentro.
    #[serde(default)]
    name: Option<String>,
}

#[derive(Serialize)]
struct Validation {
    ok: bool,
    diagnostics: Vec<Diagnostic>,
}

async fn validate(Json(body): Json<ValidateBody>) -> Json<Validation> {
    let diagnostics = check_workflow(body.name.as_deref(), &body.source);
    Json(Validation { ok: !has_errors(&diagnostics), diagnostics })
}

/// O YAML de um workflow com os problemas e a aprovação.
#[derive(Serialize)]
struct YamlView {
    name: String,
    scope: WorkflowScope,
    subject: String,
    source: String,
    diagnostics: Vec<Diagnostic>,
    approval: WorkflowApproval,
}

fn yaml_view(m: &av_core::Manager, project: Option<Uuid>, file: WorkflowFile) -> Result<YamlView, av_core::ManagerError> {
    let approval = m.workflow_approval(project, &file)?;
    let diagnostics = check_workflow(Some(&file.name), &file.source);
    Ok(YamlView { name: file.name, scope: file.scope, subject: file.subject, source: file.source, diagnostics, approval })
}

async fn read_yaml(State(s): State<AppState>, Path(name): Path<String>, Query(q): Query<ProjectQuery>) -> ApiResult<Json<YamlView>> {
    let view = blocking(&s.manager, move |m| {
        let file = m.workflow_source(q.project, &name)?;
        yaml_view(m, q.project, file)
    })
    .await?;
    Ok(Json(view))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveBody {
    source: String,
    /// Onde gravar; sem ele, no projeto quando há `?project=`, senão na pasta global.
    #[serde(default)]
    scope: Option<WorkflowScope>,
}

async fn save_yaml(
    State(s): State<AppState>,
    Path(name): Path<String>,
    Query(q): Query<ProjectQuery>,
    Json(body): Json<SaveBody>,
) -> ApiResult<Json<YamlView>> {
    let scope = body.scope.unwrap_or(if q.project.is_some() { WorkflowScope::Project } else { WorkflowScope::Global });
    let view = blocking(&s.manager, move |m| {
        let file = m.save_workflow(q.project, scope, &name, &body.source)?;
        yaml_view(m, q.project, file)
    })
    .await?;
    Ok(Json(view))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateBody {
    name: String,
    #[serde(default)]
    project: Option<Uuid>,
    /// Onde criar; sem ele, no projeto quando há `project`, senão na pasta global.
    #[serde(default)]
    scope: Option<WorkflowScope>,
    /// O modelo de partida (`GET /api/workflow-templates`); sem ele e sem `source`, o em branco.
    #[serde(default)]
    template: Option<String>,
    /// O texto (duplicar, colar); não vai junto com `template`.
    #[serde(default)]
    source: Option<String>,
}

async fn create(State(s): State<AppState>, Json(body): Json<CreateBody>) -> ApiResult<(StatusCode, Json<YamlView>)> {
    let scope = body.scope.unwrap_or(if body.project.is_some() { WorkflowScope::Project } else { WorkflowScope::Global });
    let source = match (body.template, body.source) {
        (Some(_), Some(_)) => return Err(super::error(StatusCode::BAD_REQUEST, "envie `template` ou `source`, não os dois").into()),
        (None, Some(source)) => source,
        (template, None) => {
            let id = template.unwrap_or_else(|| templates::BLANK_TEMPLATE.to_owned());
            templates::template_source(&id, &body.name)
                .ok_or_else(|| super::error(StatusCode::BAD_REQUEST, &format!("modelo de workflow desconhecido: {id}")))?
        }
    };
    let project = body.project;
    let view = blocking(&s.manager, move |m| {
        let file = m.create_workflow(project, scope, &body.name, &source)?;
        yaml_view(m, project, file)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[derive(Deserialize)]
struct DeleteQuery {
    #[serde(default)]
    project: Option<Uuid>,
    #[serde(default)]
    scope: Option<WorkflowScope>,
}

async fn delete_yaml(State(s): State<AppState>, Path(name): Path<String>, Query(q): Query<DeleteQuery>) -> ApiResult<StatusCode> {
    let scope = q.scope.unwrap_or(if q.project.is_some() { WorkflowScope::Project } else { WorkflowScope::Global });
    blocking(&s.manager, move |m| m.delete_workflow(q.project, scope, &name)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn templates() -> Json<Vec<WorkflowTemplate>> {
    Json(templates::templates())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RunBody {
    project: Uuid,
    #[serde(default)]
    inputs: HashMap<String, String>,
    /// Nomes de `POST /api/attachments`: o primeiro passo `agent` os recebe.
    #[serde(default)]
    attachments: Vec<String>,
}

async fn run(State(s): State<AppState>, caller: Caller, Path(name): Path<String>, Json(body): Json<RunBody>) -> ApiResult {
    let request = WorkflowRequest { project: body.project, name, inputs: body.inputs, origin: origin(&caller) };
    Ok(started(blocking(&s.manager, move |m| m.run_workflow_with(request, &body.attachments)).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApprovalBody {
    project: Uuid,
}

async fn request_approval(State(s): State<AppState>, Path(name): Path<String>, Json(body): Json<ApprovalBody>) -> ApiResult<Json<WorkflowApproval>> {
    Ok(Json(blocking(&s.manager, move |m| m.request_workflow_approval(body.project, &name)).await?))
}

#[derive(Deserialize)]
struct RunsQuery {
    #[serde(default)]
    project: Option<Uuid>,
    #[serde(default)]
    status: Option<WorkflowRunStatus>,
    #[serde(default)]
    limit: Option<usize>,
    /// Só as que o agendamento disparou.
    #[serde(default)]
    schedule: Option<Uuid>,
    /// Só as que os gatilhos do bot dispararam.
    #[serde(default)]
    bot: Option<Uuid>,
    /// Só as que a tarefa pediu (a conversa, a coordenadora).
    #[serde(default)]
    task: Option<Uuid>,
}

/// As execuções, com o andamento dos passos de cada uma.
async fn runs(State(s): State<AppState>, Query(q): Query<RunsQuery>) -> ApiResult<Json<Vec<WorkflowRunItem>>> {
    let filter = WorkflowRunFilter { project: q.project, status: q.status, limit: q.limit, schedule: q.schedule, bot: q.bot, task: q.task };
    Ok(Json(blocking(&s.manager, move |m| m.workflow_run_items(&filter)).await?))
}

async fn run_detail(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<WorkflowRunDetail>> {
    Ok(Json(blocking(&s.manager, move |m| m.workflow_run(id)).await?))
}

async fn cancel(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<WorkflowRun>> {
    Ok(Json(blocking(&s.manager, move |m| m.cancel_workflow_run(id)).await?))
}

async fn resume(State(s): State<AppState>, caller: Caller, Path(id): Path<Uuid>) -> ApiResult {
    let origin = origin(&caller);
    Ok(started(blocking(&s.manager, move |m| m.resume_workflow_run(id, origin)).await?))
}

#[derive(Deserialize)]
struct HistoryQuery {
    #[serde(default)]
    project: Option<Uuid>,
    /// Deixa de fora o que é mais velho que esta data.
    #[serde(default)]
    since: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(default)]
    limit: Option<usize>,
}

/// O histórico: aprovações, recusas, execuções, cancelamentos e respostas às confirmações, montado do que o banco já
/// guarda.
async fn history(State(s): State<AppState>, Query(q): Query<HistoryQuery>) -> ApiResult<Json<Vec<WorkflowHistoryEvent>>> {
    let filter = WorkflowHistoryFilter { project: q.project, since: q.since, limit: q.limit };
    Ok(Json(blocking(&s.manager, move |m| m.workflow_history(&filter)).await?))
}

async fn drafts(State(s): State<AppState>, Query(q): Query<ProjectQuery>) -> ApiResult<Json<Vec<WorkflowDraft>>> {
    Ok(Json(blocking(&s.manager, move |m| if q.all { m.workflow_drafts_all() } else { m.workflow_drafts(q.project) }).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AdoptBody {
    #[serde(default)]
    project: Option<Uuid>,
    /// De qual lugar é o rascunho; sem ele, do projeto quando há `project`, senão o global.
    #[serde(default)]
    scope: Option<WorkflowScope>,
}

async fn adopt(State(s): State<AppState>, Path(name): Path<String>, Json(body): Json<AdoptBody>) -> ApiResult<Json<YamlView>> {
    let scope = body.scope.unwrap_or(if body.project.is_some() { WorkflowScope::Project } else { WorkflowScope::Global });
    let project = body.project;
    let view = blocking(&s.manager, move |m| {
        let file = m.adopt_workflow_draft(project, scope, &name)?;
        yaml_view(m, project, file)
    })
    .await?;
    Ok(Json(view))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use serde_json::{Value, json};
    use tower::ServiceExt;
    use uuid::Uuid;

    use crate::{Config, TEST_TOKEN, router};

    const YAML: &str = "version: 3\nname: revisar\ninputs:\n  - {id: alvo, type: string, required: true}\nsteps:\n  - {id: ler, agent: claude, prompt: \"leia {{ inputs.alvo }}\", permission: read-only}\n";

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

    /// Um daemon com um projeto que tem o workflow `revisar` (sem aprovação) e um rascunho `novo`.
    struct Setup {
        app: axum::Router,
        manager: av_core::Manager,
        project: Uuid,
        dir: tempfile::TempDir,
        _data: tempfile::TempDir,
    }

    fn setup() -> Setup {
        let dir = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let manager = av_core::Manager::new(av_core::Store::in_memory().unwrap()).unwrap();
        manager.set_workflows_dir(data.path().join("workflows"));
        let project = manager.add_project(&dir.path().to_string_lossy(), Some("p".into())).unwrap().id;
        let folder = dir.path().join(".agent-vision/workflows");
        std::fs::create_dir_all(folder.join("drafts")).unwrap();
        std::fs::write(folder.join("revisar.yaml"), YAML).unwrap();
        std::fs::write(folder.join("drafts/novo.yaml"), YAML.replace("name: revisar", "name: novo")).unwrap();
        Setup { app: router(manager.clone(), &Config::for_tests()), manager, project, dir, _data: data }
    }

    async fn scoped(app: &axum::Router, scopes: &[&str]) -> String {
        let (status, created) = send(app, "POST", "/api/tokens", TEST_TOKEN, Some(json!({ "name": "ci", "scopes": scopes }))).await;
        assert!(status.is_success(), "{created}");
        created["token"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn criar_e_apagar_so_pelo_mestre_e_sem_substituir() {
        let s = setup();
        let p = s.project;
        let reader = scoped(&s.app, &["workflows:read", "workflows:run"]).await;
        let (status, list) = send(&s.app, "GET", "/api/workflow-templates", &reader, None).await;
        assert_eq!((status, &list[0]["id"]), (StatusCode::OK, &json!("em-branco")), "{list}");
        assert!(list.as_array().unwrap().iter().any(|t| t["kinds"].as_array().unwrap().contains(&json!("http"))), "{list}");

        // Token com escopo não cria nem apaga.
        let body = json!({ "name": "novo-fluxo", "project": p, "template": "com-confirmacao" });
        let (status, _) = send(&s.app, "POST", "/api/workflows", &reader, Some(body.clone())).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (status, _) = send(&s.app, "DELETE", &format!("/api/workflows/revisar/yaml?project={p}"), &reader, None).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(s.dir.path().join(".agent-vision/workflows/revisar.yaml").exists());

        let (status, created) = send(&s.app, "POST", "/api/workflows", TEST_TOKEN, Some(body.clone())).await;
        assert_eq!((status, &created["scope"], &created["approval"]["state"]), (StatusCode::CREATED, &json!("project"), &json!("needs_approval")), "{created}");
        assert!(created["source"].as_str().unwrap().contains("name: novo-fluxo"), "{created}");
        assert_eq!(created["diagnostics"].as_array().map(|d| d.iter().filter(|d| d["severity"] == "error").count()), Some(0), "{created}");
        let (status, again) = send(&s.app, "POST", "/api/workflows", TEST_TOKEN, Some(body)).await;
        assert_eq!((status, again["code"].as_str()), (StatusCode::CONFLICT, Some("conflict")), "{again}");
        let (status, _) = send(&s.app, "POST", "/api/workflows", TEST_TOKEN, Some(json!({ "name": "x", "project": p, "template": "nenhum" }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let both = json!({ "name": "x", "project": p, "template": "em-branco", "source": YAML });
        assert_eq!(send(&s.app, "POST", "/api/workflows", TEST_TOKEN, Some(both)).await.0, StatusCode::BAD_REQUEST);

        // Duplicar: o texto de outro, com o nome trocado; o global vai para a pasta de dados.
        let copy = json!({ "name": "copia", "scope": "global", "source": YAML });
        let (status, copied) = send(&s.app, "POST", "/api/workflows", TEST_TOKEN, Some(copy)).await;
        assert_eq!((status, &copied["scope"], &copied["approval"]["state"]), (StatusCode::CREATED, &json!("global"), &json!("approved")), "{copied}");
        assert!(copied["source"].as_str().unwrap().contains("name: copia"));

        let (status, _) = send(&s.app, "DELETE", &format!("/api/workflows/novo-fluxo/yaml?project={p}"), TEST_TOKEN, None).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert!(!s.dir.path().join(".agent-vision/workflows/novo-fluxo.yaml").exists());
        let (status, _) = send(&s.app, "DELETE", "/api/workflows/copia/yaml?scope=global", TEST_TOKEN, None).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let (status, _) = send(&s.app, "DELETE", &format!("/api/workflows/novo-fluxo/yaml?project={p}"), TEST_TOKEN, None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "já saiu");
    }

    #[tokio::test]
    async fn validar_texto_aponta_erro_com_linha() {
        let s = setup();
        let (status, body) =
            send(&s.app, "POST", "/api/workflows/validate", TEST_TOKEN, Some(json!({ "source": "version: 3\nname: x\nstepz: []\n" }))).await;
        assert_eq!((status, body["ok"].as_bool()), (StatusCode::OK, Some(false)), "{body}");
        let wrong = body["diagnostics"].as_array().unwrap().iter().find(|d| d["code"] == "unknown_field").unwrap();
        assert_eq!((&wrong["severity"], &wrong["line"], &wrong["col"]), (&json!("error"), &json!(3), &json!(1)), "{body}");
        assert_eq!(wrong["fix"], "Troque por `steps`.");
        let (_, ok) = send(&s.app, "POST", "/api/workflows/validate", TEST_TOKEN, Some(json!({ "source": YAML, "name": "revisar" }))).await;
        assert_eq!(ok["ok"], true, "{ok}");
        let (_, renamed) = send(&s.app, "POST", "/api/workflows/validate", TEST_TOKEN, Some(json!({ "source": YAML, "name": "outro" }))).await;
        assert!(renamed["diagnostics"].as_array().unwrap().iter().any(|d| d["code"] == "name_mismatch"), "{renamed}");
    }

    #[tokio::test]
    async fn rodar_sem_aprovacao_da_409_com_o_resumo_e_a_lista_mostra_o_pedido() {
        let s = setup();
        let p = s.project;
        let (status, list) = send(&s.app, "GET", &format!("/api/workflows?project={p}"), TEST_TOKEN, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!((&list[0]["name"], &list[0]["scope"], &list[0]["approval"]["state"]), (&json!("revisar"), &json!("project"), &json!("needs_approval")));
        assert_eq!(list[0]["inputs"][0]["id"], "alvo");

        let uri = "/api/workflows/revisar/run";
        let (status, body) = send(&s.app, "POST", uri, TEST_TOKEN, Some(json!({ "project": p, "inputs": { "alvo": "x" } }))).await;
        assert_eq!((status, &body["code"]), (StatusCode::CONFLICT, &json!("needs_approval")), "{body}");
        assert_eq!(body["summary"]["steps"][0]["name"], "ler");
        let approval = body["approval"].as_str().unwrap().to_owned();
        let (_, list) = send(&s.app, "GET", &format!("/api/workflows?project={p}"), TEST_TOKEN, None).await;
        assert_eq!((&list[0]["approval"]["state"], list[0]["approval"]["approval"].as_str()), (&json!("pending"), Some(approval.as_str())));
        assert!(s.manager.workflow_runs(&Default::default()).unwrap().is_empty(), "nada rodou");

        // Entrada que falta é recusada antes do portão.
        let (status, _) = send(&s.app, "POST", uri, TEST_TOKEN, Some(json!({ "project": p }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn yaml_le_grava_e_pede_aprovacao_so_pelo_mestre() {
        let s = setup();
        let p = s.project;
        let uri = format!("/api/workflows/revisar/yaml?project={p}");
        let (status, view) = send(&s.app, "GET", &uri, TEST_TOKEN, None).await;
        assert_eq!((status, view["source"].as_str(), &view["scope"]), (StatusCode::OK, Some(YAML), &json!("project")));
        let changed = format!("{YAML}# nota\n");
        let (status, saved) = send(&s.app, "PUT", &uri, TEST_TOKEN, Some(json!({ "source": changed }))).await;
        assert_eq!(status, StatusCode::OK, "{saved}");
        assert_eq!(std::fs::read_to_string(s.dir.path().join(".agent-vision/workflows/revisar.yaml")).unwrap(), changed);
        let (status, asked) =
            send(&s.app, "POST", "/api/workflows/revisar/approval", TEST_TOKEN, Some(json!({ "project": p }))).await;
        assert_eq!((status, &asked["state"]), (StatusCode::OK, &json!("pending")), "{asked}");

        let all = scoped(&s.app, &["workflows:read", "workflows:run"]).await;
        for (method, uri, body) in [
            ("GET", uri.clone(), None),
            ("PUT", uri.clone(), Some(json!({ "source": YAML }))),
            ("POST", "/api/workflows/revisar/approval".to_owned(), Some(json!({ "project": p }))),
        ] {
            let (status, body) = send(&s.app, method, &uri, &all, body).await;
            assert_eq!((status, body["code"].as_str()), (StatusCode::FORBIDDEN, Some("forbidden")), "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn rascunho_adotar_so_pelo_mestre() {
        let s = setup();
        let p = s.project;
        let (status, drafts) = send(&s.app, "GET", &format!("/api/workflow-drafts?project={p}"), TEST_TOKEN, None).await;
        assert_eq!((status, &drafts[0]["name"], &drafts[0]["exists"]), (StatusCode::OK, &json!("novo"), &json!(false)), "{drafts}");
        let adopt = "/api/workflow-drafts/novo/adopt";
        let body = json!({ "project": p });

        // Token de tarefa e token com escopo não adotam.
        let task = s.manager.issue_task_token_for_tests(Uuid::new_v4());
        let (status, _) = send(&s.app, "POST", adopt, &task, Some(body.clone())).await;
        assert!(matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN), "{status}");
        let reader = scoped(&s.app, &["workflows:read", "workflows:run"]).await;
        let (status, _) = send(&s.app, "GET", &format!("/api/workflow-drafts?project={p}"), &reader, None).await;
        assert_eq!(status, StatusCode::OK);
        let (status, _) = send(&s.app, "POST", adopt, &reader, Some(body.clone())).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(s.dir.path().join(".agent-vision/workflows/drafts/novo.yaml").exists(), "nada foi adotado");

        let (status, adopted) = send(&s.app, "POST", adopt, TEST_TOKEN, Some(body.clone())).await;
        assert_eq!((status, &adopted["scope"], &adopted["approval"]["state"]), (StatusCode::OK, &json!("project"), &json!("needs_approval")), "{adopted}");
        assert!(s.dir.path().join(".agent-vision/workflows/novo.yaml").exists());
        let (status, _) = send(&s.app, "POST", adopt, TEST_TOKEN, Some(body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "o rascunho saiu");
    }

    #[tokio::test]
    async fn execucoes_com_escopo_listam_cancelam_e_retomam() {
        let s = setup();
        let p = s.project;
        s.manager.set_approval_policy(p, av_core::approvals::ApprovalPolicy::Never).unwrap();
        let runner = scoped(&s.app, &["workflows:read", "workflows:run"]).await;
        let reader = scoped(&s.app, &["workflows:read"]).await;
        let (status, _) = send(&s.app, "POST", "/api/workflows/revisar/run", &reader, Some(json!({ "project": p, "inputs": { "alvo": "x" } }))).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "ler não roda");
        let (status, body) = send(&s.app, "POST", "/api/workflows/revisar/run", &runner, Some(json!({ "project": p, "inputs": { "alvo": "x" } }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "a política recusa: {body}");

        // Um workflow só com a confirmação: roda sem CLI e para esperando a pessoa.
        let confirm = "version: 3\nname: confirmar\nsteps:\n  - {id: ok, type: confirm, message: Pode?}\n";
        std::fs::write(s.dir.path().join(".agent-vision/workflows/confirmar.yaml"), confirm).unwrap();
        s.manager.set_approval_policy(p, av_core::approvals::ApprovalPolicy::Always).unwrap();
        let (status, started) = send(&s.app, "POST", "/api/workflows/confirmar/run", &runner, Some(json!({ "project": p }))).await;
        assert_eq!((status, &started["status"]), (StatusCode::OK, &json!("started")), "{started}");
        let id = started["run"]["id"].as_str().unwrap().to_owned();
        let (status, list) = send(&s.app, "GET", &format!("/api/workflow-runs?project={p}&status=waiting_human"), &reader, None).await;
        assert_eq!((status, list.as_array().map(Vec::len)), (StatusCode::OK, Some(1)), "{list}");
        let (status, detail) = send(&s.app, "GET", &format!("/api/workflow-runs/{id}"), &reader, None).await;
        assert_eq!((status, &detail["run"]["workflow"], &detail["steps"][0]["step"]), (StatusCode::OK, &json!("confirmar"), &json!("ok")));
        assert!(detail["steps"][0]["pending"].is_string(), "a confirmação abriu a pendência: {detail}");
        // A lista traz quem pediu e o andamento dos passos.
        assert_eq!((&list[0]["origin"], &list[0]["progress"]["total"], &list[0]["progress"]["running"]), (&json!("user"), &json!(1), &json!(["ok"])));
        let (status, _) = send(&s.app, "POST", &format!("/api/workflow-runs/{id}/cancel"), &reader, None).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (status, cancelled) = send(&s.app, "POST", &format!("/api/workflow-runs/{id}/cancel"), &runner, None).await;
        assert_eq!((status, &cancelled["status"]), (StatusCode::OK, &json!("cancelled")), "{cancelled}");
        let (status, _) = send(&s.app, "POST", &format!("/api/workflow-runs/{id}/cancel"), &runner, None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "já terminou");
        // Retomar passa pelo mesmo portão: com a política `never`, recusa.
        s.manager.set_approval_policy(p, av_core::approvals::ApprovalPolicy::Never).unwrap();
        let (status, body) = send(&s.app, "POST", &format!("/api/workflow-runs/{id}/resume"), &runner, None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        s.manager.set_approval_policy(p, av_core::approvals::ApprovalPolicy::Always).unwrap();
        let (status, resumed) = send(&s.app, "POST", &format!("/api/workflow-runs/{id}/resume"), &runner, None).await;
        assert_eq!((status, &resumed["run"]["resumed_from"]), (StatusCode::OK, &json!(id)), "{resumed}");
        let (status, _) = send(&s.app, "GET", "/api/workflow-runs?status=talvez", &reader, None).await;
        assert!(status.is_client_error());

        // O histórico (só leitura) vê as execuções, o cancelamento e a confirmação cancelada junto.
        let (status, history) = send(&s.app, "GET", &format!("/api/workflow-history?project={p}"), &reader, None).await;
        assert_eq!(status, StatusCode::OK, "{history}");
        let kinds: Vec<&str> = history.as_array().unwrap().iter().filter_map(|e| e["kind"].as_str()).collect();
        for kind in ["run_started", "run_cancelled", "confirm_cancelled"] {
            assert!(kinds.contains(&kind), "falta {kind} em {kinds:?}");
        }
        let (status, _) = send(&s.app, "GET", "/api/workflow-history?since=2999-01-01T00:00:00Z", &reader, None).await;
        assert_eq!(status, StatusCode::OK);
    }
}
