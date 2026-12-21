//! O passo `dify` dos workflows (ADR 0051), do lado do daemon: roda o app com as entradas já montadas pelo core e
//! devolve o fim como [`ExternalResult`]. Quem abre e cancela as chamadas é `crate::workflow_steps`.
//!
//! # Regras
//!
//! - O core decide **o quê** (app, entradas, prazo, versão exigida, saídas declaradas); aqui só se fala com o Dify.
//! - A mensagem de falha é a do [`super::DifyError`], que nunca leva a chave; a configuração ausente ou o nome do cofre sem
//!   valor viram falha do passo com o que falta.
//! - As saídas voltam inteiras (o teto é o do stream no cliente); o core guarda com o teto da saída de um passo.

use std::time::Duration;

use av_core::manager::ExternalResult;
use serde_json::{Map, Value};

use super::Dify;

/// Roda o app até terminar ou vencer `timeout`.
pub(crate) async fn run_step(dify: &Dify, app: &str, inputs: &Map<String, Value>, timeout: Duration) -> ExternalResult {
    match dify.run(app, inputs, timeout, |_| {}).await {
        Ok(outcome) => ExternalResult::Dify { outputs: outcome.outputs, version: outcome.workflow_id, run_id: outcome.run_id },
        Err(error) => ExternalResult::Failed(format!("o app {app} do Dify falhou: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::super::fake::{self, RunMode};
    use super::*;

    #[tokio::test]
    async fn dify_passo_devolve_saidas_e_versao() {
        let server = fake::start().await;
        let dify = fake::dify(&fake::config(&server.url), fake::secrets(), None);
        let inputs = serde_json::json!({ "texto": "abc" }).as_object().unwrap().clone();
        let result = run_step(&dify, "app-1", &inputs, Duration::from_secs(10)).await;
        let ExternalResult::Dify { outputs, version, run_id } = result else { panic!("{result:?}") };
        assert_eq!((outputs["resumo"].as_str(), version.as_deref(), run_id.as_deref()), (Some("ABC"), Some("wf-1"), Some("run-1")));

        *server.state.run_mode.lock().unwrap() = RunMode::EchoKey;
        let result = run_step(&dify, "app-1", &inputs, Duration::from_secs(10)).await;
        let ExternalResult::Failed(error) = result else { panic!("{result:?}") };
        assert!(error.contains("app-1") && !error.contains(fake::KEY), "{error}");
    }
}
