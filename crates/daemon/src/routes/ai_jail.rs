//! Sonda do ai-jail (`GET /api/ai-jail/status`).
//!
//! O estado e o motivo vêm de [`crate::ai_jail`], em português e prontos para a tela, e o perfil do isolamento
//! (`profile`) vem de `av_core::process::jail_profile`, com as mesmas listas que o embrulho usa: proteções exigidas,
//! o que é desligado, os arquivos escondidos e um exemplo do comando, sem nenhuma variável. A rota só lê e não guarda
//! nada; abre o binário do ai-jail e o bubblewrap para perguntar a versão e as opções (e, com `?smoke=true`, roda o
//! teste real por até 15 s). Por abrir processo, fica só com o token mestre: não tem linha em `scopes.rs`.

use av_core::process::{Jail, JailProfile, jail_profile};
use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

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

/// O estado da sonda e o perfil que uma tarefa isolada recebe com este ai-jail.
#[derive(Serialize)]
struct StatusBody {
    #[serde(flatten)]
    status: JailStatus,
    profile: JailProfile,
}

async fn status(State(state): State<AppState>, Query(query): Query<StatusQuery>) -> Json<StatusBody> {
    let status = state.ai_jail.check(query.smoke).await;
    Json(StatusBody { profile: profile_of(&status), status })
}

/// O perfil com o ai-jail achado; sem ele (ou sem as opções do `--help`), o que seria aplicado.
fn profile_of(status: &JailStatus) -> JailProfile {
    let exe = status.exe.clone().or_else(|| status.path.clone());
    let jail = exe.filter(|_| !status.flags.is_empty()).map(|exe| Jail {
        exe: exe.into(),
        version: status.version.clone(),
        flags: status.flags.clone(),
    });
    jail_profile(jail.as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_jail::JailState;

    fn status(flags: &[&str]) -> JailStatus {
        JailStatus {
            state: JailState::Ready,
            path: Some("/usr/bin/ai-jail".into()),
            exe: None,
            version: "2.8.1".into(),
            flags: flags.iter().map(|f| (*f).to_owned()).collect(),
            problem: None,
        }
    }

    #[test]
    fn perfil_sem_opcoes_conhecidas_nao_tem_exemplo() {
        let profile = profile_of(&status(&[]));
        assert!(profile.example.is_none());
        assert!(profile.required.iter().all(|p| p.present.is_none()));
    }

    #[test]
    fn perfil_com_o_ai_jail_achado_traz_o_exemplo() {
        let flags = ["--no-save-config", "--private-home", "--agent-state", "--exec", "--mask"];
        let profile = profile_of(&status(&flags));
        let example = profile.example.expect("exemplo");
        assert_eq!(example[0], "/usr/bin/ai-jail");
        assert!(example.contains(&"--mask".to_owned()));
        let body = serde_json::to_value(StatusBody { profile: profile_of(&status(&flags)), status: status(&flags) }).unwrap();
        assert_eq!(body["state"], "ready", "o estado continua no topo: {body}");
        assert!(body["profile"]["masks"].is_array());
    }
}
