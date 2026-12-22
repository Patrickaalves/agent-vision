//! Rotas de deploy e ambientes (ADR 0060). As regras ficam em `crate::environments` e `av_core::environments`.
//!
//! - **Só o token mestre** (sem linha em `scopes.rs`): elas usam o login do usuário no ArgoCD, na AWS e no GitHub.
//! - Gerar e enviar conferem que o serviço ainda é o que a tela mostrava (`repo` e `branch` no corpo): o cadastro pode
//!   ter mudado em outra janela depois da confirmação.

use av_core::ManagerError;
use av_core::cases::{CaseRunKind, CaseView};
use av_core::environments::{
    Builds, CaseService, Connector, DetectedEnvironments, EnvironmentSettings, EnvironmentVersions, LogPage, LogQuery, PostmanFiles, postman_text,
};
use av_core::jobs::JobSpec;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiResult, blocking, off_runtime};
use crate::AppState;
use crate::environments::{PostmanRun, record};

/// O job de uma coleção do Postman; o alvo é o chamado.
const POSTMAN_JOB: &str = "postman.run";

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/environments", get(settings).put(save))
        .route("/api/environments/test", post(test))
        .route("/api/environments/detect", post(detect))
        .route("/api/environments/aws-profiles", get(aws_profiles))
        .route("/api/environments/log-groups", get(log_groups))
        .route("/api/cases/{id}/services", put(set_services))
        .route("/api/cases/{id}/services/{index}/builds", get(builds))
        .route("/api/cases/{id}/services/{index}/versions", get(versions))
        .route("/api/cases/{id}/services/{index}/logs", post(logs))
        .route("/api/cases/{id}/services/{index}/snapshot", post(snapshot))
        .route("/api/cases/{id}/services/{index}/deploy", post(deploy))
        .route("/api/cases/{id}/postman", get(postman_files).post(postman_run))
}

/// O erro de uma ferramenta de fora, com o motivo que ela deu.
fn refused(message: String) -> ManagerError {
    ManagerError::Invalid(message)
}

async fn view(s: &AppState, settings: EnvironmentSettings) -> ApiResult<Json<Value>> {
    let environments = s.environments.clone();
    let connectors = off_runtime(move || environments.status()).await?;
    Ok(Json(json!({ "settings": settings, "connectors": connectors })))
}

async fn settings(State(s): State<AppState>) -> ApiResult<Json<Value>> {
    let settings = blocking(&s.manager, |m| m.environment_settings()).await?;
    view(&s, settings).await
}

async fn save(State(s): State<AppState>, Json(body): Json<EnvironmentSettings>) -> ApiResult<Json<Value>> {
    let settings = blocking(&s.manager, move |m| m.save_environment_settings(body)).await?;
    view(&s, settings).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TestBody {
    connector: Connector,
    settings: EnvironmentSettings,
}

async fn test(State(s): State<AppState>, Json(body): Json<TestBody>) -> ApiResult<Json<Value>> {
    let settings = body.settings.normalized().map_err(refused)?;
    let account = s.environments.test(body.connector, &settings).await.map_err(refused)?;
    Ok(Json(json!({ "account": account })))
}

/// Com a configuração da tela, ainda não salva; devolve sugestões, que o usuário revisa e salva.
async fn detect(State(s): State<AppState>, Json(body): Json<EnvironmentSettings>) -> ApiResult<Json<DetectedEnvironments>> {
    // Um ambiente pela metade na tela não impede a busca.
    let settings = EnvironmentSettings { environments: Vec::new(), ..body }.normalized().map_err(refused)?;
    Ok(Json(s.environments.detect(&settings).await.map_err(refused)?))
}

async fn aws_profiles(State(s): State<AppState>) -> ApiResult<Json<Vec<String>>> {
    Ok(Json(s.environments.aws_profiles().await.map_err(refused)?))
}

#[derive(Deserialize)]
struct GroupsQuery {
    environment: String,
}

async fn log_groups(State(s): State<AppState>, Query(q): Query<GroupsQuery>) -> ApiResult<Json<Vec<String>>> {
    let settings = blocking(&s.manager, |m| m.environment_settings()).await?;
    Ok(Json(s.environments.log_groups(&settings, &q.environment).await.map_err(refused)?))
}

async fn set_services(State(s): State<AppState>, Path(id): Path<Uuid>, Json(body): Json<Vec<CaseService>>) -> ApiResult<Json<CaseView>> {
    Ok(Json(blocking(&s.manager, move |m| m.set_case_services(id, body)).await?))
}

async fn read(s: &AppState, id: Uuid, index: usize) -> Result<(EnvironmentSettings, CaseService), ManagerError> {
    blocking(&s.manager, move |m| {
        let service = m.case(id)?.case.services.into_iter().nth(index).ok_or_else(|| refused("o chamado não tem este serviço".into()))?;
        Ok((m.environment_settings()?, service))
    })
    .await
}

async fn builds(State(s): State<AppState>, Path((id, index)): Path<(Uuid, usize)>) -> ApiResult<Json<Builds>> {
    let (settings, service) = read(&s, id, index).await?;
    Ok(Json(s.environments.builds(&settings, &service).await))
}

#[derive(Deserialize)]
struct VersionsQuery {
    #[serde(default)]
    fresh: bool,
}

async fn versions(
    State(s): State<AppState>,
    Path((id, index)): Path<(Uuid, usize)>,
    Query(q): Query<VersionsQuery>,
) -> ApiResult<Json<Vec<EnvironmentVersions>>> {
    let (settings, service) = read(&s, id, index).await?;
    Ok(Json(s.environments.versions(&settings, &service, q.fresh).await))
}

async fn logs(State(s): State<AppState>, Path((id, index)): Path<(Uuid, usize)>, Json(query): Json<LogQuery>) -> ApiResult<Json<LogPage>> {
    let (settings, service) = read(&s, id, index).await?;
    Ok(Json(s.environments.logs(&settings, &service, query).await.map_err(refused)?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PipelineBody {
    repo: String,
    branch: String,
    #[serde(default)]
    environment: String,
}

async fn confirmed(s: &AppState, id: Uuid, index: usize, body: &PipelineBody) -> Result<(EnvironmentSettings, CaseService), ManagerError> {
    let (settings, service) = read(s, id, index).await?;
    if service.repo != body.repo || service.branch != body.branch {
        return Err(ManagerError::Conflict("o serviço mudou desde que a tela abriu; confira e peça de novo".into()));
    }
    Ok((settings, service))
}

async fn snapshot(State(s): State<AppState>, Path((id, index)): Path<(Uuid, usize)>, Json(body): Json<PipelineBody>) -> ApiResult {
    let (settings, service) = confirmed(&s, id, index, &body).await?;
    s.environments.snapshot(&settings, &service).await.map_err(refused)?;
    let text = format!("Snapshot pedida à esteira de {} no branch {}.", service.repo, service.branch);
    record(&s.manager, id, CaseRunKind::Deploy, service.repo.clone(), format!("Snapshot de {}", service.repo), text).await;
    Ok(StatusCode::ACCEPTED.into_response())
}

async fn deploy(State(s): State<AppState>, Path((id, index)): Path<(Uuid, usize)>, Json(body): Json<PipelineBody>) -> ApiResult {
    let (settings, service) = confirmed(&s, id, index, &body).await?;
    s.environments.deploy(&settings, &service, &body.environment).await.map_err(refused)?;
    let text = format!(
        "Envio de {} (branch {}) para {} pedido à esteira. Isto é o pedido: a versão no ar é a que a aba Ambientes mostra.",
        service.repo, service.branch, body.environment
    );
    let title = format!("{} para {}", service.repo, body.environment);
    record(&s.manager, id, CaseRunKind::Deploy, body.environment, title, text).await;
    Ok(StatusCode::ACCEPTED.into_response())
}

async fn postman_files(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<PostmanFiles>> {
    Ok(Json(blocking(&s.manager, move |m| m.case_postman_files(id)).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PostmanBody {
    collection: String,
    #[serde(default)]
    environment: Option<String>,
    /// O nome do segredo no cofre, e a variável da coleção que o recebe.
    #[serde(default)]
    secret: Option<String>,
    #[serde(default)]
    variable: Option<String>,
}

async fn postman_run(State(s): State<AppState>, Path(id): Path<Uuid>, Json(body): Json<PostmanBody>) -> ApiResult {
    let vault = s.vault.clone();
    let title = body.collection.rsplit('/').next().unwrap_or_default().trim_end_matches(".json").to_owned();
    let (file, run) = blocking(&s.manager, move |m| {
        if !m.environment_settings()?.postman {
            return Err(refused("o Postman está desligado nas integrações".into()));
        }
        let secret = match body.secret.filter(|name| !name.is_empty()) {
            Some(name) => {
                let variable = body.variable.unwrap_or_default().trim().to_owned();
                if variable.is_empty() || variable.len() > 100 {
                    return Err(refused("diga em que variável da coleção o segredo entra".into()));
                }
                Some((variable, vault.get(&name).map_err(|e| refused(e.to_string()))?))
            }
            None => None,
        };
        let collection = m.case_file_text(id, &body.collection)?;
        let environment = body.environment.filter(|f| !f.is_empty()).map(|file| m.case_file_text(id, &file)).transpose()?;
        Ok((body.collection, PostmanRun { title, collection, environment, secret }))
    })
    .await?;
    let spec = JobSpec::new(POSTMAN_JOB, id.to_string()).cancellable().subject(run.title.clone());
    let (environments, manager) = (s.environments.clone(), s.manager.clone());
    let response: Response = super::jobs::accepted(s.manager.start_job(spec, move |job| async move {
        let report = environments.postman(run, || job.is_cancelled()).await.map_err(refused)?;
        let title = format!("{} ({} de {} passaram)", report.collection, report.passed, report.passed + report.failed);
        record(&manager, id, CaseRunKind::Postman, file, title, postman_text(&report)).await;
        Ok(Some(json!(report)))
    }));
    Ok(response)
}

#[cfg(test)]
mod tests {
    use av_core::cases::CaseSettings;
    use av_core::{Manager, Store};
    use axum::http::{Method, Request, header};
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use crate::{Config, TEST_TOKEN, router};

    async fn call(app: &axum::Router, method: Method, uri: &str, body: Option<Value>) -> (u16, Value) {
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

    #[tokio::test]
    async fn configuracao_servicos_e_recusas_pela_api() {
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        manager.set_case_settings(CaseSettings { memory: false, ..CaseSettings::default() }).unwrap();
        let app = router(manager.clone(), &Config::for_tests());
        let (status, saved) = call(&app, Method::GET, "/api/environments", None).await;
        assert_eq!((status, saved["settings"]["argocd"].as_bool(), saved["connectors"].as_array().unwrap().len()), (200, Some(false), 4));
        let mut settings = saved["settings"].clone();
        settings["environments"] = json!([{ "name": "prod", "production": true, "deploy_value": "prod" }]);
        assert_eq!(call(&app, Method::PUT, "/api/environments", Some(settings.clone())).await.0, 200);
        settings["environments"][0]["aws_profile"] = json!("--x");
        assert_eq!(call(&app, Method::PUT, "/api/environments", Some(settings)).await.0, 400);

        let (_, case) = call(&app, Method::POST, "/api/cases", Some(json!({ "title": "Erro ao salvar" }))).await;
        let uri = format!("/api/cases/{}", case["id"].as_str().unwrap());
        let service = json!([{ "repo": "org/app", "branch": "main", "image": "org/app", "product": "" }]);
        let (status, changed) = call(&app, Method::PUT, &format!("{uri}/services"), Some(service)).await;
        assert_eq!((status, changed["services"][0]["repo"].as_str()), (200, Some("org/app")));
        let deploy = |branch: &str| Some(json!({ "repo": "org/app", "branch": branch, "environment": "prod" }));
        let (status, refused) = call(&app, Method::POST, &format!("{uri}/services/0/deploy"), deploy("main")).await;
        assert!(status == 400 && refused["error"].as_str().unwrap().contains("produção"), "{refused}");
        assert_eq!(call(&app, Method::POST, &format!("{uri}/services/0/deploy"), deploy("outro")).await.0, 409);
        assert_eq!(call(&app, Method::GET, &format!("{uri}/services/5/versions"), None).await.0, 400);
        // Nada configurado para saber: o ambiente aparece, sem versão e sem chamar ninguém.
        let (status, versions) = call(&app, Method::GET, &format!("{uri}/services/0/versions"), None).await;
        assert_eq!((status, versions[0]["source"].as_str(), versions[0]["can_deploy"].as_bool()), (200, Some("none"), Some(false)));
        let (status, off) = call(&app, Method::POST, &format!("{uri}/postman"), Some(json!({ "collection": "a.json" }))).await;
        assert!(status == 400 && off["error"].as_str().unwrap().contains("desligado"));
        // O pedido à esteira e o teste de API só entram no histórico pelo daemon.
        let run = json!({ "kind": "deploy", "stage": "analysis", "target": "teste", "title": "x", "output": "x" });
        assert_eq!(call(&app, Method::POST, &format!("{uri}/runs"), Some(run)).await.0, 400);
        assert!(manager.case(case["id"].as_str().unwrap().parse().unwrap()).unwrap().case.runs.is_empty());
    }
}
