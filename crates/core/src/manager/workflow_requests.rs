//! O workflow pedido por uma conversa (ADR 0063): `run_workflow` vindo de uma tarefa pelo MCP.
//!
//! - **Dentro da autonomia de quem pede, roda na hora** (`WorkflowOrigin::Task`): o teto é a autonomia da tarefa, como
//!   sempre foi ([`Manager::run_workflow`]).
//! - **Acima dela, numa conversa, vira pedido à pessoa**: uma pendência com a ação [`ACTION_KIND`] (opção A, «Rodar»),
//!   que aparece no chamado, na conversa e em Decisões. **Só o clique da pessoa** a transforma em execução, com a origem
//!   `WorkflowOrigin::Confirmed` (sem teto, como um pedido dela, ligada à conversa e isolada se ela for). Tarefa que
//!   não é conversa (delegada, de bot, de workflow) continua recebendo a recusa: ninguém está olhando para confirmar.
//! - **O pedido guarda o que a pessoa vê**: o hash do arquivo, as entradas, os anexos e o resumo dos passos (CLI e
//!   autonomia) vão na referência da ação. Se o arquivo mudou entre o pedido e o clique, nada roda e a conversa recebe
//!   o motivo; a aprovação por conteúdo (Aprovações) continua valendo por cima.
//! - **Ajustar entradas** ([`Manager::workflow_request_run`]) troca as entradas e os anexos do pedido aberto e responde
//!   a opção A, pelo mesmo caminho: a mesma ação roda uma vez só (o resultado é gravado uma vez, `pending_action_result`).
//! - **A conversa de chamado** roda no projeto do chamado ([`Manager::workflow_project_of`]); as entradas que ela não
//!   preencheu e que o chamado conhece pelo nome (`titulo`, `pasta`, `contexto`, `itens`, `id`, `url`, `objetivo`)
//!   vêm do chamado ([`crate::cases::known_input`]), e a execução entra no histórico da etapa da conversa.
//! - **Anexos:** só os da própria conversa (nomes da pasta de anexos dela), copiados para a pasta do pedido e depois
//!   para a da execução; o primeiro passo `agent` recebe uma cópia.

use std::collections::{BTreeMap, HashMap};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::workflows::{WorkflowOrigin, WorkflowRequest, WorkflowStart, invalid};
use super::{Manager, Result};
use crate::approvals::ApprovalSummary;
use crate::cases::{self, CaseRun, CaseRunKind};
use crate::model::{Autonomy, Task};
use crate::pending::{Pending, PendingAction, PendingAnswerForm, PendingAnswerInput, PendingInput, PendingKind, PendingOptionInput};
use crate::workflows::{self, WorkflowRun};

/// O tipo da ação presa à pendência do pedido.
pub const ACTION_KIND: &str = "workflow_run";

/// O que a referência da ação guarda: o pedido como a pessoa o viu.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct WorkflowRequestRef {
    pub project: Uuid,
    pub name: String,
    pub hash: String,
    pub inputs: BTreeMap<String, String>,
    /// Anexos guardados na pasta do pedido (`storage`).
    #[serde(default)]
    pub attachments: Vec<String>,
    /// A pasta de anexos do pedido (um id só dele).
    pub storage: Uuid,
    /// A autonomia da conversa e a maior que o workflow pede.
    pub ceiling: Autonomy,
    pub wanted: Autonomy,
    pub summary: ApprovalSummary,
}

/// O que `run_workflow` de uma tarefa devolve.
#[derive(Debug, Clone, PartialEq)]
pub enum TaskWorkflowStart {
    Started { run: WorkflowRun },
    /// O conteúdo precisa de aprovação na tela de Aprovações; nada rodou.
    NeedsApproval { approval: Uuid, summary: ApprovalSummary },
    /// Acima da autonomia da conversa: a pessoa decide no cartão; nada rodou.
    NeedsConfirmation { pending: Box<Pending> },
}

impl Manager {
    /// `run_workflow` de dentro de uma tarefa (veja o `//!`). `attachments` são nomes da pasta de anexos dela.
    pub fn request_workflow(&self, task: Uuid, project: Uuid, name: &str, inputs: HashMap<String, String>, attachments: &[String]) -> Result<TaskWorkflowStart> {
        let caller = self.get_task(task)?;
        let own = self.resolve_attachments(task, attachments)?;
        let file = self.workflow_file(project, name)?;
        let (workflow, _) = workflows::load(&file.source).map_err(|ds| invalid(format!("o workflow {name} tem erros: {}", super::workflows::problems(&ds))))?;
        let inputs = self.fill_case_inputs(&caller, &workflow, inputs)?;
        let ceiling = caller.spec.autonomy.unattended();
        let wanted = super::workflows::max_autonomy(&workflow);
        if wanted <= ceiling || !caller.spec.chat {
            let staged = self.stage_copies(&own)?;
            let request = WorkflowRequest { project, name: name.to_owned(), inputs, origin: WorkflowOrigin::Task(task) };
            return Ok(match self.run_workflow_with(request, &staged)? {
                WorkflowStart::Started { run } => {
                    self.link_case_run(&caller, &run);
                    TaskWorkflowStart::Started { run }
                }
                WorkflowStart::NeedsApproval { approval, summary } => TaskWorkflowStart::NeedsApproval { approval, summary },
            });
        }
        if let Some(run) = self.workflow_of_task(task)? {
            return Err(invalid(format!("uma tarefa de workflow não inicia outro workflow (esta faz parte da execução {run})")));
        }
        // Confere as entradas agora: a pessoa não deve receber um cartão que vai falhar ao clicar.
        let inputs = workflows::check_inputs(&workflow, &inputs)
            .map_err(|ds| invalid(format!("entradas inválidas: {}", super::workflows::problems(&ds))))?;
        let summary = super::workflows::approval_summary(&workflow, &self.presets()?, &self.model_levels()?);
        let storage = Uuid::new_v4();
        let staged = self.stage_copies(&own)?;
        let saved = self.claim_pending_attachments(storage, &staged)?.into_iter().map(|a| a.name).collect();
        let reference = WorkflowRequestRef {
            project,
            name: name.to_owned(),
            hash: workflows::run::sha256_hex(&file.source),
            inputs: inputs.into_iter().collect(),
            attachments: saved,
            storage,
            ceiling,
            wanted,
            summary,
        };
        let input = request_input(&reference, &self.project(project)?.name, task);
        let action = PendingAction {
            kind: ACTION_KIND.into(),
            reference: serde_json::to_string(&reference).map_err(anyhow::Error::from)?,
            on: "A".into(),
            result: None,
        };
        let created = self.pending_create_with_action(task, input, action)?;
        if created.already_existed {
            self.drop_attachments(storage);
        }
        Ok(TaskWorkflowStart::NeedsConfirmation { pending: Box::new(created.pending) })
    }

    /// «Ajustar entradas»: troca entradas e anexos (nomes de [`Manager::save_pending_attachment`]) do pedido aberto e
    /// roda, como a opção A. Só a pessoa (rota do token mestre).
    pub fn workflow_request_run(&self, pending: Uuid, inputs: HashMap<String, String>, attachments: &[String]) -> Result<Pending> {
        let current = self.pending_get(pending)?;
        let mut reference = request_of(&current).ok_or_else(|| invalid("esta pendência não é um pedido de workflow"))?;
        if !current.state.is_waiting() {
            return Err(super::ManagerError::Conflict(format!("o pedido #{} já foi decidido", current.seq)));
        }
        let workflow = self.workflow_file(reference.project, &reference.name)?;
        let (parsed, _) = workflows::load(&workflow.source).map_err(|ds| invalid(super::workflows::problems(&ds)))?;
        let inputs = workflows::check_inputs(&parsed, &inputs).map_err(|ds| invalid(format!("entradas inválidas: {}", super::workflows::problems(&ds))))?;
        self.check_pending_attachments(attachments)?;
        let storage = Uuid::new_v4();
        let saved = self.claim_pending_attachments(storage, attachments)?.into_iter().map(|a| a.name).collect();
        let old = reference.storage;
        reference.inputs = inputs.into_iter().collect();
        reference.attachments = saved;
        reference.storage = storage;
        self.pending_set_action_reference(pending, serde_json::to_string(&reference).map_err(anyhow::Error::from)?)?;
        self.drop_attachments(old);
        let answer = PendingAnswerInput { form: PendingAnswerForm::Option, option: Some("A".into()), text: Some("Rodar com as entradas ajustadas pela pessoa.".into()) };
        self.pending_answer(pending, &answer)
    }

    /// A ação da pendência respondida com «Rodar»: começa a execução e devolve o resultado para gravar (`done`, texto).
    pub(super) fn run_workflow_request(&self, pending: &Pending) -> (bool, String) {
        let Some(reference) = request_of(pending) else { return (false, "a referência do pedido não pôde ser lida".into()) };
        let outcome = self.start_requested(pending.task_id, &reference);
        self.drop_attachments(reference.storage);
        match outcome {
            Ok(text) => (true, text),
            Err(e) => (false, e.to_string()),
        }
    }

    fn start_requested(&self, task: Uuid, reference: &WorkflowRequestRef) -> Result<String> {
        let file = self.workflow_file(reference.project, &reference.name)?;
        if workflows::run::sha256_hex(&file.source) != reference.hash {
            return Err(invalid(format!("o workflow {} mudou desde o pedido; nada rodou. Peça de novo para a pessoa ver a versão atual", reference.name)));
        }
        let staged = self.stage_copies(&self.resolve_attachments(reference.storage, &reference.attachments)?)?;
        let request = WorkflowRequest {
            project: reference.project,
            name: reference.name.clone(),
            inputs: reference.inputs.clone().into_iter().collect(),
            origin: WorkflowOrigin::Confirmed(task),
        };
        match self.run_workflow_with(request, &staged)? {
            WorkflowStart::Started { run } => {
                if let Ok(caller) = self.get_task(task) {
                    self.link_case_run(&caller, &run);
                }
                Ok(format!(
                    "A execução {} do workflow {} começou. Acompanhe com `workflow_status` ou espere com `workflow_wait`.",
                    run.id, run.workflow
                ))
            }
            WorkflowStart::NeedsApproval { .. } => {
                Err(invalid("o conteúdo deste workflow ainda precisa de aprovação na tela Aprovações; nada rodou"))
            }
        }
    }

    /// O trecho do contexto da conversa de um chamado com os workflows da etapa: o que cada um faz, as entradas e a
    /// autonomia dos passos, e como pedir. Vazio sem workflow fixado. O que não abre fica de fora (com o motivo).
    pub(super) fn stage_workflows_note(&self, project: Option<Uuid>, names: &[String], ceiling: Autonomy) -> String {
        if names.is_empty() {
            return String::new();
        }
        let (presets, levels) = match (self.presets(), self.model_levels()) {
            (Ok(presets), Ok(levels)) => (presets, levels),
            _ => return String::new(),
        };
        let files = self.workflow_files(project).unwrap_or_default();
        let mut out = String::from("\n\n## Workflows desta etapa\n\nO usuário deixou estes workflows prontos para esta etapa. Rode com `run_workflow` quando ele pedir ou quando combinar com ele; as entradas que o chamado conhece vêm sozinhas.");
        if project.is_none() {
            out.push_str(" O chamado ainda não tem projeto: os workflows do projeto não aparecem, e o usuário escolhe um na aba Automação.");
        }
        out.push('\n');
        for name in names {
            let Some(file) = files.iter().find(|f| &f.name == name) else {
                out.push_str(&format!("\n- `{name}`: não encontrado (apagado ou de outro projeto).\n"));
                continue;
            };
            let Ok((workflow, _)) = workflows::load(&file.source) else {
                out.push_str(&format!("\n- `{name}`: tem erros e não roda.\n"));
                continue;
            };
            let summary = super::workflows::approval_summary(&workflow, &presets, &levels);
            let wanted = super::workflows::max_autonomy(&workflow);
            out.push_str(&format!("\n- `{name}`"));
            if let Some(title) = &workflow.title {
                out.push_str(&format!(" ({title})"));
            }
            if let Some(description) = &workflow.description {
                out.push_str(&format!(": {description}"));
            }
            out.push('\n');
            let steps: Vec<String> = summary
                .steps
                .iter()
                .map(|s| format!("{} ({}, {})", s.name, s.cli.as_deref().unwrap_or("sem CLI"), s.autonomy.map(autonomy_label).unwrap_or("—")))
                .collect();
            out.push_str(&format!("  - Passos: {}\n", steps.join(" → ")));
            if !workflow.inputs.is_empty() {
                let inputs: Vec<String> = workflow.inputs.iter().map(|i| if i.required { format!("{}*", i.id) } else { i.id.clone() }).collect();
                out.push_str(&format!("  - Entradas (* obrigatória): {}\n", inputs.join(", ")));
            }
            if wanted > ceiling {
                out.push_str(&format!(
                    "  - Pede {}, acima da sua autonomia ({}): `run_workflow` vira um pedido que o usuário confirma.\n",
                    autonomy_label(wanted),
                    autonomy_label(ceiling)
                ));
            }
        }
        out
    }

    /// As entradas que a conversa de um chamado não preencheu e que o chamado conhece pelo nome.
    fn fill_case_inputs(&self, task: &Task, workflow: &workflows::Workflow, mut inputs: HashMap<String, String>) -> Result<HashMap<String, String>> {
        let Some((id, stage)) = self.case_of_task(task) else { return Ok(inputs) };
        let Some(case) = self.inner.store.case(id)? else { return Ok(inputs) };
        let missing: Vec<&str> =
            workflow.inputs.iter().map(|i| i.id.as_str()).filter(|id| inputs.get(*id).is_none_or(|v| v.trim().is_empty())).collect();
        if missing.is_empty() {
            return Ok(inputs);
        }
        let context = if missing.iter().any(|id| cases::known_input_is_context(id)) { self.case_context(id, &stage, None)? } else { String::new() };
        for id in missing {
            if let Some(value) = cases::known_input(&case, &context, id) {
                inputs.insert(id.to_owned(), value);
            }
        }
        Ok(inputs)
    }

    /// Põe no histórico do chamado a execução que uma conversa dele pediu, na etapa da conversa.
    fn link_case_run(&self, task: &Task, run: &WorkflowRun) {
        let Some((id, stage)) = self.case_of_task(task) else { return };
        let title = self
            .workflow_file(run.project, &run.workflow)
            .ok()
            .and_then(|file| workflows::load(&file.source).ok())
            .and_then(|(w, _)| w.title)
            .unwrap_or_else(|| run.workflow.clone());
        let entry = CaseRun { kind: CaseRunKind::Workflow, stage, target: run.id.to_string(), title, at: Utc::now(), output: None };
        if let Err(e) = self.inner.store.update_case(id, |case| cases::push_run(case, entry)) {
            tracing::warn!(case = %id, run = %run.id, "não deu para pôr a execução no chamado: {e}");
        }
    }
}

/// O pedido de uma pendência, se ela for um.
pub fn request_of(pending: &Pending) -> Option<WorkflowRequestRef> {
    let action = pending.action.as_ref().filter(|a| a.kind == ACTION_KIND)?;
    serde_json::from_str(&action.reference).ok()
}

fn autonomy_label(a: Autonomy) -> &'static str {
    match a {
        Autonomy::ReadOnly => "Só leitura",
        Autonomy::Edit => "Editar",
        Autonomy::Ask => "Perguntar",
        Autonomy::Full => "Autonomia total",
    }
}

/// A pendência que a pessoa vê: o que roda, onde, com quais entradas e quanta autonomia.
fn request_input(r: &WorkflowRequestRef, project: &str, task: Uuid) -> PendingInput {
    let title = if r.summary.title.is_empty() { r.name.clone() } else { r.summary.title.clone() };
    let mut context = format!(
        "A conversa pediu o workflow «{title}» no projeto {project}. Ela está em {} e o workflow pede {}: só roda com o seu clique.\n\nPassos:\n",
        autonomy_label(r.ceiling),
        autonomy_label(r.wanted)
    );
    for (n, step) in r.summary.steps.iter().enumerate() {
        let cli = step.cli.as_deref().unwrap_or("—");
        let autonomy = step.autonomy.map(autonomy_label).unwrap_or("—");
        context.push_str(&format!("{}. {} · {cli} · {autonomy}\n", n + 1, step.name));
    }
    if !r.inputs.is_empty() {
        context.push_str("\nEntradas:\n");
        for (id, value) in &r.inputs {
            let short: String = value.chars().take(200).collect();
            let more = if value.chars().count() > 200 { "…" } else { "" };
            context.push_str(&format!("- {id}: {short}{more}\n"));
        }
    }
    if !r.attachments.is_empty() {
        context.push_str(&format!("\nAnexos: {}\n", r.attachments.len()));
    }
    PendingInput {
        kind: PendingKind::Question,
        title: format!("Rodar o workflow «{title}»"),
        context,
        options: vec![
            PendingOptionInput { label: "Rodar".into(), detail: Some("Começa agora, com a autonomia de cada passo.".into()), recommended: false },
            PendingOptionInput { label: "Não rodar".into(), detail: Some("A conversa recebe a recusa e segue sem ele.".into()), recommended: false },
        ],
        dedupe_key: Some(format!("workflow:{task}:{}", r.name)),
        ..PendingInput::default()
    }
}
