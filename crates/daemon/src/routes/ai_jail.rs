//! Sonda do ai-jail (`GET /api/ai-jail/status`).
//!
//! O estado e o motivo vêm de [`crate::ai_jail`], em português e prontos para a tela. A rota só lê e
//! não guarda nada; abre o binário do ai-jail e o bubblewrap para perguntar a versão e as opções (e,
//! com `?smoke=true`, roda o teste real por até 15 s). Por abrir processo, fica só com o token mestre:
//! não tem linha em `scopes.rs`.

use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;

use crate::ai_jail::JailStatus;
use crate::AppState;

pub(crate) fn routes() -> Router<AppState> {
    Router::new().route("/api/ai-jail/status", get(status))
}

#[derive(Deserialize, Default)]
struct StatusQuery {
    /// Roda o teste real (`ai-jail --no-save-config -- true`) depois de a sonda achar tudo.
    #[serde(default)]
    smoke: bool,
}

async fn status(State(state): State<AppState>, Query(query): Query<StatusQuery>) -> Json<JailStatus> {
    Json(state.ai_jail.check(query.smoke).await)
}
