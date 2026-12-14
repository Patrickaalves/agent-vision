//! Rotas do ai-memory (ADR 0045): o estado da integração em `GET /api/ai-memory/status` e as
//! preferências em `GET`/`PUT /api/ai-memory/settings`. Só o token mestre (fora de `scopes::ROUTES`).
//!
//! A sonda roda no daemon (`ai_memory_status.rs`) e nunca fala com host fora de loopback; o token do
//! servidor nunca é lido aqui. O handoff do fim da tarefa consulta as mesmas preferências.

use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};

use super::{ApiResult, blocking};
use crate::AppState;
use crate::ai_memory_status::{self, AiMemorySettings};

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai-memory/status", get(status))
        .route("/api/ai-memory/settings", get(get_settings).put(save_settings))
}

/// Estado da sonda; nunca falha por causa do ai-memory: cada problema vira estado + texto do que fazer.
async fn status(State(s): State<AppState>) -> ApiResult {
    let settings = blocking(&s.manager, |m| Ok(ai_memory_status::settings(m))).await?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{Method, StatusCode, header};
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
}
