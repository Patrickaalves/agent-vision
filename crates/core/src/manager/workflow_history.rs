//! O histórico dos workflows no `Manager`: lê aprovações, execuções e confirmações já gravadas e monta a lista pelas
//! regras puras de `crate::workflows::history`. Só lê; nada aqui grava.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;

use super::{Manager, Result};
use crate::approvals::ApprovalKind;
use crate::store::{WorkflowRunFilter, off_runtime};
use crate::workflows::history::{self, DEFAULT_HISTORY, WorkflowHistoryEvent};

/// O que o histórico filtra.
#[derive(Debug, Clone, Default)]
pub struct WorkflowHistoryFilter {
    pub project: Option<Uuid>,
    /// Deixa de fora o que é mais velho.
    pub since: Option<DateTime<Utc>>,
    /// Até quantos; padrão [`DEFAULT_HISTORY`].
    pub limit: Option<usize>,
}

impl Manager {
    /// Aprovações, recusas, execuções, cancelamentos e respostas às confirmações, dos mais novos para os mais antigos.
    pub fn workflow_history(&self, filter: &WorkflowHistoryFilter) -> Result<Vec<WorkflowHistoryEvent>> {
        let store = &self.inner.store;
        let limit = filter.limit.unwrap_or(DEFAULT_HISTORY).clamp(1, history::MAX_HISTORY);
        let runs = off_runtime(|| store.workflow_runs(&WorkflowRunFilter { project: filter.project, ..WorkflowRunFilter::default() }))?;
        let approvals = off_runtime(|| store.approvals_of_kind(ApprovalKind::Workflow))?;
        let pending = off_runtime(|| store.workflow_pending(filter.project, limit, Utc::now()))?;

        let mut names: HashMap<Uuid, String> = runs.iter().map(|r| (r.id, r.workflow.clone())).collect();
        let mut events: Vec<WorkflowHistoryEvent> = runs.iter().flat_map(history::run_events).collect();
        events.extend(
            approvals
                .iter()
                .filter(|a| filter.project.is_none_or(|p| a.project == Some(p)))
                .flat_map(history::approval_events),
        );
        for p in &pending {
            // A execução fora da lista (mais antiga que o corte) ainda dá o nome do workflow.
            let run = p.task_id;
            if !names.contains_key(&run)
                && let Some(found) = off_runtime(|| store.workflow_run(run))?
            {
                names.insert(run, found.workflow);
            }
            events.extend(history::pending_event(p, &names));
        }
        Ok(history::finish(events, filter.since, limit))
    }
}
