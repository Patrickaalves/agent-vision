//! As rotas do Dify (`/api/dify/*`, ADR 0044): a ligação, o teste, os apps, «Usar no agent-vision» e a gestão dos
//! gatilhos de entrada (`/api/dify/triggers*`: listar, ligar, trocar o token e desligar; o listener que recebe os
//! disparos é outro servidor, `dify/hooks.rs`). O token de um gatilho só aparece na resposta de ligar ou trocar.
//!
//! **Tudo aqui é só do token mestre** (nenhuma linha na tabela de escopos): a configuração decide para onde o daemon
//! manda a chave dos apps, e «usar» grava uma chave nova no cofre. **Nenhuma resposta traz valor de segredo**: a
//! ligação guarda e devolve só nomes do cofre, cada um com `defined` (se há valor). O valor de cada nome se define
//! pelas rotas do cofre (`PUT /api/vault/{name}`), com a confirmação delas.

use std::time::Duration;

use av_core::manager::WorkflowAppUse;
use av_core::orchestration::{DIFY_RUN_DEFAULT_SECS, DIFY_RUN_MAX_SECS};
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::Serialize;
use serde_json::json;

use super::{ApiError, ApiResult, off_runtime};
use crate::AppState;
use crate::dify::config::{self, DifyConfig};
use crate::dify::hooks::HookError;
use crate::dify::tools;
use crate::dify::{Dify, DifyError};
use crate::vault::VaultError;

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/dify/status", get(status))
        .route("/api/dify/connection", put(save_connection))
        .route("/api/dify/connection/test", post(test_connection))
        .route("/api/dify/apps", get(apps))
        .route("/api/dify/apps/{id}", get(app))
        .route("/api/dify/apps/{id}/use", post(use_app))
        .route("/api/dify/apps/{id}/run", post(run_app))
        .route("/api/dify/triggers", get(triggers))
        .route("/api/dify/triggers/{id}/enable", post(enable_trigger))
        .route("/api/dify/triggers/{id}/rotate", post(rotate_trigger))
        .route("/api/dify/triggers/{id}/disable", post(disable_trigger))
}

async fn triggers(State(s): State<AppState>) -> ApiResult {
    Ok(Json(s.hooks.overview().await.map_err(hook_error)?).into_response())
}

/// Liga o gatilho declarado num workflow do projeto do corpo (`{project}`) e devolve o token, uma vez.
async fn enable_trigger(State(s): State<AppState>, Path(id): Path<String>, body: Bytes) -> ApiResult {
    #[derive(serde::Deserialize)]
    struct Body {
        project: uuid::Uuid,
    }
    let body: Body = serde_json::from_slice(&body).map_err(|_| coded(StatusCode::BAD_REQUEST, "invalid", "corpo inválido: envie {project}"))?;
    Ok(Json(s.hooks.enable(&id, body.project).await.map_err(hook_error)?).into_response())
}

async fn rotate_trigger(State(s): State<AppState>, Path(id): Path<String>) -> ApiResult {
    Ok(Json(s.hooks.rotate(&id).await.map_err(hook_error)?).into_response())
}

async fn disable_trigger(State(s): State<AppState>, Path(id): Path<String>) -> ApiResult {
    s.hooks.disable(&id).await.map_err(hook_error)?;
    Ok(Json(json!({ "id": id, "enabled": false })).into_response())
}

fn hook_error(error: HookError) -> ApiError {
    match error {
        HookError::NotFound(message) => coded(StatusCode::NOT_FOUND, "not_found", &message).into(),
        HookError::Conflict(code, message) => coded(StatusCode::CONFLICT, code, &message).into(),
        HookError::Vault { error: VaultError::NoKeyring(reason), what } => {
            coded(StatusCode::SERVICE_UNAVAILABLE, "vault_unavailable", &format!("{what}: o chaveiro do sistema não está disponível ({reason})")).into()
        }
        HookError::Vault { what, error } => coded(StatusCode::BAD_GATEWAY, "vault_failed", &format!("{what}: {error}")).into(),
        HookError::Manager(error) => error.into(),
    }
}

/// Um nome do cofre citado pela ligação, com quem cita e se tem valor.
#[derive(Serialize)]
struct NameState {
    name: String,
    used_by: String,
    defined: bool,
}

/// A ligação como a tela mostra.
#[derive(Serialize)]
struct Status {
    #[serde(flatten)]
    config: DifyConfig,
    /// Ligado e com endereço: as ferramentas MCP aparecem.
    ready: bool,
    /// Os nomes do cofre que a ligação cita, sem valor.
    secrets: Vec<NameState>,
}

async fn read_status(s: &AppState) -> Result<Status, ApiError> {
    let (manager, vault) = (s.manager.clone(), s.vault.clone());
    off_runtime(move || -> Result<Status, ApiError> {
        let config = Dify::load(&manager)?;
        let secrets = config
            .vault_names()
            .into_iter()
            .map(|(name, used_by)| NameState { defined: vault.exists(&name).unwrap_or(false), name, used_by })
            .collect();
        let ready = config.ready() && manager.bridge_enabled(crate::plugins::bridges::id::DIFY);
        Ok(Status { ready, config, secrets })
    })
    .await?
}

async fn status(State(s): State<AppState>) -> ApiResult {
    Ok(Json(read_status(&s).await?).into_response())
}

/// O corpo de `PUT /connection` e de `POST /connection/test`, lido à mão para a mensagem não repetir o que veio.
fn parse_config(body: &[u8]) -> Result<DifyConfig, ApiError> {
    let config: DifyConfig = serde_json::from_slice(body).map_err(|_| {
        coded(StatusCode::BAD_REQUEST, "invalid", "corpo inválido: envie {enabled, base_url, apps: [{app, key}], console: {email, password}}")
    })?;
    config.validate().map_err(|e| coded(StatusCode::BAD_REQUEST, "invalid", &e).into())
}

/// Grava a ligação (só nomes do cofre) e esquece a sessão do console aberta com a anterior.
async fn save_connection(State(s): State<AppState>, body: Bytes) -> ApiResult {
    let config = parse_config(&body)?;
    let manager = s.manager.clone();
    off_runtime(move || manager.save_setting(config::KEY, &config)).await??;
    s.dify.forget_console().await;
    Ok(Json(read_status(&s).await?).into_response())
}

/// Testa a ligação do corpo (sem gravar) ou, com o corpo vazio, a gravada.
async fn test_connection(State(s): State<AppState>, body: Bytes) -> ApiResult {
    let config = if body.iter().all(u8::is_ascii_whitespace) { s.dify.config().await.map_err(dify_error)? } else { parse_config(&body)? };
    if config.base_url.is_empty() {
        return Err(coded(StatusCode::BAD_REQUEST, "invalid", "informe o endereço do Dify (base_url)").into());
    }
    Ok(Json(s.dify.test(&config).await.map_err(dify_error)?).into_response())
}

async fn apps(State(s): State<AppState>) -> ApiResult {
    let list = s.dify.apps().await.map_err(dify_error)?;
    let uses = app_uses(&s).await?;
    let mut value = serde_json::to_value(list).map_err(|e| coded(StatusCode::INTERNAL_SERVER_ERROR, "internal", &e.to_string()))?;
    if let Some(apps) = value["apps"].as_array_mut() {
        for app in apps {
            let id = app["id"].as_str().unwrap_or_default().to_owned();
            app["used_by"] = uses_of(&uses, &id);
        }
    }
    Ok(Json(value).into_response())
}

async fn app(State(s): State<AppState>, Path(id): Path<String>) -> ApiResult {
    let detail = s.dify.app(&id).await.map_err(dify_error)?;
    let uses = app_uses(&s).await?;
    let mut value = serde_json::to_value(detail).map_err(|e| coded(StatusCode::INTERNAL_SERVER_ERROR, "internal", &e.to_string()))?;
    value["used_by"] = uses_of(&uses, &id);
    Ok(Json(value).into_response())
}

/// Os passos `dify` dos workflows; o que não dá para ler fica de fora (a lista dos apps não falha por isso).
async fn app_uses(s: &AppState) -> Result<Vec<WorkflowAppUse>, ApiError> {
    let manager = s.manager.clone();
    off_runtime(move || manager.workflow_dify_uses().unwrap_or_default()).await
}

fn uses_of(uses: &[WorkflowAppUse], app: &str) -> serde_json::Value {
    serde_json::to_value(uses.iter().filter(|u| u.app == app).collect::<Vec<_>>()).unwrap_or_default()
}

/// O corpo de «Testar o app»: as entradas e o prazo, como a ferramenta `dify_run`.
#[derive(serde::Deserialize, Default)]
struct RunBody {
    #[serde(default)]
    inputs: serde_json::Value,
    timeout_seconds: Option<f64>,
}

/// «Testar o app» na tela: roda o app de verdade no Dify, com as entradas da pessoa, até terminar ou vencer o prazo.
/// A resposta é texto de fora: as saídas passam pelo filtro de segredos e têm teto, como a de `dify_run`.
async fn run_app(State(s): State<AppState>, Path(id): Path<String>, body: Bytes) -> ApiResult {
    if !config::valid_app_id(&id) {
        return Err(coded(StatusCode::BAD_REQUEST, "invalid", "id de app inválido").into());
    }
    let body: RunBody = if body.iter().all(u8::is_ascii_whitespace) {
        RunBody::default()
    } else {
        serde_json::from_slice(&body).map_err(|_| coded(StatusCode::BAD_REQUEST, "invalid", "corpo inválido: envie {inputs, timeout_seconds?}"))?
    };
    let inputs = tools::run_inputs(&body.inputs).map_err(|e| coded(StatusCode::BAD_REQUEST, "invalid", &e))?;
    let secs = body.timeout_seconds.filter(|s| *s >= 1.0).map_or(DIFY_RUN_DEFAULT_SECS, |s| s as u64).min(DIFY_RUN_MAX_SECS);
    let outcome = s.dify.run(&id, &inputs, Duration::from_secs(secs), |_| {}).await.map_err(dify_error)?;
    Ok(Json(tools::run_view(&outcome)).into_response())
}

/// «Usar no agent-vision»: cria uma chave da Service API pelo console, guarda no cofre (`dify/app-<id>/api-key`) e
/// liga o app a ela. Responde o nome, nunca o valor.
async fn use_app(State(s): State<AppState>, Path(id): Path<String>) -> ApiResult {
    if !config::valid_app_id(&id) {
        return Err(coded(StatusCode::BAD_REQUEST, "invalid", "id de app inválido").into());
    }
    let key = {
        let mut console = s.dify.console().await.map_err(dify_error)?;
        console.create_api_key(&id).await.map_err(dify_error)?
    };
    let name = config::app_key_name(&id);
    let (manager, vault, target, app) = (s.manager.clone(), s.vault.clone(), name.clone(), id.clone());
    off_runtime(move || -> Result<(), ApiError> {
        vault.set(&target, key.expose()).map_err(|error| dify_error(DifyError::Vault { what: format!("a chave do app {app}"), error }))?;
        let mut config = Dify::load(&manager)?;
        config.set_key(&app, &target);
        manager.save_setting(config::KEY, &config)?;
        Ok(())
    })
    .await??;
    Ok(Json(json!({ "app": id, "key": name })).into_response())
}

fn coded(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "error": message, "code": code }))).into_response()
}

/// O erro do Dify na resposta. As mensagens nunca levam segredo ([`DifyError`]).
fn dify_error(error: DifyError) -> ApiError {
    let (status, code) = match &error {
        DifyError::NotConfigured | DifyError::NoConsole | DifyError::NoKey(_) => (StatusCode::CONFLICT, "dify_not_configured"),
        DifyError::Disabled => (StatusCode::CONFLICT, "plugin_disabled"),
        DifyError::InvalidUrl(_) | DifyError::PublicHttp(_) => (StatusCode::BAD_REQUEST, "invalid"),
        DifyError::Vault { error: VaultError::Missing(_), .. } => (StatusCode::CONFLICT, "vault_missing"),
        DifyError::Vault { error: VaultError::NoKeyring(_), .. } => (StatusCode::SERVICE_UNAVAILABLE, "vault_unavailable"),
        DifyError::Vault { .. } => (StatusCode::BAD_GATEWAY, "vault_failed"),
        DifyError::Login(_) => (StatusCode::BAD_GATEWAY, "dify_login"),
        DifyError::Timeout(_) => (StatusCode::GATEWAY_TIMEOUT, "dify_timeout"),
        _ => (StatusCode::BAD_GATEWAY, "dify_failed"),
    };
    coded(status, code, &error.to_string()).into()
}

#[cfg(test)]
mod tests {
    use av_core::{Manager, Store};
    use axum::Router;
    use axum::http::{Method, Request, header};
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use crate::dify::fake;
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
        let text = String::from_utf8_lossy(&bytes);
        for secret in [fake::KEY, fake::CREATED_KEY, fake::PASSWORD] {
            assert!(!text.contains(secret), "um segredo apareceu na resposta de {uri}: {text}");
        }
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn define(app: &Router, name: &str, value: &str) {
        let uri = format!("/api/vault/{}", name.replace('/', "%2F"));
        let (status, body) = call(app, Method::PUT, &uri, Some(json!({ "value": value, "confirm_name": name }))).await;
        assert_eq!(status, 200, "{body}");
    }

    #[tokio::test]
    async fn dify_rotas_ligam_testam_listam_e_usam() {
        let server = fake::start().await;
        let app = router(Manager::new(Store::in_memory().unwrap()).unwrap(), &Config::for_tests());

        let (status, body) = call(&app, Method::GET, "/api/dify/apps", None).await;
        assert_eq!((status, body["code"].as_str()), (409, Some("dify_not_configured")), "{body}");

        let connection = json!({
            "enabled": true, "base_url": format!("{}/", server.url),
            "apps": [{ "app": "app-1", "key": "dify/app-app-1/api-key" }],
            "console": {},
        });
        let (status, body) = call(&app, Method::PUT, "/api/dify/connection", Some(connection)).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["ready"], true);
        assert_eq!(body["base_url"], server.url);
        assert!(body["secrets"].as_array().unwrap().iter().all(|s| s["defined"] == false), "{body}");

        // Sem a chave no cofre, o erro diz o nome.
        let (status, body) = call(&app, Method::GET, "/api/dify/apps/app-1", None).await;
        assert_eq!((status, body["code"].as_str()), (409, Some("vault_missing")), "{body}");
        assert!(body["error"].as_str().unwrap().contains("dify/app-app-1/api-key"));

        define(&app, "dify/app-app-1/api-key", fake::KEY).await;
        define(&app, "dify/console/email", fake::EMAIL).await;
        define(&app, "dify/console/password", fake::PASSWORD).await;
        let (_, body) = call(&app, Method::GET, "/api/dify/status", None).await;
        assert!(body["secrets"].as_array().unwrap().iter().all(|s| s["defined"] == true), "{body}");

        let (status, body) = call(&app, Method::POST, "/api/dify/connection/test", None).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!((body["reachable"].as_bool(), body["apps"][0]["ok"].as_bool(), body["console"]["ok"].as_bool()), (Some(true), Some(true), Some(true)));

        let (status, body) = call(&app, Method::GET, "/api/dify/apps", None).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["apps"].as_array().unwrap().len(), 2);
        let (_, body) = call(&app, Method::GET, "/api/dify/apps/app-1", None).await;
        assert_eq!(body["outputs"][0]["variable"], "resumo");

        // «Usar no agent-vision»: a chave criada vai para o cofre e o app passa a ter chave.
        let (status, body) = call(&app, Method::POST, "/api/dify/apps/app-2/use", None).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body, json!({ "app": "app-2", "key": "dify/app-app-2/api-key" }));
        let (_, body) = call(&app, Method::GET, "/api/dify/apps", None).await;
        assert!(body["apps"].as_array().unwrap().iter().all(|a| a["has_key"] == true), "{body}");
        let (_, body) = call(&app, Method::GET, "/api/dify/apps/app-2", None).await;
        assert_eq!(body["info"]["name"], "Resumidor", "a chave criada roda a Service API: {body}");
        assert_eq!(body["used_by"], json!([]), "nenhum workflow usa o app: {body}");

        // «Testar o app»: roda de verdade e devolve as saídas, sem a chave.
        let (status, body) = call(&app, Method::POST, "/api/dify/apps/app-1/run", Some(json!({ "inputs": { "texto": "abc" } }))).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!((body["outputs"]["resumo"].as_str(), body["version"].as_str(), body["truncated"].as_bool()), (Some("ABC"), Some("wf-1"), Some(false)));
        let (status, body) = call(&app, Method::POST, "/api/dify/apps/app-1/run", Some(json!({ "inputs": "texto" }))).await;
        assert_eq!((status, body["code"].as_str()), (400, Some("invalid")), "entradas fora de objeto: {body}");
        let (status, _) = call(&app, Method::POST, "/api/dify/apps/a%2Fb/run", None).await;
        assert_eq!(status, 400);
        let (_, vault) = call(&app, Method::GET, "/api/vault", None).await;
        let uses = vault["secrets"].as_array().unwrap().iter().find(|s| s["name"] == "dify/app-app-2/api-key").unwrap()["used_by"].clone();
        assert_eq!(uses, json!([{ "kind": "dify", "name": "app:app-2" }]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_rotas_dos_gatilhos_ligam_trocam_e_desligam() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        manager.set_workflows_dir(dir.path().join("global"));
        let folder = dir.path().join("projeto");
        let workflows = folder.join(".agent-vision").join("workflows");
        std::fs::create_dir_all(&workflows).unwrap();
        std::fs::write(
            workflows.join("ao-receber.yaml"),
            "version: 3\nname: ao-receber\ninputs:\n  - id: pr\non:\n  dify: {id: pr-aberto, inputs: {pr: \"{{ event.pr }}\"}, wait: 30s}\nsteps:\n  - {id: a, type: reduce, op: template, template: \"{{ inputs.pr }}\"}\n",
        )
        .unwrap();
        let project = manager.add_project(folder.to_str().unwrap(), Some("projeto".into())).unwrap().id;
        let app = router(manager, &Config::for_tests());

        let (status, body) = call(&app, Method::GET, "/api/dify/triggers", None).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["listener"]["running"], false, "sem gatilho ligado, o listener não sobe");
        let trigger = &body["triggers"][0];
        assert_eq!((trigger["id"].as_str(), trigger["enabled"].as_bool(), trigger["wait_secs"].as_u64()), (Some("pr-aberto"), Some(false), Some(30)));
        assert_eq!(trigger["inputs"], json!([{ "input": "pr", "event": "{{ event.pr }}" }]));

        let (status, body) = call(&app, Method::POST, "/api/dify/triggers/pr-aberto/enable", Some(json!({ "project": project }))).await;
        assert_eq!(status, 200, "{body}");
        let token = body["token"].as_str().unwrap().to_owned();
        assert!(body["url"].as_str().unwrap().ends_with("/hooks/v1/pr-aberto"));
        let (status, body) = call(&app, Method::POST, "/api/dify/triggers/pr-aberto/enable", Some(json!({ "project": project }))).await;
        assert_eq!((status, body["code"].as_str()), (409, Some("already_enabled")));

        let (_, body) = call(&app, Method::GET, "/api/dify/triggers", None).await;
        assert!(!body.to_string().contains(&token), "o token aparece só uma vez");
        assert_eq!((body["listener"]["running"].as_bool(), body["triggers"][0]["enabled"].as_bool()), (Some(true), Some(true)));
        let (_, vault) = call(&app, Method::GET, "/api/vault", None).await;
        let hook = vault["secrets"].as_array().unwrap().iter().find(|s| s["name"].as_str().unwrap().starts_with("dify/hook-")).unwrap().clone();
        assert_eq!((hook["defined"].clone(), hook["used_by"].clone()), (json!(true), json!([{ "kind": "dify", "name": "gatilho:pr-aberto" }])));

        let (status, body) = call(&app, Method::POST, "/api/dify/triggers/pr-aberto/rotate", None).await;
        assert_eq!(status, 200, "{body}");
        assert_ne!(body["token"].as_str().unwrap(), token);
        let (status, body) = call(&app, Method::POST, "/api/dify/triggers/pr-aberto/disable", None).await;
        assert_eq!((status, body), (200, json!({ "id": "pr-aberto", "enabled": false })));
        let (_, body) = call(&app, Method::GET, "/api/dify/triggers", None).await;
        assert_eq!((body["listener"]["running"].as_bool(), body["triggers"][0]["enabled"].as_bool()), (Some(false), Some(false)));
        let (status, body) = call(&app, Method::POST, "/api/dify/triggers/nada/rotate", None).await;
        assert_eq!((status, body["code"].as_str()), (404, Some("not_found")));
    }

    #[tokio::test]
    async fn dify_ligacao_invalida_recusada() {
        let app = router(Manager::new(Store::in_memory().unwrap()).unwrap(), &Config::for_tests());
        for body in [
            json!({ "enabled": true, "base_url": "http://127.0.0.1/v1" }),
            json!({ "enabled": true }),
            json!({ "enabled": true, "base_url": "http://127.0.0.1", "apps": [{ "app": "a/b", "key": "x" }] }),
            json!({ "enabled": "sim" }),
        ] {
            let (status, resp) = call(&app, Method::PUT, "/api/dify/connection", Some(body.clone())).await;
            assert_eq!((status, resp["code"].as_str()), (400, Some("invalid")), "{body}: {resp}");
        }
        let (status, body) = call(&app, Method::POST, "/api/dify/connection/test", Some(json!({ "base_url": "http://8.8.8.8" }))).await;
        assert_eq!(status, 200);
        assert_eq!(body["reachable"], false);
        assert!(body["error"].as_str().unwrap().contains("https://"));
    }
}
