//! Os passos de workflow que rodam no daemon (a porta `av_core::manager::WorkflowSteps`): hoje o `dify`, que fala
//! com a rede (ADR 0044). O core não tem rede; ele monta o pedido e espera o fim por
//! `Manager::workflow_step_finished`.
//!
//! # Regras
//!
//! - **`start` não bloqueia e não chama o `Manager` na mesma pilha** (o core está com a trava da execução na mão): a
//!   chamada vira uma task no runtime, e o fim volta por `spawn_blocking`.
//! - Cada chamada fica guardada pela execução; `cancel` (a execução acabou) aborta as que ainda rodam, e o fim que
//!   chegasse depois o core ignora de todo jeito.
//! - Sem runtime (quem monta o `Manager` fora do tokio), o passo falha dizendo isso, numa thread à parte.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use av_core::Manager;
use av_core::manager::{ExternalRequest, ExternalResult, ExternalStep, WorkflowSteps};
use tokio::task::AbortHandle;
use uuid::Uuid;

use crate::dify::Dify;
use crate::dify::run::run_step;

/// As chamadas em curso, por execução (cada uma com um número, para tirar a certa da lista).
type Running = Mutex<HashMap<Uuid, Vec<(u64, AbortHandle)>>>;

/// Os passos externos do daemon.
pub(crate) struct DaemonSteps {
    manager: Manager,
    dify: Arc<Dify>,
    runtime: Option<tokio::runtime::Handle>,
    /// As chamadas em curso de cada execução.
    running: Arc<Running>,
    next: std::sync::atomic::AtomicU64,
}

impl DaemonSteps {
    pub(crate) fn new(manager: Manager, dify: Arc<Dify>) -> Self {
        Self {
            manager,
            dify,
            runtime: tokio::runtime::Handle::try_current().ok(),
            running: Arc::default(),
            next: std::sync::atomic::AtomicU64::new(0),
        }
    }
}

impl WorkflowSteps for DaemonSteps {
    fn start(&self, step: ExternalStep) {
        let ExternalStep { run, step: key, round, request } = step;
        let manager = self.manager.clone();
        let Some(runtime) = tokio::runtime::Handle::try_current().ok().or_else(|| self.runtime.clone()) else {
            std::thread::spawn(move || {
                let why = "o daemon não tem runtime para chamar o Dify".to_owned();
                manager.workflow_step_finished(run, &key, round, ExternalResult::Failed(why));
            });
            return;
        };
        let dify = self.dify.clone();
        let running = self.running.clone();
        let id = self.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        // Segura a lista até guardar o handle: a task não se tira dela antes de estar nela.
        let mut slots = self.running.lock().unwrap();
        let task = runtime.spawn(async move {
            let result = match &request {
                ExternalRequest::Dify { app, inputs, timeout_secs } => {
                    run_step(&dify, app, inputs, Duration::from_secs(*timeout_secs)).await
                }
            };
            forget(&running, run, id);
            let _ = tokio::task::spawn_blocking(move || manager.workflow_step_finished(run, &key, round, result)).await;
        });
        slots.entry(run).or_default().push((id, task.abort_handle()));
    }

    fn cancel(&self, run: Uuid) {
        let stopped = self.running.lock().unwrap().remove(&run).unwrap_or_default();
        for (_, handle) in stopped {
            handle.abort();
        }
    }
}

fn forget(running: &Running, run: Uuid, id: u64) {
    let mut slots = running.lock().unwrap();
    if let Some(list) = slots.get_mut(&run) {
        list.retain(|(other, _)| *other != id);
        if list.is_empty() {
            slots.remove(&run);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use av_core::manager::{WorkflowOrigin, WorkflowRequest, WorkflowStart};
    use av_core::workflows::{WorkflowRunStatus, WorkflowStepStatus};
    use av_core::{Manager, Store};

    use super::*;
    use crate::dify::fake;

    struct Scene {
        _dir: tempfile::TempDir,
        manager: Manager,
        project: Uuid,
        server: fake::FakeDify,
    }

    async fn scene(workflow: &str) -> Scene {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        let global = dir.path().join("global");
        std::fs::create_dir_all(&global).unwrap();
        std::fs::write(global.join("resumir.yaml"), format!("version: 3\nname: resumir\n{workflow}")).unwrap();
        manager.set_workflows_dir(global);
        let folder = dir.path().join("projeto");
        std::fs::create_dir_all(&folder).unwrap();
        let project = manager.add_project(folder.to_str().unwrap(), Some("projeto".into())).unwrap().id;
        let server = fake::start().await;
        let dify = fake::dify_on(manager.clone(), &fake::config(&server.url), fake::secrets(), None);
        manager.set_workflow_steps(Arc::new(DaemonSteps::new(manager.clone(), dify)));
        Scene { _dir: dir, manager, project, server }
    }

    async fn run(s: &Scene, inputs: &[(&str, &str)]) -> av_core::manager::WorkflowRunDetail {
        let inputs: HashMap<String, String> = inputs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let request = WorkflowRequest { project: s.project, name: "resumir".into(), inputs, origin: WorkflowOrigin::User };
        let manager = s.manager.clone();
        let start = tokio::task::spawn_blocking(move || manager.run_workflow(request)).await.unwrap().unwrap();
        let WorkflowStart::Started { run } = start else { panic!("não começou: {start:?}") };
        let (_, detail) = s.manager.wait_workflow_run(run.id, Duration::from_secs(20)).await.unwrap();
        detail
    }

    const WORKFLOW: &str = "inputs:\n  - {id: texto, required: true}\nsteps:\n  - id: resumir\n    type: dify\n    app: app-1\n    inputs: {texto: \"{{ inputs.texto }}\"}\n    outputs:\n      resumo: {type: text, from: outputs.resumo}\n  - {id: juntar, type: reduce, op: template, template: \"resumo: {{ steps.resumir.outputs.resumo }}\"}\n";

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_passo_do_workflow_passa_a_saida_adiante() {
        let s = scene(WORKFLOW).await;
        let detail = run(&s, &[("texto", "olá dify")]).await;
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded, "{detail:?}");
        let resumir = detail.steps.iter().find(|r| r.step == "resumir").unwrap();
        assert_eq!(resumir.outputs.as_ref().unwrap()["resumo"], "OLÁ DIFY");
        assert_eq!(resumir.output_json.as_ref().unwrap()["app_version"], "wf-1");
        let juntar = detail.steps.iter().find(|r| r.step == "juntar").unwrap();
        assert!(juntar.output.as_deref().unwrap().contains("OLÁ DIFY"), "{juntar:?}");
        assert_eq!(s.server.state.runs.lock().unwrap()[0]["inputs"]["texto"], "olá dify");

        // O app republicado: sem `app_version`, só aviso.
        *s.server.state.workflow_id.lock().unwrap() = "wf-2".into();
        let detail = run(&s, &[("texto", "de novo")]).await;
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded, "{detail:?}");
        let resumir = detail.steps.iter().find(|r| r.step == "resumir").unwrap();
        assert!(resumir.error.as_deref().unwrap_or_default().contains("republicado"), "{resumir:?}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_app_version_diferente_falha_o_passo() {
        let workflow = WORKFLOW.replace("    app: app-1\n", "    app: app-1\n    app_version: wf-9\n");
        let s = scene(&workflow).await;
        let detail = run(&s, &[("texto", "x")]).await;
        assert_eq!(detail.run.status, WorkflowRunStatus::Failed, "{detail:?}");
        let resumir = detail.steps.iter().find(|r| r.step == "resumir").unwrap();
        assert_eq!(resumir.status, WorkflowStepStatus::Failed);
        assert!(resumir.error.as_deref().unwrap().contains("mudou de versão"), "{resumir:?}");
        assert!(detail.run.error.as_deref().unwrap().contains("wf-9"), "{detail:?}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_falha_do_app_falha_o_passo_sem_chave_na_mensagem() {
        let s = scene(WORKFLOW).await;
        *s.server.state.run_mode.lock().unwrap() = fake::RunMode::EchoKey;
        let detail = run(&s, &[("texto", "x")]).await;
        assert_eq!(detail.run.status, WorkflowRunStatus::Failed, "{detail:?}");
        let text = format!("{detail:?}");
        assert!(!text.contains(fake::KEY), "{text}");
    }
}
