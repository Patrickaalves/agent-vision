//! Os passos `http` e `command` no motor (WF-9; a montagem e a leitura ficam em `crate::workflows::call`).
//!
//! - **Quem executa é o daemon**, pela porta [`StepPort`] posta na subida ([`Manager::set_workflow_steps`]); sem ela,
//!   o passo falha com o motivo. O passo não abre tarefa: fica `running` sem tarefa enquanto a chamada roda numa
//!   task do runtime, e o fim volta por [`Manager::call_finished`], que pega a trava da execução, grava e avança.
//!   A chamada ocupa vaga do `max_parallel` como uma tarefa.
//! - **O fim de uma chamada só vale para a linha que a abriu** (mesma rodada, ainda `running`): a chamada que acaba
//!   depois de um Refazer, de um cancelamento ou do fim da execução é descartada. O fim da execução interrompe as
//!   chamadas em andamento ([`Manager::abort_call`]).
//! - **Queda do daemon no meio:** a chamada que só lê (`effects` sem escrita e, no `http`, método GET, HEAD ou
//!   OPTIONS) roda de novo; a que pode ter escrito falha, para não repetir um efeito.
//! - O `command` roda na pasta do projeto ou na worktree de um passo de agent anterior (`worktree:`), que precisa
//!   estar aberta. Nada daqui loga o pedido ou a resposta: só o passo e o fim.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use uuid::Uuid;

use super::{Active, Outcome, invalid};
use crate::manager::{Manager, Result};
use crate::model::WorktreeState;
use crate::workflows::call::{self, CallFuture, CallResult, StepPort};
use crate::workflows::{self, Context, HttpMethod, StepKind, WorkflowRun, WorkflowStepRun, WorkflowStepStatus};

/// Folga além do prazo do passo antes de o motor desistir da chamada (o daemon já corta no prazo).
const GRACE: Duration = Duration::from_secs(30);

impl Manager {
    /// Liga quem executa os passos `http` e `command` (o daemon, na subida).
    pub fn set_workflow_steps(&self, port: Arc<dyn StepPort>) {
        let _ = self.inner.workflows.port.set(port);
    }

    /// Abre a chamada de um passo `http` ou `command` pronto (veja o `//!`).
    pub(super) fn start_call_locked(
        &self,
        active: &Active,
        run: &WorkflowRun,
        step: &workflows::Step,
        mut row: WorkflowStepRun,
        ctx: &Context,
        rows: &HashMap<String, WorkflowStepRun>,
    ) -> Result<Vec<Uuid>> {
        let fail = |mgr: &Manager, row: WorkflowStepRun, why: String| mgr.record_locked(active, run.id, row, Outcome::Failed(why));
        // O portão já recusa; isto segura uma execução isolada que chegasse aqui por outro caminho.
        if run.isolated {
            return fail(self, row, "a execução é isolada (ai-jail) e a chamada rodaria fora do isolamento".into());
        }
        let Some(port) = self.inner.workflows.port.get().cloned() else {
            return fail(self, row, "este daemon não executa passos `http` e `command`".into());
        };
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return fail(self, row, "sem runtime para a chamada".into());
        };
        let (future, timeout): (CallFuture<CallResult>, u64) = match &step.kind {
            StepKind::Http(http) => {
                let request = match call::http_call(http, ctx) {
                    Ok(request) => request,
                    Err(e) => return fail(self, row, e),
                };
                let (http, decls) = (http.clone(), step.outputs.clone());
                let reply = port.http(request);
                (Box::pin(async move { call::http_outcome(&http, &decls, reply.await?) }), http_timeout(step))
            }
            StepKind::Command(command) => {
                let cwd = match self.call_dir(command, active, rows) {
                    Ok(cwd) => cwd,
                    Err(e) => return fail(self, row, e.to_string()),
                };
                let request = match call::command_call(command, ctx, cwd) {
                    Ok(request) => request,
                    Err(e) => return fail(self, row, e),
                };
                let decls = step.outputs.clone();
                let reply = port.command(request);
                (Box::pin(async move { call::command_outcome(&decls, reply.await?) }), command.timeout())
            }
            _ => return fail(self, row, "o passo não é `http` nem `command`".into()),
        };
        row.status = WorkflowStepStatus::Running;
        self.save_step(&row)?;
        let (mgr, run_id, key, round) = (self.clone(), run.id, row.step.clone(), row.round);
        let limit = Duration::from_secs(timeout) + GRACE;
        tracing::info!(run = %run_id, step = %key, "chamada do passo começou");
        let task = handle.spawn(async move {
            let result = tokio::time::timeout(limit, future)
                .await
                .unwrap_or_else(|_| Err(format!("a chamada não terminou em {} s", limit.as_secs())));
            let _ = tokio::task::spawn_blocking(move || mgr.call_finished(run_id, key, round, result)).await;
        });
        self.inner.workflows.calls.lock().unwrap().insert((run.id, row.step.clone()), task.abort_handle());
        Ok(Vec::new())
    }

    /// A pasta do `command`: a worktree aberta do passo citado em `worktree:` ou a do projeto.
    fn call_dir(&self, command: &workflows::CommandStep, active: &Active, rows: &HashMap<String, WorkflowStepRun>) -> Result<PathBuf> {
        let Some(id) = &command.worktree else { return Ok(PathBuf::from(&active.project.path)) };
        let task = rows.get(id).and_then(|r| r.task).ok_or_else(|| invalid(format!("o passo `{id}` não abriu tarefa")))?;
        let task = self.get_task(task)?;
        match task.worktree {
            Some(wt) if wt.state == WorktreeState::Active => Ok(PathBuf::from(wt.dir)),
            Some(_) => Err(invalid(format!("a worktree do passo `{id}` já foi mesclada ou descartada"))),
            None => Err(invalid(format!("o passo `{id}` não rodou numa worktree"))),
        }
    }

    /// O fim de uma chamada, com a trava da execução: grava e avança, se a linha ainda é a que a abriu.
    fn call_finished(&self, run: Uuid, key: String, round: u32, result: std::result::Result<CallResult, String>) {
        let live = {
            let _claim = self.inner.claims.lock(run);
            self.inner.workflows.calls.lock().unwrap().remove(&(run, key.clone()));
            self.call_finished_locked(run, &key, round, result).unwrap_or_else(|e| {
                tracing::warn!(run = %run, step = %key, "não deu para gravar o fim da chamada: {e}");
                Vec::new()
            })
        };
        self.cancel_step_tasks(&live);
    }

    fn call_finished_locked(&self, run_id: Uuid, key: &str, round: u32, result: std::result::Result<CallResult, String>) -> Result<Vec<Uuid>> {
        let run = self.workflow_run(run_id)?.run;
        let Some(row) = self.rows(run_id)?.remove(key) else { return Ok(Vec::new()) };
        if run.status.is_finished() || row.status != WorkflowStepStatus::Running || row.round != round || row.task.is_some() {
            return Ok(Vec::new());
        }
        let active = match self.active(&run) {
            Ok(active) => active,
            Err(reason) => return self.finish_run_locked(run_id, workflows::WorkflowRunStatus::Failed, &reason),
        };
        tracing::info!(run = %run_id, step = %key, ok = result.is_ok(), "chamada do passo terminou");
        let outcome = match result {
            Ok(done) => Outcome::Succeeded { text: done.text, json: None, outputs: Some(serde_json::Value::Object(done.outputs)) },
            Err(error) => Outcome::Failed(error),
        };
        let live = self.record_locked(&active, run_id, row, outcome)?;
        if !live.is_empty() || self.workflow_run(run_id)?.run.status.is_finished() {
            return Ok(live);
        }
        self.advance_locked(&active, run_id)
    }

    /// Interrompe a chamada em andamento do passo, se houver. Diz se havia.
    pub(super) fn abort_call(&self, run: Uuid, key: &str) -> bool {
        match self.inner.workflows.calls.lock().unwrap().remove(&(run, key.to_owned())) {
            Some(handle) => {
                handle.abort();
                true
            }
            None => false,
        }
    }

    /// Na subida: a chamada que o daemon interrompeu roda de novo se só lê; a que pode ter escrito falha.
    pub(super) fn call_interrupted_locked(&self, active: &Active, run: Uuid, mut row: WorkflowStepRun) -> Result<Vec<Uuid>> {
        let Some(step) = active.workflow.step(&row.step) else { return Ok(Vec::new()) };
        if repeatable(step) {
            tracing::info!(run = %run, step = %row.step, "chamada interrompida pelo reinício roda de novo");
            row.status = WorkflowStepStatus::Pending;
            row.started_at = None;
            self.save_step(&row)?;
            return Ok(Vec::new());
        }
        let why = "o daemon reiniciou durante a chamada; ela pode ter tido efeito, então não roda de novo".to_owned();
        self.record_locked(active, run, row, Outcome::Failed(why))
    }
}

/// O prazo de um `http`.
fn http_timeout(step: &workflows::Step) -> u64 {
    step.http().map_or(workflows::HTTP_DEFAULT_TIMEOUT_SECS, |h| h.timeout())
}

/// Se a chamada pode rodar de novo sem repetir um efeito.
fn repeatable(step: &workflows::Step) -> bool {
    if step.effects().is_none_or(|e| e.writes()) {
        return false;
    }
    match &step.kind {
        StepKind::Http(h) => matches!(h.method, HttpMethod::Get | HttpMethod::Head | HttpMethod::Options),
        StepKind::Command(_) => true,
        _ => false,
    }
}
