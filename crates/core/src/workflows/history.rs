//! O histórico dos workflows (`GET /api/workflow-history`): uma auditoria montada do que o banco já guarda, sem tabela
//! própria. As regras são puras; quem lê o banco é o `Manager` (`manager/workflow_history.rs`).
//!
//! - **Aprovações** (`approvals`, `kind` `workflow`): o pedido (`requested_at`), a aprovação (`approved_at`) e o fim
//!   (`revoked_at`): sem aprovação antes, foi a pessoa recusando o pedido; com aprovação, revogando.
//! - **Execuções** (`workflow_runs`): o começo, com quem pediu, e o fim pelo estado (concluída, falhou, cancelada,
//!   parada pelo teto), com o motivo.
//! - **Confirmações** (`pending` com a chave `workflow:<execução>:<passo>:<rodada>`): a resposta da pessoa pela opção
//!   escolhida (Aprovar, Refazer, Rejeitar) e o cancelamento.
//! - A lista sai da mais nova para a mais antiga, cortada no `limit`; `since` deixa de fora o que é mais velho.

use std::collections::HashMap;
use std::path::Path;

use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use super::run::{WorkflowRun, WorkflowRunOrigin, WorkflowRunStatus};
use crate::approvals::Approval;
use crate::pending::{Pending, PendingState};

/// A lista padrão e a maior.
pub const DEFAULT_HISTORY: usize = 300;
pub const MAX_HISTORY: usize = 1_000;

/// O que aconteceu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum WorkflowHistoryKind {
    /// O conteúdo pediu aprovação.
    ApprovalRequested,
    /// A pessoa aprovou o conteúdo.
    Approved,
    /// A pessoa recusou o pedido de aprovação.
    Refused,
    /// A pessoa revogou uma aprovação.
    Revoked,
    RunStarted,
    RunSucceeded,
    RunFailed,
    RunCancelled,
    /// Parada pelo teto de custo.
    RunHalted,
    /// Respostas à confirmação de um passo `confirm`.
    ConfirmApproved,
    ConfirmRedo,
    ConfirmRejected,
    /// A confirmação foi cancelada (pela pessoa ou porque a execução acabou).
    ConfirmCancelled,
}

/// Um acontecimento do histórico.
#[derive(Debug, Clone, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct WorkflowHistoryEvent {
    pub at: DateTime<Utc>,
    pub kind: WorkflowHistoryKind,
    /// O nome do workflow.
    pub workflow: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project: Option<Uuid>,
    /// A execução a que se refere.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub run: Option<Uuid>,
    /// A aprovação (ou o pedido) a que se refere.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub approval: Option<Uuid>,
    /// O número da pendência da confirmação (`#12`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pending: Option<i64>,
    /// O passo da confirmação.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub step: Option<String>,
    /// Quem pediu a execução (no começo dela).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub origin: Option<WorkflowRunOrigin>,
    /// O motivo, o erro ou o comentário da pessoa.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detail: Option<String>,
}

impl WorkflowHistoryEvent {
    fn new(at: DateTime<Utc>, kind: WorkflowHistoryKind, workflow: impl Into<String>) -> Self {
        WorkflowHistoryEvent {
            at,
            kind,
            workflow: workflow.into(),
            project: None,
            run: None,
            approval: None,
            pending: None,
            step: None,
            origin: None,
            detail: None,
        }
    }
}

/// O nome do workflow pelo caminho que a aprovação guarda (`.agent-vision/workflows/x.yaml` ou `x.yaml`).
pub fn workflow_of_subject(subject: &str) -> String {
    Path::new(subject).file_stem().and_then(|s| s.to_str()).unwrap_or(subject).to_owned()
}

/// Os acontecimentos de uma aprovação de workflow.
pub fn approval_events(a: &Approval) -> Vec<WorkflowHistoryEvent> {
    let workflow = workflow_of_subject(&a.subject);
    let event = |at, kind| WorkflowHistoryEvent { project: a.project, approval: Some(a.id), ..WorkflowHistoryEvent::new(at, kind, &workflow) };
    let mut out = vec![event(a.requested_at, WorkflowHistoryKind::ApprovalRequested)];
    if let Some(at) = a.approved_at {
        out.push(event(at, WorkflowHistoryKind::Approved));
    }
    if let Some(at) = a.revoked_at {
        let kind = if a.approved_at.is_some() { WorkflowHistoryKind::Revoked } else { WorkflowHistoryKind::Refused };
        out.push(event(at, kind));
    }
    out
}

/// O começo e, se acabou, o fim de uma execução.
pub fn run_events(run: &WorkflowRun) -> Vec<WorkflowHistoryEvent> {
    let event = |at, kind| WorkflowHistoryEvent { project: Some(run.project), run: Some(run.id), ..WorkflowHistoryEvent::new(at, kind, &run.workflow) };
    let mut out = vec![WorkflowHistoryEvent { origin: run.origin, ..event(run.started_at, WorkflowHistoryKind::RunStarted) }];
    if let Some(at) = run.finished_at {
        let kind = match run.status {
            WorkflowRunStatus::Succeeded => Some(WorkflowHistoryKind::RunSucceeded),
            WorkflowRunStatus::Failed => Some(WorkflowHistoryKind::RunFailed),
            WorkflowRunStatus::Cancelled => Some(WorkflowHistoryKind::RunCancelled),
            WorkflowRunStatus::HaltedBudget => Some(WorkflowHistoryKind::RunHalted),
            WorkflowRunStatus::Running | WorkflowRunStatus::WaitingHuman => None,
        };
        if let Some(kind) = kind {
            out.push(WorkflowHistoryEvent { detail: run.error.clone(), ..event(at, kind) });
        }
    }
    out
}

/// A resposta (ou o cancelamento) de uma confirmação; `workflows` dá o nome do workflow de cada execução.
pub fn pending_event(p: &Pending, workflows: &HashMap<Uuid, String>) -> Option<WorkflowHistoryEvent> {
    let key = p.dedupe_key.as_deref()?.strip_prefix("workflow:")?;
    let mut parts = key.split(':');
    let run: Uuid = parts.next()?.parse().ok()?;
    let step = parts.next().map(str::to_owned);
    let (at, kind, detail) = match p.state {
        PendingState::Answered => {
            let answer = p.answer.as_ref()?;
            let label = answer.option.as_deref().and_then(|letter| p.option(letter)).map(|o| o.label.as_str());
            let kind = match label {
                Some(crate::manager::CONFIRM_APPROVE) => WorkflowHistoryKind::ConfirmApproved,
                Some(crate::manager::CONFIRM_REDO) => WorkflowHistoryKind::ConfirmRedo,
                Some(crate::manager::CONFIRM_REJECT) => WorkflowHistoryKind::ConfirmRejected,
                _ => return None,
            };
            (answer.at, kind, answer.text.clone().filter(|t| !t.trim().is_empty()))
        }
        PendingState::Cancelled => {
            let cancel = p.cancelled.as_ref()?;
            (cancel.at, WorkflowHistoryKind::ConfirmCancelled, cancel.reason.clone())
        }
        PendingState::Open | PendingState::Expired => return None,
    };
    let workflow = workflows.get(&run).cloned().unwrap_or_default();
    Some(WorkflowHistoryEvent {
        project: p.project_id,
        run: Some(run),
        pending: Some(p.seq),
        step,
        detail,
        ..WorkflowHistoryEvent::new(at, kind, workflow)
    })
}

/// Junta, ordena da mais nova para a mais antiga, tira o que é mais velho que `since` e corta em `limit`.
pub fn finish(mut events: Vec<WorkflowHistoryEvent>, since: Option<DateTime<Utc>>, limit: usize) -> Vec<WorkflowHistoryEvent> {
    if let Some(since) = since {
        events.retain(|e| e.at >= since);
    }
    events.sort_by_key(|e| std::cmp::Reverse(e.at));
    events.truncate(limit.clamp(1, MAX_HISTORY));
    events
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use chrono::Duration;

    use super::*;

    #[test]
    fn nome_do_workflow_pelo_caminho_da_aprovacao() {
        assert_eq!(workflow_of_subject(".agent-vision/workflows/revisar.yaml"), "revisar");
        assert_eq!(workflow_of_subject("global.yml"), "global");
    }

    #[test]
    fn execucao_vira_comeco_e_fim_com_o_motivo() {
        let mut run = WorkflowRun::new("revisar", "version: 3\n", Uuid::new_v4(), BTreeMap::new());
        run.origin = Some(WorkflowRunOrigin::Schedule);
        let running = run_events(&run);
        assert_eq!(running.len(), 1);
        assert_eq!((running[0].kind, running[0].origin), (WorkflowHistoryKind::RunStarted, Some(WorkflowRunOrigin::Schedule)));

        run.status = WorkflowRunStatus::Cancelled;
        run.finished_at = Some(run.started_at + Duration::minutes(2));
        run.error = Some("cancelada pelo usuário".into());
        let done = run_events(&run);
        assert_eq!(done[1].kind, WorkflowHistoryKind::RunCancelled);
        assert_eq!(done[1].detail.as_deref(), Some("cancelada pelo usuário"));
    }

    #[test]
    fn ordena_corta_e_filtra_pelo_periodo() {
        let now = Utc::now();
        let at = |minutes: i64| WorkflowHistoryEvent::new(now - Duration::minutes(minutes), WorkflowHistoryKind::RunStarted, "w");
        let list = finish(vec![at(30), at(5), at(90), at(1)], Some(now - Duration::minutes(60)), 2);
        let ages: Vec<i64> = list.iter().map(|e| (now - e.at).num_minutes()).collect();
        assert_eq!(ages, [1, 5]);
    }
}
