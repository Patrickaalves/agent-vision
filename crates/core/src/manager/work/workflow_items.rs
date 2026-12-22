//! O workflow como item do plano (ADR 0066).
//!
//! - **Quem roda é a coordenadora**, com `run_workflow` e `work_item`, e só um item abaixo do que ela coordena. A
//!   tarefa comum não roda (`delegate` recusa o item, em `bindable`).
//! - **Aprovar o plano aprova a autonomia do workflow**: a execução usa a origem `Plan`, sem o teto da coordenadora,
//!   como a do botão do plano. A aprovação de conteúdo (Aprovações) continua valendo por cima.
//! - **As entradas do plano mandam**: as que a coordenadora passa só preenchem as que o plano deixou vazias (a saída
//!   de um item anterior, por exemplo).
//! - **Só com as dependências aceitas** e com o item aberto (ou esperando, ou de volta depois de uma falha).
//! - **O fim da execução fecha o item** ([`Manager::work_workflow_finished`]): concluída, vai para revisão (se o item
//!   pede) ou é aceita; falhou ou foi cancelada, volta a aberto com o motivo na nota. A coordenadora recebe o fim como
//!   mensagem (a entrega das execuções, `workflow_requests.rs`) e segue o plano.

use std::collections::HashMap;

use super::super::workflows::{WorkflowOrigin, WorkflowRequest, WorkflowStart};
use super::{Manager, Result, Uuid, WorkStatus, accept, conflict, db, descends, invalid, ready, start_ancestors};
use crate::store::off_runtime;
use crate::workflows::{WorkflowRun, WorkflowRunStatus};
use crate::work::WorkAcceptor;

impl Manager {
    /// A coordenadora `caller` roda o workflow do item `item`. Devolve a execução que começou.
    pub fn run_work_workflow(&self, caller: Uuid, item: Uuid, name: &str, extra: HashMap<String, String>) -> Result<WorkflowRun> {
        let lead = self.work_coordinated(caller)?.ok_or_else(|| invalid("só a coordenadora do plano roda o workflow de um item"))?;
        let _claim = self.inner.claims.lock(item);
        let current = off_runtime(|| self.inner.store.read_work(|conn| {
            let items = db::list(conn, lead.project_id)?;
            let found = items.iter().find(|i| i.id == item).cloned();
            Ok(found.map(|i| (descends(&items, i.id, lead.id), ready(conn, &i).unwrap_or(false), i)))
        }))?;
        let Some((below, deps_ready, current)) = current else { return Err(invalid("item do plano inexistente")) };
        if !below {
            return Err(invalid("o item não está abaixo do que você coordena"));
        }
        let Some(workflow) = current.fields.workflow.clone() else {
            return Err(invalid("este item não é um workflow: delegue com delegate e work_item"));
        };
        if workflow.name != name {
            return Err(invalid(&format!("o item roda o workflow `{}`, não `{name}`", workflow.name)));
        }
        if !matches!(current.status, WorkStatus::Open | WorkStatus::Waiting) {
            return Err(conflict("o item não está aberto: confira o estado dele no plano"));
        }
        if !deps_ready {
            return Err(conflict("as dependências do item ainda não foram aceitas"));
        }
        let mut inputs: HashMap<String, String> = extra;
        inputs.extend(workflow.inputs.clone());
        let request = WorkflowRequest { project: current.project_id, name: workflow.name.clone(), inputs, origin: WorkflowOrigin::Plan(caller) };
        let run = match self.run_workflow(request)? {
            WorkflowStart::Started { run } => run,
            WorkflowStart::NeedsApproval { .. } => {
                return Err(invalid(&format!(
                    "o conteúdo do workflow `{}` precisa de aprovação: peça à pessoa que aprove em Aprovações e rode de novo",
                    workflow.name
                )));
            }
        };
        let id = run.id;
        off_runtime(|| self.inner.store.write_work(|conn| {
            let Some(mut item) = db::get(conn, item)? else { return Ok(()) };
            item.workflow_run = Some(id);
            item.status = WorkStatus::InProgress;
            item.note = None;
            item.revision += 1;
            db::save(conn, &item)?;
            start_ancestors(conn, &item)?;
            Ok(())
        }))?;
        tracing::info!(item = %item, run = %id, "o workflow do item do plano começou");
        Ok(run)
    }

    /// A execução `run` acabou: o item que a rodou fecha. Sem item, nada a fazer.
    pub(in crate::manager) fn work_workflow_finished(&self, run: &WorkflowRun) {
        if run.task.is_none() {
            return;
        }
        let result = off_runtime(|| self.inner.store.write_work(|conn| {
            let Some(mut item) = db::list(conn, run.project)?.into_iter().find(|i| i.workflow_run == Some(run.id)) else { return Ok(()) };
            if item.status != WorkStatus::InProgress {
                return Ok(());
            }
            let short = &run.id.simple().to_string()[..8];
            if run.status == WorkflowRunStatus::Succeeded {
                item.evidence = vec![format!("workflow `{}` concluído (execução {short})", run.workflow)];
                item.note = None;
                if item.fields.review_required {
                    item.status = WorkStatus::InReview;
                    item.revision += 1;
                } else {
                    accept(conn, &mut item, WorkAcceptor::Auto)?;
                }
            } else {
                let why = run.error.as_deref().filter(|e| !e.is_empty()).unwrap_or(run.status.as_str());
                item.note = Some(format!("o workflow `{}` não terminou bem (execução {short}): {why}", run.workflow).chars().take(2_000).collect());
                item.status = WorkStatus::Open;
                item.revision += 1;
            }
            db::save(conn, &item)?;
            Ok(())
        }));
        if let Err(e) = result {
            tracing::warn!(run = %run.id, "não deu para fechar o item do plano do workflow: {e}");
        }
    }
}
