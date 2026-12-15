//! Um Dify falso para os testes: um servidor HTTP local (127.0.0.1, porta livre) que imita a Service API e o
//! console nas rotas que o cliente usa. Nenhum teste fala com a rede de verdade.
//!
//! Tudo passa por um único `fallback`, que escolhe pela rota: assim nenhum caminho do Dify entra na busca de rotas
//! do daemon (o teste `docs` procura `.route(` no código).

use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

/// A chave do app `app-1` no Dify falso.
pub(crate) const KEY: &str = "app-chave-falsa-1234567";
pub(crate) const EMAIL: &str = "pessoa@exemplo.com";
pub(crate) const PASSWORD: &str = "senha-falsa-987";
/// A chave que `POST /console/api/apps/{id}/api-keys` cria.
pub(crate) const CREATED_KEY: &str = "app-criada-pelo-console-456";
const ACCESS: &str = "acesso-falso";
const CSRF: &str = "csrf-falso";

/// Como a próxima execução responde.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum RunMode {
    #[default]
    Ok,
    /// `400` com o JSON de erro do Dify.
    Http400,
    /// `400` cuja mensagem repete a chave (um Dify que ecoa o cabeçalho).
    EchoKey,
    /// Evento `error` no meio do stream.
    SseError,
    /// `workflow_finished` com `status: failed`.
    Failed,
    /// O stream acaba sem `workflow_finished`.
    Truncated,
}

#[derive(Default)]
pub(crate) struct FakeState {
    /// `MÉTODO caminho` de cada pedido, na ordem.
    pub requests: Mutex<Vec<String>>,
    pub run_mode: Mutex<RunMode>,
    /// O corpo de cada `POST /v1/workflows/run`.
    pub runs: Mutex<Vec<Value>>,
    /// O texto de cada DSL importado.
    pub imports: Mutex<Vec<String>>,
    pub logins: AtomicUsize,
    pub keys_created: AtomicUsize,
    /// O próximo pedido ao console responde `401` (sessão vencida).
    pub expire_once: AtomicBool,
    /// O workflow publicado (a versão do app).
    pub workflow_id: Mutex<String>,
}

pub(crate) struct FakeDify {
    /// A raiz, sem `/` no fim (`http://127.0.0.1:<porta>`).
    pub url: String,
    pub state: Arc<FakeState>,
}

impl FakeDify {
    pub(crate) fn hits(&self, wanted: &str) -> usize {
        self.state.requests.lock().unwrap().iter().filter(|r| r.as_str() == wanted).count()
    }
}

/// Sobe o Dify falso numa porta livre.
pub(crate) async fn start() -> FakeDify {
    let state = Arc::new(FakeState { workflow_id: Mutex::new("wf-1".into()), ..Default::default() });
    let app = axum::Router::new().fallback(handle).with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    FakeDify { url, state }
}

fn json_response(status: StatusCode, body: Value) -> Response {
    (status, [(header::CONTENT_TYPE, "application/json")], body.to_string()).into_response()
}

fn sse(events: &[Value]) -> Response {
    let mut body = String::from("event: ping\n\n");
    for event in events {
        body.push_str(&format!("data: {event}\n\n"));
    }
    (StatusCode::OK, [(header::CONTENT_TYPE, "text/event-stream")], body).into_response()
}

fn console_ok(headers: &HeaderMap) -> bool {
    let cookie = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let csrf = headers.get("x-csrf-token").and_then(|v| v.to_str().ok()).unwrap_or_default();
    cookie.contains(&format!("access_token={ACCESS}")) && csrf == CSRF
}

async fn handle(State(state): State<Arc<FakeState>>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> Response {
    let path = uri.path().to_owned();
    state.requests.lock().unwrap().push(format!("{method} {path}"));
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    if path.starts_with("/redir") {
        return (StatusCode::FOUND, [(header::LOCATION, "http://127.0.0.1:1/outro")]).into_response();
    }
    if path == "/" {
        return (StatusCode::OK, "Dify").into_response();
    }
    if let Some(rest) = path.strip_prefix("/v1/") {
        let auth = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or_default();
        if auth != format!("Bearer {KEY}") && auth != format!("Bearer {CREATED_KEY}") {
            return json_response(StatusCode::UNAUTHORIZED, json!({ "code": "unauthorized", "message": "Access token is invalid", "status": 401 }));
        }
        return service(&state, &method, rest, body);
    }
    if let Some(rest) = path.strip_prefix("/console/api/") {
        if rest == "login" {
            state.logins.fetch_add(1, Ordering::SeqCst);
            let password = super::client::base64(PASSWORD.as_bytes());
            if body["email"] != EMAIL || body["password"] != password.as_str() {
                return json_response(StatusCode::UNAUTHORIZED, json!({ "code": "email_or_password_mismatch", "message": "Invalid email or password" }));
            }
            let mut response = json_response(StatusCode::OK, json!({ "result": "success" }));
            for cookie in [format!("access_token={ACCESS}; Path=/; HttpOnly"), "refresh_token=r; Path=/; HttpOnly".into(), format!("csrf_token={CSRF}; Path=/")] {
                response.headers_mut().append(header::SET_COOKIE, cookie.parse().unwrap());
            }
            return response;
        }
        if state.expire_once.swap(false, Ordering::SeqCst) || !console_ok(&headers) {
            return json_response(StatusCode::UNAUTHORIZED, json!({ "code": "unauthorized", "message": "expired" }));
        }
        return console(&state, &method, rest, body);
    }
    json_response(StatusCode::NOT_FOUND, json!({ "code": "not_found", "message": "rota desconhecida" }))
}

fn service(state: &FakeState, method: &Method, rest: &str, body: Value) -> Response {
    match (method.as_str(), rest) {
        ("GET", "info") => json_response(StatusCode::OK, json!({
            "name": "Resumidor", "description": "Resume um texto", "mode": "workflow", "tags": ["texto"], "author_name": "Pessoa"
        })),
        ("GET", "parameters") => json_response(StatusCode::OK, json!({ "user_input_form": [
            { "paragraph": { "variable": "texto", "label": "Texto", "required": true, "max_length": 5000 } },
        ] })),
        ("POST", "workflows/run") => {
            state.runs.lock().unwrap().push(body.clone());
            let texto = body["inputs"]["texto"].as_str().unwrap_or_default().to_uppercase();
            let workflow = state.workflow_id.lock().unwrap().clone();
            let started = json!({ "event": "workflow_started", "workflow_run_id": "run-1", "data": { "id": "run-1", "workflow_id": workflow } });
            let node = json!({ "event": "node_started", "data": { "node_id": "n1", "node_type": "llm", "title": "Resumir" } });
            match *state.run_mode.lock().unwrap() {
                RunMode::Ok => sse(&[started, node, json!({ "event": "workflow_finished", "workflow_run_id": "run-1", "data": {
                    "id": "run-1", "workflow_id": workflow, "status": "succeeded", "outputs": { "resumo": texto },
                    "elapsed_time": 1.5, "total_tokens": 42
                } })]),
                RunMode::Http400 => json_response(StatusCode::BAD_REQUEST, json!({ "code": "invalid_param", "message": "texto is required", "status": 400 })),
                RunMode::EchoKey => json_response(StatusCode::BAD_REQUEST, json!({ "code": "invalid_param", "message": format!("chave {KEY} sem permissão"), "status": 400 })),
                RunMode::SseError => sse(&[started, json!({ "event": "error", "status": 400, "code": "provider_quota_exceeded", "message": "cota do modelo acabou" })]),
                RunMode::Failed => sse(&[started, node, json!({ "event": "workflow_finished", "data": { "status": "failed", "error": "o nó Resumir quebrou" } })]),
                RunMode::Truncated => sse(&[started, node]),
            }
        }
        _ => json_response(StatusCode::NOT_FOUND, json!({ "code": "not_found", "message": "rota desconhecida" })),
    }
}

fn console(state: &FakeState, method: &Method, rest: &str, body: Value) -> Response {
    let app = |id: &str| json!({ "id": id, "name": format!("App {id}"), "mode": "workflow", "description": "do console", "updated_at": 1 });
    let parts: Vec<&str> = rest.split('/').collect();
    match (method.as_str(), parts.as_slice()) {
        ("GET", ["apps"]) => json_response(StatusCode::OK, json!({ "data": [app("app-1"), app("app-2")], "has_more": false, "page": 1 })),
        ("GET", ["apps", id]) => json_response(StatusCode::OK, app(id)),
        ("GET", ["apps", _, "workflows", "publish"]) => json_response(StatusCode::OK, json!({
            "id": *state.workflow_id.lock().unwrap(),
            "graph": { "nodes": [
                { "data": { "type": "start" } },
                { "data": { "type": "end", "outputs": [{ "variable": "resumo", "value_type": "string" }] } },
            ] },
        })),
        ("POST", ["apps", _, "api-keys"]) => {
            state.keys_created.fetch_add(1, Ordering::SeqCst);
            json_response(StatusCode::CREATED, json!({ "id": "k1", "token": CREATED_KEY }))
        }
        ("POST", ["apps", "imports"]) => {
            state.imports.lock().unwrap().push(body["yaml_content"].as_str().unwrap_or_default().to_owned());
            json_response(StatusCode::OK, json!({ "id": "imp-1", "status": "completed", "app_id": "app-novo" }))
        }
        _ => json_response(StatusCode::NOT_FOUND, json!({ "code": "not_found", "message": "rota desconhecida" })),
    }
}

/// O chaveiro falso com a chave do `app-1` e o login do console.
pub(crate) fn secrets() -> crate::vault::fake::FakeSecrets {
    let secrets = crate::vault::fake::FakeSecrets::with(&super::config::app_key_name("app-1"), KEY);
    secrets.put(super::config::CONSOLE_EMAIL, EMAIL);
    secrets.put(super::config::CONSOLE_PASSWORD, PASSWORD);
    secrets
}

/// A configuração ligada no Dify falso, com a chave do `app-1` (sem o console).
pub(crate) fn config(url: &str) -> super::config::DifyConfig {
    super::config::DifyConfig {
        enabled: true,
        base_url: url.to_owned(),
        apps: vec![super::config::AppKey { app: "app-1".into(), key: super::config::app_key_name("app-1") }],
        console: None,
    }
}

/// Um [`super::Dify`] sobre o banco em memória, com a configuração gravada e o chaveiro `secrets`.
pub(crate) fn dify(config: &super::config::DifyConfig, secrets: crate::vault::fake::FakeSecrets, dir: Option<std::path::PathBuf>) -> Arc<super::Dify> {
    dify_on(av_core::Manager::new(av_core::Store::in_memory().unwrap()).unwrap(), config, secrets, dir)
}

/// Como [`dify`], sobre o `manager` dado.
pub(crate) fn dify_on(
    manager: av_core::Manager,
    config: &super::config::DifyConfig,
    secrets: crate::vault::fake::FakeSecrets,
    dir: Option<std::path::PathBuf>,
) -> Arc<super::Dify> {
    manager.save_setting(super::config::KEY, config).unwrap();
    let vault = Arc::new(crate::vault::Vault::new(Arc::new(secrets), Arc::new(|_: &str| None)));
    Arc::new(super::Dify::new(manager, vault, dir))
}
