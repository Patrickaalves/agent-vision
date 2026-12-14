//! Execução dos workflows no `Manager` (ADR 0042; tipos e regras puras em `crate::workflows`, gravação em
//! `store/workflows.rs`).
//!
//! - **Onde ficam os arquivos:** `<projeto>/.agent-vision/workflows/<nome>.yaml` (lido por `nofollow`, conteúdo não
//!   confiável) e `<dados>/workflows/<nome>.yaml` (global, do próprio usuário). O do projeto vale mais. O `name` do
//!   arquivo é o nome dele, sem a extensão.
//! - **Portão** ([`Manager::run_workflow`]): lê, valida, confere as entradas e pergunta à aprovação por conteúdo
//!   (`approval_check`) com o resumo; sem aprovação devolve [`WorkflowStart::NeedsApproval`] e nada roda. Quem pede
//!   de dentro de uma tarefa não roda workflow se ela (ou quem a delegou) já é passo de workflow (`meta`
//!   `workflow.run`): é a trava contra laço. Quem pede de uma tarefa ou do terminal não roda workflow com passo acima
//!   da própria autonomia.
//! - **Cada passo `agent` é uma tarefa comum** (`submit_with`), com `meta` `workflow.run`, `workflow.step` e
//!   `workflow.name` (namespace só do daemon) e `client_ref` `workflow:<execução>:<passo>`: repetir o envio (subida,
//!   avanço duplicado) devolve a mesma tarefa. A autonomia é a do preset (sem `ask`: ninguém aprova) limitada ao
//!   `permission` do passo; `worktree` vira `isolated`; `timeout` vira o tempo máximo da tarefa.
//! - **O avanço vem do fim do turno**: `Manager::settled` (o que vem logo depois de `close_turn`, sem trava na mão)
//!   chama [`Manager::workflow_task_settled`], que grava a saída do passo e solta os próximos. Não há laço em segundo
//!   plano; só o relógio do `max_duration`, que dorme até o prazo.
//! - **Uma decisão por execução**: tudo o que lê e grava a execução segura `claims` com a chave do id dela (antes do
//!   `client_ref` e das tarefas, na ordem do `//!` de `manager/mod.rs`). Cancelar as tarefas acontece **depois** de
//!   soltar a trava, porque o cancelamento chama o gancho de novo.
//! - **Falha** de um passo falha a execução: os pendentes ficam `cancelled` e as tarefas vivas são canceladas.
//!   Cancelar a execução faz o mesmo. Passou do `limits.max_duration`, idem. O teto diário de custo para a execução
//!   em `halted_budget`.
//! - **Subida** ([`Manager::reconcile_workflows`]): as execuções `running` voltam a andar pelo estado gravado. A
//!   tarefa de passo que o reinício interrompeu continua pela sessão (ou é reenviada); a que assentou com o daemon
//!   fora é lida agora; o passo que nunca abriu abre agora, pelo mesmo `client_ref`. A definição de uma execução
//!   fica em memória; depois de um reinício é relida do arquivo, e se o arquivo mudou a execução falha.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use super::{Manager, ManagerError, Result, SubmitOptions};
use crate::approvals::{self, ApprovalCheck, ApprovalKind, ApprovalRequest, ApprovalStep, ApprovalSummary};
use crate::model::{AgentKind, Autonomy, Preset, Project, Task, TaskSpec, TaskStatus};
use crate::store::off_runtime;
use crate::store::WorkflowRunFilter;
use crate::workflows::{
    self, Context, Diagnostic, Graph, Input, OutputFormat, StepKind, StepValue, Workflow, WorkflowRun, WorkflowRunStatus,
    WorkflowStepRun, WorkflowStepStatus,
};

/// Chaves de `meta` que o daemon grava nas tarefas dos passos.
pub const META_RUN: &str = "workflow.run";
pub const META_STEP: &str = "workflow.step";
pub const META_NAME: &str = "workflow.name";
/// A pasta dos workflows de um projeto, a partir da raiz dele.
pub const PROJECT_WORKFLOWS: [&str; 2] = [".agent-vision", "workflows"];
/// O maior prazo de `workflow_wait`.
pub const MAX_WAIT_SECS: u64 = 50;
/// O que o `confirm` responde até o passo de confirmação existir.
pub const CONFIRM_UNAVAILABLE: &str = "o passo confirm ainda não está disponível";
/// Extensões aceitas, na ordem de procura.
const EXTENSIONS: [&str; 2] = ["yaml", "yml"];
/// O maior prazo de uma tarefa (o mesmo de `prepare_spec`).
const MAX_TASK_TIMEOUT: u64 = 86_400;
/// Níveis de pai lidos na trava contra laço.
const MAX_ANCESTORS: usize = 64;

/// O estado dos workflows no `Manager`: a definição de cada execução em andamento (trava folha) e a pasta global.
pub(super) struct State {
    active: Mutex<HashMap<Uuid, Arc<Active>>>,
    dir: std::sync::RwLock<PathBuf>,
    /// Acorda quem espera uma execução ([`Manager::wait_workflow_run`]) a cada gravação.
    changed: tokio::sync::Notify,
}

impl Default for State {
    fn default() -> Self {
        State {
            active: Mutex::default(),
            dir: std::sync::RwLock::new(std::env::temp_dir().join(format!("agent-vision-workflows-{}", Uuid::new_v4()))),
            changed: tokio::sync::Notify::new(),
        }
    }
}

/// Uma execução em andamento: o workflow lido e o que não muda enquanto ela roda.
struct Active {
    workflow: Workflow,
    graph: Graph,
    project: Project,
    deadline: Option<DateTime<Utc>>,
}

/// De onde veio um workflow.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowScope {
    /// `<projeto>/.agent-vision/workflows`: passa pela aprovação.
    Project,
    /// `<dados>/workflows`: do usuário, confiável.
    Global,
}

/// Um arquivo de workflow lido.
#[derive(Debug, Clone)]
pub struct WorkflowFile {
    pub name: String,
    pub scope: WorkflowScope,
    /// O caminho como a aprovação o guarda (relativo ao projeto, ou o nome do arquivo global).
    pub subject: String,
    pub source: String,
}

/// Um workflow na lista ([`Manager::workflows`]).
#[derive(Debug, Clone, Serialize)]
pub struct WorkflowInfo {
    pub name: String,
    pub scope: WorkflowScope,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub inputs: Vec<Input>,
    pub steps: usize,
    /// Os erros que impedem o workflow de rodar; vazio quando ele roda.
    pub errors: Vec<Diagnostic>,
}

/// Quem pede a execução.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkflowOrigin {
    /// O usuário, pelo app ou pela rota do token mestre.
    User,
    /// Uma tarefa, pelo MCP: a trava contra laço e o teto da autonomia dela valem.
    Task(Uuid),
    /// Uma sessão do terminal, com o teto de autonomia dela no projeto.
    Terminal(Autonomy),
}

/// O pedido de execução.
#[derive(Debug, Clone)]
pub struct WorkflowRequest {
    /// O projeto em cuja pasta a execução roda.
    pub project: Uuid,
    pub name: String,
    pub inputs: HashMap<String, String>,
    pub origin: WorkflowOrigin,
}

/// O que o portão respondeu.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum WorkflowStart {
    /// A execução começou.
    Started { run: WorkflowRun },
    /// O conteúdo precisa de aprovação na tela de Aprovações; nada rodou.
    NeedsApproval { approval: Uuid, summary: ApprovalSummary },
}

/// Uma execução com os passos.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WorkflowRunDetail {
    pub run: WorkflowRun,
    pub steps: Vec<WorkflowStepRun>,
}

/// Como acabou a espera de [`Manager::wait_workflow_run`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowWait {
    Finished,
    WaitingHuman,
    StillRunning,
}

/// O fim de um passo.
enum Outcome {
    Succeeded { text: String, json: Option<serde_json::Value> },
    Failed(String),
    Cancelled(String),
}

/// O `client_ref` da tarefa de um passo.
pub fn step_client_ref(run: Uuid, step: &str) -> String {
    format!("workflow:{run}:{step}")
}

/// Nome de workflow: minúsculas, dígitos e hífen, até 64, começando por letra ou dígito.
fn valid_name(name: &str) -> bool {
    let b = name.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn invalid(message: impl Into<String>) -> ManagerError {
    ManagerError::Invalid(message.into())
}

/// Os erros de um texto numa mensagem só (os três primeiros).
fn problems(diagnostics: &[Diagnostic]) -> String {
    let errors: Vec<String> = diagnostics.iter().filter(|d| d.is_error()).take(3).map(ToString::to_string).collect();
    let more = diagnostics.iter().filter(|d| d.is_error()).count().saturating_sub(3);
    let mut text = errors.join("; ");
    if more > 0 {
        text.push_str(&format!(" (e mais {more})"));
    }
    text
}

/// Lê um arquivo aberto com o teto de tamanho do parser.
fn read_capped(mut file: impl Read, name: &str) -> Result<String> {
    let mut bytes = Vec::new();
    file.by_ref().take(workflows::MAX_FILE_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(anyhow::Error::from)?;
    if bytes.len() > workflows::MAX_FILE_BYTES {
        return Err(invalid(format!("o workflow {name} passa de {} KiB", workflows::MAX_FILE_BYTES / 1024)));
    }
    String::from_utf8(bytes).map_err(|_| invalid(format!("o workflow {name} não é texto UTF-8")))
}

/// A pasta de workflows do projeto, sem seguir link. `None` se ela não existe.
fn project_dir(project: &Path) -> Result<Option<crate::nofollow::Dir>> {
    let open = || -> std::io::Result<crate::nofollow::Dir> {
        let mut dir = crate::nofollow::Dir::open(project)?;
        for name in PROJECT_WORKFLOWS {
            dir = dir.open_dir(OsStr::new(name))?;
        }
        Ok(dir)
    };
    match open() {
        Ok(dir) => Ok(Some(dir)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(invalid(format!("não deu para abrir a pasta de workflows do projeto: {e}"))),
    }
}

/// O resumo que a pessoa vê ao aprovar: cada passo com a CLI e o teto de autonomia.
fn approval_summary(w: &Workflow, presets: &[Preset]) -> ApprovalSummary {
    let steps = w
        .steps
        .iter()
        .map(|step| {
            let (cli, autonomy) = match &step.kind {
                StepKind::Agent(a) => {
                    let agent = a.agent.or_else(|| {
                        a.preset.as_ref().and_then(|name| presets.iter().find(|p| &p.name == name)).map(|p| p.agent)
                    });
                    (agent.map(|k| k.as_str().to_owned()), Some(a.permission.autonomy()))
                }
                StepKind::Confirm(_) => (None, None),
            };
            ApprovalStep { name: step.name.clone().unwrap_or_else(|| step.id.clone()), cli, autonomy }
        })
        .collect();
    let title = w.title.clone().unwrap_or_else(|| w.name.clone());
    ApprovalSummary { title, steps, ..ApprovalSummary::default() }.normalized()
}

/// A maior autonomia que os passos do workflow pedem.
fn max_autonomy(w: &Workflow) -> Autonomy {
    w.steps.iter().filter_map(|s| s.agent()).map(|a| a.permission.autonomy()).max().unwrap_or(Autonomy::ReadOnly)
}

/// Lê a resposta de uma tarefa que terminou bem, conforme o `output` do passo.
fn read_output(step: &workflows::AgentStep, task: &Task) -> Outcome {
    let mut text = task.summary.clone().unwrap_or_default();
    if let Some(max) = step.output.max_chars {
        let max = max as usize;
        if text.chars().count() > max {
            text = text.chars().take(max).collect();
        }
    }
    if step.output.format != OutputFormat::Json {
        return Outcome::Succeeded { text, json: None };
    }
    let full = task.summary.as_deref().unwrap_or_default();
    let Some(json) = workflows::schema::extract_json(full) else {
        return Outcome::Failed("a saída do passo não é um JSON válido".into());
    };
    if let Some(schema) = &step.output.schema
        && let Err(problem) = workflows::schema::check(schema, &json)
    {
        return Outcome::Failed(format!("a saída do passo não cumpre o schema: {problem}"));
    }
    Outcome::Succeeded { text, json: Some(json) }
}

/// O fim da tarefa de um passo.
fn outcome(step: &workflows::AgentStep, task: &Task) -> Outcome {
    match task.status {
        status if status.succeeded() => read_output(step, task),
        TaskStatus::Cancelled => Outcome::Cancelled(format!("a tarefa {} do passo foi cancelada", short_id(task.id))),
        _ => {
            let why = task.summary.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("sem resumo");
            let why: String = why.chars().take(500).collect();
            Outcome::Failed(format!("a tarefa {} do passo falhou: {why}", short_id(task.id)))
        }
    }
}

/// A autonomia como o JSON a escreve (`read_only`, `edit`...).
fn autonomy_name(autonomy: Autonomy) -> String {
    serde_json::to_value(autonomy).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
}

fn short_id(id: Uuid) -> String {
    id.to_string()[..8].to_owned()
}

/// A tarefa falhou porque o daemon caiu com ela aberta (`Manager::build`).
fn interrupted_by_restart(task: &Task) -> bool {
    task.status == TaskStatus::Failed && task.summary.as_deref() == Some(super::INTERRUPTED_SUMMARY)
}

impl Manager {
    /// A pasta dos workflows globais (`<dados>/workflows`).
    pub fn workflows_dir(&self) -> PathBuf {
        self.inner.workflows.dir.read().unwrap().clone()
    }

    pub fn set_workflows_dir(&self, dir: PathBuf) {
        *self.inner.workflows.dir.write().unwrap() = dir;
    }

    /// Os workflows que o projeto alcança (os dele e os globais; o do projeto esconde o global de mesmo nome), em
    /// ordem de nome. Sem projeto, só os globais.
    pub fn workflows(&self, project: Option<Uuid>) -> Result<Vec<WorkflowInfo>> {
        let mut files: BTreeMap<String, WorkflowScope> = BTreeMap::new();
        for name in self.global_names()? {
            files.insert(name, WorkflowScope::Global);
        }
        if let Some(id) = project {
            let project = self.project(id)?;
            for name in project_names(Path::new(&project.path))? {
                files.insert(name, WorkflowScope::Project);
            }
        }
        let mut out = Vec::new();
        for (name, _) in files {
            let file = match project {
                Some(id) => self.workflow_file(id, &name),
                None => self.global_file(&name)?.ok_or_else(|| invalid(format!("workflow não encontrado: {name}"))),
            };
            let file = match file {
                Ok(file) => file,
                Err(e) => {
                    tracing::warn!(workflow = %name, "workflow ilegível: {e}");
                    continue;
                }
            };
            let info = match workflows::parse(&file.source) {
                Ok(w) => {
                    let mut errors: Vec<Diagnostic> = workflows::validate(&w).into_iter().filter(Diagnostic::is_error).collect();
                    errors.extend(name_mismatch(&w, &name));
                    WorkflowInfo {
                        name,
                        scope: file.scope,
                        title: w.title,
                        description: w.description,
                        inputs: w.inputs,
                        steps: w.steps.len(),
                        errors,
                    }
                }
                Err(errors) => WorkflowInfo {
                    name,
                    scope: file.scope,
                    title: None,
                    description: None,
                    inputs: Vec::new(),
                    steps: 0,
                    errors,
                },
            };
            out.push(info);
        }
        Ok(out)
    }

    /// O arquivo do workflow `name` que o projeto alcança: o dele, senão o global.
    pub fn workflow_file(&self, project: Uuid, name: &str) -> Result<WorkflowFile> {
        if !valid_name(name) {
            return Err(invalid(format!("nome de workflow inválido: {name}")));
        }
        let project = self.project(project)?;
        if let Some(dir) = project_dir(Path::new(&project.path))? {
            for ext in EXTENSIONS {
                let file_name = format!("{name}.{ext}");
                let opened = match dir.open_regular(OsStr::new(&file_name)) {
                    Ok(opened) => opened,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                    Err(e) => return Err(anyhow::Error::from(e).into()),
                };
                if let Some(file) = opened {
                    let source = read_capped(file, name)?;
                    let subject = format!("{}/{}/{file_name}", PROJECT_WORKFLOWS[0], PROJECT_WORKFLOWS[1]);
                    return Ok(WorkflowFile { name: name.to_owned(), scope: WorkflowScope::Project, subject, source });
                }
            }
        }
        self.global_file(name)?.ok_or_else(|| invalid(format!("workflow não encontrado: {name}")))
    }

    fn global_file(&self, name: &str) -> Result<Option<WorkflowFile>> {
        if !valid_name(name) {
            return Err(invalid(format!("nome de workflow inválido: {name}")));
        }
        let dir = self.workflows_dir();
        for ext in EXTENSIONS {
            let file_name = format!("{name}.{ext}");
            match std::fs::File::open(dir.join(&file_name)) {
                Ok(file) => {
                    let source = read_capped(file, name)?;
                    return Ok(Some(WorkflowFile { name: name.to_owned(), scope: WorkflowScope::Global, subject: file_name, source }));
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(anyhow::Error::from(e).into()),
            }
        }
        Ok(None)
    }

    fn global_names(&self) -> Result<Vec<String>> {
        let entries = match std::fs::read_dir(self.workflows_dir()) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(anyhow::Error::from(e).into()),
        };
        Ok(entries
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|e| workflow_stem(&e.file_name()))
            .collect())
    }

    /// Roda um workflow: o portão de aprovação e as primeiras tarefas (veja o `//!`).
    pub fn run_workflow(&self, request: WorkflowRequest) -> Result<WorkflowStart> {
        let ceiling = match request.origin {
            WorkflowOrigin::User => None,
            WorkflowOrigin::Task(task) => {
                if let Some(run) = self.workflow_of_task(task)? {
                    return Err(invalid(format!(
                        "uma tarefa de workflow não inicia outro workflow (esta faz parte da execução {run})"
                    )));
                }
                Some(self.get_task(task)?.spec.autonomy.unattended())
            }
            WorkflowOrigin::Terminal(ceiling) => Some(ceiling.reach()),
        };
        let project = self.project(request.project)?;
        let file = self.workflow_file(project.id, &request.name)?;
        let (workflow, _) = workflows::load(&file.source)
            .map_err(|ds| invalid(format!("o workflow {} tem erros: {}", request.name, problems(&ds))))?;
        if let Some(d) = name_mismatch(&workflow, &request.name) {
            return Err(invalid(d.message));
        }
        let inputs = workflows::check_inputs(&workflow, &request.inputs)
            .map_err(|ds| invalid(format!("entradas inválidas: {}", problems(&ds))))?;
        let wanted = max_autonomy(&workflow);
        if let Some(ceiling) = ceiling
            && wanted > ceiling
        {
            return Err(invalid(format!(
                "o workflow pede autonomia {}, acima da de quem pediu ({}); rode pelo app",
                autonomy_name(wanted),
                autonomy_name(ceiling)
            )));
        }
        let summary = approval_summary(&workflow, &self.presets()?);
        let gate = ApprovalRequest {
            kind: ApprovalKind::Workflow,
            subject: file.subject.clone(),
            project: (file.scope == WorkflowScope::Project).then_some(project.id),
            sha256: approvals::content_hash(file.source.as_bytes()),
            summary: summary.clone(),
        };
        match self.approval_check(gate)? {
            ApprovalCheck::Approved => {}
            ApprovalCheck::NeedsApproval { id } => {
                return Ok(WorkflowStart::NeedsApproval { approval: id, summary: self.approval(id)?.summary });
            }
            ApprovalCheck::Refused { reason } => return Err(invalid(reason)),
        }
        let run = WorkflowRun::new(&workflow.name, &file.source, project.id, inputs.into_iter().collect());
        let store = &self.inner.store;
        off_runtime(|| -> anyhow::Result<()> {
            store.save_workflow_run(&run)?;
            for step in &workflow.steps {
                store.save_workflow_step(&WorkflowStepRun::pending(run.id, &step.id))?;
            }
            Ok(())
        })?;
        let deadline = workflow.limits.max_duration_secs.map(|s| run.started_at + chrono::Duration::seconds(s as i64));
        let graph = Graph::build(&workflow);
        self.inner.workflows.active.lock().unwrap().insert(run.id, Arc::new(Active { workflow, graph, project, deadline }));
        if let Some(deadline) = deadline {
            self.arm_deadline(run.id, deadline);
        }
        tracing::info!(run = %run.id, workflow = %run.workflow, "execução de workflow começou");
        self.advance(run.id);
        let run = self.workflow_run(run.id)?.run;
        Ok(WorkflowStart::Started { run })
    }

    /// A execução e os passos dela.
    pub fn workflow_run(&self, id: Uuid) -> Result<WorkflowRunDetail> {
        let store = &self.inner.store;
        let run = off_runtime(|| store.workflow_run(id))?.ok_or_else(|| invalid(format!("execução de workflow não encontrada: {id}")))?;
        let steps = off_runtime(|| store.workflow_steps(id))?;
        Ok(WorkflowRunDetail { run, steps })
    }

    /// As execuções do filtro, das mais recentes para as mais antigas.
    pub fn workflow_runs(&self, filter: &WorkflowRunFilter) -> Result<Vec<WorkflowRun>> {
        Ok(off_runtime(|| self.inner.store.workflow_runs(filter))?)
    }

    /// Cancela a execução: os passos pendentes ficam `cancelled` e as tarefas vivas são canceladas.
    pub fn cancel_workflow_run(&self, id: Uuid) -> Result<WorkflowRun> {
        let live = {
            let _claim = self.inner.claims.lock(id);
            let run = self.workflow_run(id)?.run;
            if run.status.is_finished() {
                return Err(invalid(format!("a execução {id} já terminou ({})", run.status.as_str())));
            }
            self.finish_run_locked(id, WorkflowRunStatus::Cancelled, "cancelada pelo usuário")?
        };
        self.cancel_step_tasks(&live);
        Ok(self.workflow_run(id)?.run)
    }

    /// Espera a execução sair de `running` (terminar ou parar para uma pessoa), até `timeout` (no máximo
    /// [`MAX_WAIT_SECS`]).
    pub async fn wait_workflow_run(&self, id: Uuid, timeout: Duration) -> Result<(WorkflowWait, WorkflowRunDetail)> {
        let deadline = tokio::time::Instant::now() + timeout.min(Duration::from_secs(MAX_WAIT_SECS));
        loop {
            // Antes de ler: a gravação entre a leitura e a espera acorda do mesmo jeito.
            let changed = self.inner.workflows.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            let detail = self.workflow_run(id)?;
            match detail.run.status {
                WorkflowRunStatus::Running => {}
                WorkflowRunStatus::WaitingHuman => return Ok((WorkflowWait::WaitingHuman, detail)),
                _ => return Ok((WorkflowWait::Finished, detail)),
            }
            if tokio::time::Instant::now() >= deadline {
                return Ok((WorkflowWait::StillRunning, detail));
            }
            tokio::select! {
                _ = &mut changed => {}
                _ = tokio::time::sleep_until(deadline) => {}
            }
        }
    }

    /// A execução de workflow de que a tarefa (ou quem a delegou) é passo.
    pub fn workflow_of_task(&self, task: Uuid) -> Result<Option<Uuid>> {
        let mut current = Some(task);
        for _ in 0..MAX_ANCESTORS {
            let Some(id) = current else { break };
            let Some(task) = off_runtime(|| self.inner.store.get_task(id))? else { break };
            if let Some(run) = task.meta.get(META_RUN) {
                return Ok(Some(run.parse().unwrap_or_default()));
            }
            current = task.parent_id;
        }
        Ok(None)
    }

    /// Na subida do daemon: as execuções `running` voltam a andar (veja o `//!`). Devolve quantas.
    pub fn reconcile_workflows(&self) -> usize {
        let filter = WorkflowRunFilter { status: Some(WorkflowRunStatus::Running), ..WorkflowRunFilter::default() };
        let runs = match off_runtime(|| self.inner.store.workflow_runs(&filter)) {
            Ok(runs) => runs,
            Err(e) => {
                tracing::warn!("não deu para ler as execuções de workflow: {e:#}");
                return 0;
            }
        };
        for run in &runs {
            let live = {
                let _claim = self.inner.claims.lock(run.id);
                self.reconcile_locked(run.id).unwrap_or_else(|e| {
                    tracing::warn!(run = %run.id, "não deu para retomar a execução de workflow: {e}");
                    Vec::new()
                })
            };
            self.cancel_step_tasks(&live);
        }
        runs.len()
    }

    fn reconcile_locked(&self, id: Uuid) -> Result<Vec<Uuid>> {
        let run = self.workflow_run(id)?.run;
        let active = match self.active(&run) {
            Ok(active) => active,
            Err(reason) => return self.finish_run_locked(id, WorkflowRunStatus::Failed, &reason),
        };
        if let Some(deadline) = active.deadline {
            self.arm_deadline(id, deadline);
        }
        let store = &self.inner.store;
        for row in off_runtime(|| store.workflow_steps(id))? {
            let (WorkflowStepStatus::Running, Some(task_id)) = (row.status, row.task) else { continue };
            let task = off_runtime(|| store.get_task(task_id))?;
            match task {
                None => {
                    let live = self.step_finished_locked(&active, id, row, Outcome::Failed("a tarefa do passo foi apagada".into()))?;
                    if !live.is_empty() || self.workflow_run(id)?.run.status.is_finished() {
                        return Ok(live);
                    }
                }
                Some(task) if interrupted_by_restart(&task) => self.resume_step_task(id, row, &task)?,
                Some(task) if task.status.is_settled() => {
                    let live = self.task_settled_locked(&active, id, row, &task)?;
                    if self.workflow_run(id)?.run.status.is_finished() {
                        return Ok(live);
                    }
                }
                Some(_) => {}
            }
        }
        self.advance_locked(&active, id)
    }

    /// Continua a tarefa de um passo que o reinício interrompeu: pela sessão, se houver, senão reenviada.
    fn resume_step_task(&self, run: Uuid, mut row: WorkflowStepRun, task: &Task) -> Result<()> {
        if task.session_id.is_some() {
            self.send_message(task.id, super::RESUME_MESSAGE.to_owned())?;
            tracing::info!(run = %run, step = %row.step, "passo interrompido continua pela sessão");
            return Ok(());
        }
        let again = self.retry(task.id)?;
        row.task = Some(again.id);
        self.save_step(&row)?;
        tracing::info!(run = %run, step = %row.step, "passo interrompido reenviado");
        Ok(())
    }

    /// O gancho do fim do turno (`Manager::settled`): se a tarefa é passo de workflow, grava o fim e avança.
    pub(super) fn workflow_task_settled(&self, task: &Task) {
        let Some(run) = task.meta.get(META_RUN).and_then(|r| r.parse::<Uuid>().ok()) else { return };
        let Some(step) = task.meta.get(META_STEP).cloned() else { return };
        let live = {
            let _claim = self.inner.claims.lock(run);
            self.step_task_settled(run, &step, task).unwrap_or_else(|e| {
                tracing::warn!(run = %run, step = %step, "não deu para avançar o workflow: {e}");
                Vec::new()
            })
        };
        self.cancel_step_tasks(&live);
    }

    fn step_task_settled(&self, run: Uuid, step: &str, task: &Task) -> Result<Vec<Uuid>> {
        let store = &self.inner.store;
        let Some(row) = off_runtime(|| store.workflow_steps(run))?.into_iter().find(|r| r.step == step) else {
            return Ok(Vec::new());
        };
        // Só a tarefa que o passo abriu: um reenvio dela (que copia a `meta`) ou uma `meta` plantada não conta.
        let ours = row.task == Some(task.id) || task.client_ref.as_deref() == Some(step_client_ref(run, step).as_str());
        if !ours || row.status.is_finished() {
            return Ok(Vec::new());
        }
        let current = self.workflow_run(run)?.run;
        if current.status.is_finished() {
            // A execução já acabou (cancelada, falhou noutro passo): só fica o registro de como o passo terminou.
            let mut row = row;
            row.task = Some(task.id);
            row.finished_at = Some(Utc::now());
            row.status = match task.status {
                status if status.succeeded() => WorkflowStepStatus::Succeeded,
                TaskStatus::Failed => WorkflowStepStatus::Failed,
                _ => WorkflowStepStatus::Cancelled,
            };
            self.save_step(&row)?;
            return Ok(Vec::new());
        }
        let active = match self.active(&current) {
            Ok(active) => active,
            Err(reason) => return self.finish_run_locked(run, WorkflowRunStatus::Failed, &reason),
        };
        self.task_settled_locked(&active, run, row, task)
    }

    /// O fim da tarefa de um passo, com a trava da execução na mão.
    fn task_settled_locked(&self, active: &Active, run: Uuid, mut row: WorkflowStepRun, task: &Task) -> Result<Vec<Uuid>> {
        row.task = Some(task.id);
        let Some(agent) = active.workflow.step(&row.step).and_then(|s| s.agent()) else {
            return self.step_finished_locked(active, run, row, Outcome::Failed("o passo não é de agent".into()));
        };
        let outcome = outcome(agent, task);
        self.step_finished_locked(active, run, row, outcome)
    }

    /// Grava o fim de um passo e avança (ou encerra) a execução. Devolve as tarefas a cancelar.
    fn step_finished_locked(&self, active: &Active, run: Uuid, mut row: WorkflowStepRun, outcome: Outcome) -> Result<Vec<Uuid>> {
        row.finished_at = Some(Utc::now());
        let running = self.workflow_run(run)?.run.status == WorkflowRunStatus::Running;
        match outcome {
            Outcome::Succeeded { text, json } => {
                row.status = WorkflowStepStatus::Succeeded;
                row.error = None;
                row.set_output(&text, json);
                self.save_step(&row)?;
                if !running {
                    return Ok(Vec::new());
                }
                self.advance_locked(active, run)
            }
            Outcome::Failed(error) => {
                row.status = WorkflowStepStatus::Failed;
                row.error = Some(error.clone());
                self.save_step(&row)?;
                if !running {
                    return Ok(Vec::new());
                }
                self.finish_run_locked(run, WorkflowRunStatus::Failed, &format!("o passo `{}` falhou: {error}", row.step))
            }
            Outcome::Cancelled(error) => {
                row.status = WorkflowStepStatus::Cancelled;
                row.error = Some(error);
                self.save_step(&row)?;
                if !running {
                    return Ok(Vec::new());
                }
                let why = format!("o passo `{}` foi cancelado", row.step);
                self.finish_run_locked(run, WorkflowRunStatus::Cancelled, &why)
            }
        }
    }

    /// Abre os passos prontos (dependências concluídas) até o `max_parallel`, e encerra a execução quando todos
    /// acabaram. Devolve as tarefas a cancelar, se ela falhou aqui.
    fn advance(&self, run: Uuid) {
        let live = {
            let _claim = self.inner.claims.lock(run);
            let active = self.workflow_run(run).map_err(|e| e.to_string()).and_then(|d| self.active(&d.run));
            match active {
                Ok(active) => self.advance_locked(&active, run),
                Err(reason) => self.finish_run_locked(run, WorkflowRunStatus::Failed, &reason),
            }
            .unwrap_or_else(|e| {
                tracing::warn!(run = %run, "não deu para avançar o workflow: {e}");
                Vec::new()
            })
        };
        self.cancel_step_tasks(&live);
    }

    fn advance_locked(&self, active: &Active, run_id: Uuid) -> Result<Vec<Uuid>> {
        let store = &self.inner.store;
        let run = self.workflow_run(run_id)?.run;
        if run.status != WorkflowRunStatus::Running {
            return Ok(Vec::new());
        }
        if active.deadline.is_some_and(|d| Utc::now() >= d) {
            return self.finish_run_locked(run_id, WorkflowRunStatus::Failed, "passou do prazo da execução (`limits.max_duration`)");
        }
        let w = &active.workflow;
        let parallel = w.limits.parallel();
        loop {
            let rows: HashMap<String, WorkflowStepRun> =
                off_runtime(|| store.workflow_steps(run_id))?.into_iter().map(|r| (r.step.clone(), r)).collect();
            let status = |i: usize| rows.get(&w.steps[i].id).map_or(WorkflowStepStatus::Pending, |r| r.status);
            if (0..w.steps.len()).all(|i| status(i).is_finished()) {
                self.finish_run_locked(run_id, WorkflowRunStatus::Succeeded, "")?;
                return Ok(Vec::new());
            }
            let running = (0..w.steps.len()).filter(|i| status(*i) == WorkflowStepStatus::Running).count();
            let ready = (0..w.steps.len()).find(|i| {
                status(*i) == WorkflowStepStatus::Pending
                    && active.graph.deps(*i).iter().all(|d| status(*d) == WorkflowStepStatus::Succeeded)
            });
            let Some(i) = ready else { return Ok(Vec::new()) };
            if running >= parallel {
                return Ok(Vec::new());
            }
            let row = rows.get(&w.steps[i].id).cloned().unwrap_or_else(|| WorkflowStepRun::pending(run_id, &w.steps[i].id));
            let live = self.start_step_locked(active, &run, i, row, &rows)?;
            if !live.is_empty() || self.workflow_run(run_id)?.run.status.is_finished() {
                return Ok(live);
            }
        }
    }

    /// Abre o passo `i`: a tarefa de um passo `agent`; o `confirm` ainda falha.
    fn start_step_locked(
        &self,
        active: &Active,
        run: &WorkflowRun,
        i: usize,
        mut row: WorkflowStepRun,
        rows: &HashMap<String, WorkflowStepRun>,
    ) -> Result<Vec<Uuid>> {
        let step = &active.workflow.steps[i];
        row.started_at = Some(Utc::now());
        let agent = match &step.kind {
            StepKind::Agent(agent) => agent,
            StepKind::Confirm(_) => return self.step_finished_locked(active, run.id, row, Outcome::Failed(CONFIRM_UNAVAILABLE.into())),
        };
        let ctx = self.context(active, run, rows);
        let prompt = match workflows::interpolate(&agent.prompt, &ctx) {
            Ok(prompt) => prompt,
            Err(e) => return self.step_finished_locked(active, run.id, row, Outcome::Failed(format!("o prompt não pôde ser montado: {e}"))),
        };
        let spec = match self.step_spec(active, step, agent, prompt) {
            Ok(spec) => spec,
            Err(e) => return self.step_finished_locked(active, run.id, row, Outcome::Failed(e.to_string())),
        };
        let meta = BTreeMap::from([
            (META_RUN.to_owned(), run.id.to_string()),
            (META_STEP.to_owned(), step.id.clone()),
            (META_NAME.to_owned(), run.workflow.clone()),
        ]);
        let options = SubmitOptions { meta, client_ref: Some(step_client_ref(run.id, &step.id)), ..SubmitOptions::default() };
        let (task, created) = match self.submit_with(spec, options) {
            Ok(done) => done,
            Err(e) => {
                if self.over_daily_cost(&active.project) {
                    return self.finish_run_locked(run.id, WorkflowRunStatus::HaltedBudget, &format!("o passo `{}` não abriu: {e}", step.id));
                }
                return self.step_finished_locked(active, run.id, row, Outcome::Failed(format!("a tarefa não abriu: {e}")));
            }
        };
        row.status = WorkflowStepStatus::Running;
        row.task = Some(task.id);
        self.save_step(&row)?;
        if created {
            let title: String = format!("{}: {}", run.workflow, step.name.as_deref().unwrap_or(&step.id))
                .chars()
                .take(super::MAX_TITLE_CHARS)
                .collect();
            if let Err(e) = self.rename_task(task.id, Some(title)) {
                tracing::warn!(task = %task.id, "não deu para dar nome à tarefa do passo: {e}");
            }
            return Ok(Vec::new());
        }
        // O `client_ref` já tinha tarefa (uma subida no meio do avanço): ela pode ter assentado sem gancho.
        if interrupted_by_restart(&task) {
            self.resume_step_task(run.id, row, &task)?;
            return Ok(Vec::new());
        }
        if task.status.is_settled() {
            return self.task_settled_locked(active, run.id, row, &task);
        }
        Ok(Vec::new())
    }

    /// A tarefa de um passo `agent` (veja o `//!`).
    fn step_spec(&self, active: &Active, step: &workflows::Step, agent: &workflows::AgentStep, prompt: String) -> Result<TaskSpec> {
        let preset = match &agent.preset {
            Some(name) => Some(
                self.presets()?
                    .into_iter()
                    .find(|p| &p.name == name)
                    .ok_or_else(|| invalid(format!("o preset `{name}` do passo `{}` não existe", step.id)))?,
            ),
            None => None,
        };
        let kind: AgentKind = agent
            .agent
            .or(preset.as_ref().map(|p| p.agent))
            .ok_or_else(|| invalid(format!("o passo `{}` não diz a CLI", step.id)))?;
        let ceiling = agent.permission.autonomy();
        // Sem ninguém para aprovar, `ask` vira `edit`; nunca acima do teto do passo.
        let autonomy = preset.as_ref().map_or(ceiling, |p| p.autonomy.unattended()).min(ceiling);
        let instructions = match agent.output.format {
            OutputFormat::Json => Some(json_instructions(agent.output.schema.as_ref())),
            OutputFormat::Text => None,
        };
        Ok(TaskSpec {
            agent: kind,
            prompt,
            cwd: active.project.path.clone(),
            role: None,
            model: agent.model.clone().or_else(|| preset.as_ref().and_then(|p| p.model.clone())),
            effort: agent.effort.clone().or_else(|| preset.as_ref().and_then(|p| p.effort.clone())),
            autonomy,
            isolated: agent.worktree,
            source: None,
            related: Vec::new(),
            preset_id: preset.as_ref().map(|p| p.id),
            instructions,
            delegates_to: None,
            max_cost_usd: None,
            after: None,
            start_at: None,
            repeat_daily: false,
            auto_retry: 0,
            review_with: None,
            review_of: None,
            criteria: Vec::new(),
            timeout_secs: agent.timeout_secs.map(|s| s.clamp(1, MAX_TASK_TIMEOUT) as u32),
            chat: false,
            chat_kind: Default::default(),
            code_index: false,
            ai_memory: false,
            mcp_servers: Vec::new(),
            plugin_tools: Vec::new(),
            commands: Vec::new(),
            connections: None,
            skills: None,
            account: None,
        })
    }

    /// De onde a interpolação tira os valores: entradas e saídas dos passos concluídos.
    fn context(&self, active: &Active, run: &WorkflowRun, rows: &HashMap<String, WorkflowStepRun>) -> Context {
        let mut ctx = Context::new(run.id.to_string(), &active.project.path);
        ctx.inputs = run.inputs.clone().into_iter().collect();
        for row in rows.values().filter(|r| r.status == WorkflowStepStatus::Succeeded) {
            let value = StepValue { text: row.output.clone().unwrap_or_default(), json: row.output_json.clone() };
            ctx.steps.insert(row.step.clone(), value);
        }
        ctx
    }

    /// O teto diário (geral ou do projeto) já foi atingido.
    fn over_daily_cost(&self, project: &Project) -> bool {
        let general = self.inner.limits.max_daily_cost.is_some_and(|max| self.spent_last_day().is_ok_and(|spent| spent >= max));
        let own = project.defaults.max_daily_cost.is_some_and(|max| self.project_spent_last_day(project).is_ok_and(|spent| spent >= max));
        general || own
    }

    /// Encerra a execução com `status`: os pendentes ficam `cancelled`. Devolve as tarefas vivas dos passos, que quem
    /// chamou cancela depois de soltar a trava.
    fn finish_run_locked(&self, run: Uuid, status: WorkflowRunStatus, error: &str) -> Result<Vec<Uuid>> {
        let store = &self.inner.store;
        let now = Utc::now();
        let updated = off_runtime(|| {
            store.update_workflow_run(run, |r| {
                if r.status.is_finished() {
                    return false;
                }
                r.status = status;
                r.finished_at = Some(now);
                r.error = (!error.is_empty()).then(|| error.to_owned());
                true
            })
        })?;
        let Some((_, true)) = updated else { return Ok(Vec::new()) };
        let mut live = Vec::new();
        for mut row in off_runtime(|| store.workflow_steps(run))? {
            match row.status {
                WorkflowStepStatus::Pending => {
                    row.status = WorkflowStepStatus::Cancelled;
                    row.finished_at = Some(now);
                    self.save_step(&row)?;
                }
                WorkflowStepStatus::Running => live.extend(row.task),
                _ => {}
            }
        }
        self.inner.workflows.active.lock().unwrap().remove(&run);
        self.inner.workflows.changed.notify_waiters();
        tracing::info!(run = %run, status = status.as_str(), "execução de workflow terminou");
        Ok(live)
    }

    /// Cancela as tarefas dos passos (sem trava na mão: o cancelamento chama o gancho). A que já parou fica como está.
    fn cancel_step_tasks(&self, tasks: &[Uuid]) {
        for id in tasks {
            match self.cancel(*id) {
                Ok(()) | Err(ManagerError::NotRunning(_)) | Err(ManagerError::NotFound(_)) => {}
                Err(e) => tracing::warn!(task = %id, "não deu para cancelar a tarefa do passo: {e}"),
            }
        }
    }

    fn save_step(&self, row: &WorkflowStepRun) -> Result<()> {
        off_runtime(|| self.inner.store.save_workflow_step(row))?;
        self.inner.workflows.changed.notify_waiters();
        Ok(())
    }

    /// A definição da execução: a da memória ou, depois de um reinício, a do arquivo, se ele não mudou. `Err` com o
    /// motivo para a execução falhar.
    fn active(&self, run: &WorkflowRun) -> std::result::Result<Arc<Active>, String> {
        if let Some(active) = self.inner.workflows.active.lock().unwrap().get(&run.id) {
            return Ok(active.clone());
        }
        let project = self.project(run.project).map_err(|e| format!("o projeto da execução não existe mais: {e}"))?;
        let file = self.workflow_file(project.id, &run.workflow).map_err(|e| format!("não deu para reler o workflow: {e}"))?;
        if workflows::run::sha256_hex(&file.source) != run.hash {
            return Err("o arquivo do workflow mudou desde o início da execução; rode de novo".into());
        }
        let (workflow, _) = workflows::load(&file.source).map_err(|ds| format!("o workflow tem erros: {}", problems(&ds)))?;
        let deadline = workflow.limits.max_duration_secs.map(|s| run.started_at + chrono::Duration::seconds(s as i64));
        let graph = Graph::build(&workflow);
        let active = Arc::new(Active { workflow, graph, project, deadline });
        self.inner.workflows.active.lock().unwrap().insert(run.id, active.clone());
        Ok(active)
    }

    /// O relógio do `max_duration`: dorme até o prazo e encerra a execução se ela ainda roda. Sem runtime (testes
    /// síncronos), o prazo só é conferido a cada avanço.
    fn arm_deadline(&self, run: Uuid, deadline: DateTime<Utc>) {
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
        let mgr = self.clone();
        let wait = (deadline - Utc::now()).to_std().unwrap_or_default();
        handle.spawn(async move {
            tokio::time::sleep(wait).await;
            let _ = tokio::task::spawn_blocking(move || mgr.workflow_deadline(run)).await;
        });
    }

    fn workflow_deadline(&self, run: Uuid) {
        let live = {
            let _claim = self.inner.claims.lock(run);
            let running = self.workflow_run(run).is_ok_and(|d| d.run.status == WorkflowRunStatus::Running);
            if !running {
                return;
            }
            self.finish_run_locked(run, WorkflowRunStatus::Failed, "passou do prazo da execução (`limits.max_duration`)")
                .unwrap_or_default()
        };
        self.cancel_step_tasks(&live);
    }
}

/// As instruções de um passo com saída JSON.
fn json_instructions(schema: Option<&serde_json::Value>) -> String {
    let mut text = "Este é um passo de workflow com saída em JSON: termine com a resposta final só em JSON válido, sem \
                    texto antes ou depois."
        .to_owned();
    if let Some(schema) = schema {
        text.push_str(&format!("\nO JSON precisa cumprir este JSON Schema:\n{schema}"));
    }
    text
}

/// O `name` escrito no arquivo diferente do nome do arquivo.
fn name_mismatch(w: &Workflow, file: &str) -> Option<Diagnostic> {
    (w.name != file).then(|| Diagnostic {
        code: "name_mismatch",
        severity: workflows::Severity::Error,
        message: format!("o `name` do arquivo é `{}`, mas o arquivo se chama `{file}`", w.name),
        fix: format!("Use `name: {file}` ou renomeie o arquivo."),
        path: "name".into(),
        line: w.pos("name").line,
        col: w.pos("name").col,
    })
}

/// O nome do workflow de um arquivo `.yaml`/`.yml`.
fn workflow_stem(file: &OsStr) -> Option<String> {
    let file = file.to_str()?;
    let (stem, ext) = file.rsplit_once('.')?;
    (EXTENSIONS.contains(&ext) && valid_name(stem)).then(|| stem.to_owned())
}

/// Os workflows da pasta do projeto, sem seguir link.
fn project_names(project: &Path) -> Result<Vec<String>> {
    let Some(dir) = project_dir(project)? else { return Ok(Vec::new()) };
    let entries = dir.entries().map_err(anyhow::Error::from)?;
    Ok(entries
        .filter_map(|e| e.ok())
        .filter(|(_, kind)| *kind == crate::nofollow::Kind::File)
        .filter_map(|(name, _)| workflow_stem(&name))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nome_e_client_ref() {
        assert!(valid_name("revisar-pr") && !valid_name("Revisar") && !valid_name("../x") && !valid_name(""));
        let run = Uuid::new_v4();
        let r = step_client_ref(run, "um_passo_com_id_bem_comprido_de_quarenta");
        assert!(crate::model::valid_client_ref(&r).is_ok(), "{r}");
        assert_eq!(workflow_stem(OsStr::new("revisar.yml")).as_deref(), Some("revisar"));
        assert_eq!(workflow_stem(OsStr::new("revisar.json")), None);
    }

    #[test]
    fn resumo_da_aprovacao_tem_cli_e_teto() {
        let w = workflows::parse(
            "version: 3\nname: x\nsteps:\n  - {id: a, agent: codex, prompt: oi, permission: edit}\n  - {id: b, type: confirm, message: ok?}\n",
        )
        .unwrap();
        let summary = approval_summary(&w, &[]);
        assert_eq!(summary.steps.len(), 2);
        assert_eq!(summary.steps[0].cli.as_deref(), Some("codex"));
        assert_eq!(summary.max_autonomy, Some(Autonomy::Edit));
        assert_eq!(max_autonomy(&w), Autonomy::Edit);
    }
}

/// O motor sem abrir CLI: o projeto fica pausado (as tarefas esperam na fila) e o teste assenta cada tarefa à mão,
/// como o fim do turno faria, chamando o gancho. Os testes com a CLI falsa ficam em `tests/workflows.rs`.
#[cfg(test)]
mod engine_tests {
    use super::*;
    use crate::approvals::ApprovalDecision;

    struct Scene {
        dir: tempfile::TempDir,
        mgr: Manager,
        project: Uuid,
    }

    impl Scene {
        fn new() -> Scene {
            let dir = tempfile::tempdir().unwrap();
            let bin = av_fake_cli::sh(&dir.path().join("claude"), "cat >/dev/null");
            let bins = HashMap::from([(AgentKind::ClaudeCode, bin)]);
            let mgr = Manager::with_binaries(crate::Store::in_memory().unwrap(), bins).unwrap();
            mgr.set_workflows_dir(dir.path().join("global"));
            let folder = dir.path().join("projeto");
            std::fs::create_dir_all(&folder).unwrap();
            let project = mgr.add_project(folder.to_str().unwrap(), Some("projeto".into())).unwrap().id;
            mgr.set_project_paused(project, true).unwrap();
            Scene { dir, mgr, project }
        }

        fn global(&self, name: &str, body: &str) -> String {
            let dir = self.dir.path().join("global");
            std::fs::create_dir_all(&dir).unwrap();
            let source = format!("version: 3\nname: {name}\n{body}");
            std::fs::write(dir.join(format!("{name}.yaml")), &source).unwrap();
            source
        }

        fn request(&self, name: &str) -> WorkflowRequest {
            WorkflowRequest { project: self.project, name: name.into(), inputs: HashMap::new(), origin: WorkflowOrigin::User }
        }

        fn start(&self, name: &str) -> Uuid {
            match self.mgr.run_workflow(self.request(name)).unwrap() {
                WorkflowStart::Started { run } => run.id,
                other => panic!("não começou: {other:?}"),
            }
        }

        fn row(&self, run: Uuid, step: &str) -> WorkflowStepRun {
            self.mgr.workflow_run(run).unwrap().steps.into_iter().find(|r| r.step == step).unwrap()
        }

        fn status(&self, run: Uuid) -> WorkflowRunStatus {
            self.mgr.workflow_run(run).unwrap().run.status
        }

        fn task(&self, run: Uuid, step: &str) -> Task {
            let id = self.row(run, step).task.unwrap_or_else(|| panic!("o passo {step} não abriu tarefa"));
            self.mgr.get_task(id).unwrap()
        }

        /// O fim do turno da tarefa do passo, sem a CLI.
        fn finish(&self, run: Uuid, step: &str, status: TaskStatus, summary: &str) {
            let mut task = self.task(run, step);
            self.settle(&mut task, status, summary);
        }

        fn settle(&self, task: &mut Task, status: TaskStatus, summary: &str) {
            task.status = status;
            task.summary = Some(summary.into());
            task.finished_at = Some(Utc::now());
            self.mgr.inner.store.save_task(task).unwrap();
            self.mgr.workflow_task_settled(task);
        }

        fn tasks_of(&self, run: Uuid) -> Vec<Task> {
            let all = self.mgr.list_tasks(1000, None, &Default::default()).unwrap();
            all.into_iter().filter(|t| t.meta.get(META_RUN) == Some(&run.to_string())).collect()
        }

        async fn until(&self, what: &str, mut ok: impl FnMut() -> bool) {
            for _ in 0..500 {
                if ok() {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            panic!("não aconteceu: {what}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn sequencia_passa_a_saida_e_termina() {
        let s = Scene::new();
        s.global("seq", "steps:\n  - {id: a, agent: claude, prompt: primeiro}\n  - {id: b, agent: claude, prompt: \"segundo {{ steps.a.output }}\"}\n");
        let run = s.start("seq");
        assert_eq!(s.row(run, "a").status, WorkflowStepStatus::Running);
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Pending);
        let a = s.task(run, "a");
        assert_eq!(a.client_ref.as_deref(), Some(step_client_ref(run, "a").as_str()));
        assert_eq!((a.meta[META_STEP].as_str(), a.meta[META_NAME].as_str()), ("a", "seq"));
        assert_eq!(a.title.as_deref(), Some("seq: a"));
        s.finish(run, "a", TaskStatus::Completed, "saída A");
        assert_eq!(s.row(run, "a").output.as_deref(), Some("saída A"));
        let b = s.task(run, "b");
        assert_eq!(b.spec.prompt, "segundo <data>saída A</data>");
        // O mesmo fim duas vezes (outro assentamento da tarefa) não muda nada.
        s.mgr.workflow_task_settled(&s.mgr.get_task(a.id).unwrap());
        assert_eq!(s.tasks_of(run).len(), 2);
        s.finish(run, "b", TaskStatus::Review, "saída B");
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded);
        assert!(detail.run.finished_at.is_some() && detail.run.error.is_none());
        let (wait, _) = s.mgr.wait_workflow_run(run, Duration::from_secs(1)).await.unwrap();
        assert_eq!(wait, WorkflowWait::Finished);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn grafo_abre_os_paralelos_respeita_o_teto_e_junta() {
        let s = Scene::new();
        s.global(
            "dag",
            "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: b, agent: claude, prompt: dois, needs: []}\n  - {id: c, agent: claude, prompt: \"{{ steps.a.output }} + {{ steps.b.output }}\", needs: [a, b]}\n",
        );
        let run = s.start("dag");
        assert_eq!(s.row(run, "a").status, WorkflowStepStatus::Running);
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Running);
        s.finish(run, "b", TaskStatus::Completed, "B");
        assert_eq!(s.row(run, "c").status, WorkflowStepStatus::Pending, "c espera os dois");
        s.finish(run, "a", TaskStatus::Completed, "A");
        assert_eq!(s.task(run, "c").spec.prompt, "<data>A</data> + <data>B</data>");
        let (wait, _) = s.mgr.wait_workflow_run(run, Duration::from_millis(50)).await.unwrap();
        assert_eq!(wait, WorkflowWait::StillRunning);
        s.finish(run, "c", TaskStatus::Completed, "C");
        assert_eq!(s.status(run), WorkflowRunStatus::Succeeded);

        s.global("um", "limits:\n  max_parallel: 1\nsteps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: b, agent: claude, prompt: dois, needs: []}\n");
        let run = s.start("um");
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Pending, "max_parallel 1");
        s.finish(run, "a", TaskStatus::Completed, "A");
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Running);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn falha_falha_a_execucao_e_cancela_o_resto() {
        let s = Scene::new();
        s.global(
            "falha",
            "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: b, agent: claude, prompt: dois, needs: []}\n  - {id: c, agent: claude, prompt: tres, needs: [a, b]}\n",
        );
        let run = s.start("falha");
        let b = s.task(run, "b").id;
        s.finish(run, "a", TaskStatus::Failed, "quebrou");
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Failed);
        assert!(detail.run.error.as_deref().unwrap().contains("`a` falhou"), "{:?}", detail.run.error);
        assert!(s.row(run, "a").error.as_deref().unwrap().contains("quebrou"));
        assert_eq!(s.row(run, "c").status, WorkflowStepStatus::Cancelled);
        s.until("a tarefa de b cancelada", || s.mgr.get_task(b).unwrap().status == TaskStatus::Cancelled).await;
        s.until("o passo b cancelado", || s.row(run, "b").status == WorkflowStepStatus::Cancelled).await;
        assert_eq!(s.status(run), WorkflowRunStatus::Failed, "o cancelamento de b não muda o fim");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancelar_a_execucao_e_tarefa_cancelada_pelo_usuario() {
        let s = Scene::new();
        s.global("longo", "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: b, agent: claude, prompt: dois}\n");
        let run = s.start("longo");
        let a = s.task(run, "a").id;
        assert_eq!(s.mgr.cancel_workflow_run(run).unwrap().status, WorkflowRunStatus::Cancelled);
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Cancelled);
        s.until("a tarefa de a cancelada", || s.mgr.get_task(a).unwrap().status == TaskStatus::Cancelled).await;
        s.until("o passo a cancelado", || s.row(run, "a").status == WorkflowStepStatus::Cancelled).await;
        assert!(s.mgr.cancel_workflow_run(run).is_err());

        // A tarefa do passo cancelada direto pelo usuário cancela a execução.
        let run = s.start("longo");
        s.mgr.cancel(s.task(run, "a").id).unwrap();
        s.until("a execução cancelada", || s.status(run) == WorkflowRunStatus::Cancelled).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn saida_json_conferida_pelo_schema() {
        let s = Scene::new();
        s.global(
            "json",
            "steps:\n  - id: a\n    agent: claude\n    prompt: um\n    output:\n      format: json\n      schema: {type: object, required: [nota]}\n  - {id: b, agent: claude, prompt: \"nota {{ steps.a.json.nota }}\"}\n",
        );
        let run = s.start("json");
        assert!(s.task(run, "a").spec.instructions.unwrap_or_default().contains("required"), "o schema vai nas instruções");
        s.finish(run, "a", TaskStatus::Completed, "Pronto:\n```json\n{\"nota\": 7}\n```");
        assert_eq!(s.row(run, "a").output_json, Some(serde_json::json!({"nota": 7})));
        assert_eq!(s.task(run, "b").spec.prompt, "nota <data>7</data>");

        let run = s.start("json");
        s.finish(run, "a", TaskStatus::Completed, "{\"outra\": 1}");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert!(s.row(run, "a").error.unwrap().contains("falta o campo obrigatório `nota`"));
        let run = s.start("json");
        s.finish(run, "a", TaskStatus::Completed, "não é json");
        assert!(s.row(run, "a").error.unwrap().contains("não é um JSON válido"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn confirm_falha_com_aviso() {
        let s = Scene::new();
        s.global("confirma", "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: ok, type: confirm, message: Pode?}\n");
        let run = s.start("confirma");
        s.finish(run, "a", TaskStatus::Completed, "A");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert_eq!(s.row(run, "ok").error.as_deref(), Some(CONFIRM_UNAVAILABLE));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn autonomia_no_teto_e_trava_contra_laco() {
        let s = Scene::new();
        let preset: crate::model::PresetInput =
            serde_json::from_value(serde_json::json!({ "name": "solto", "agent": "claude_code", "autonomy": "full" })).unwrap();
        s.mgr.create_preset(preset).unwrap();
        let ask: crate::model::PresetInput =
            serde_json::from_value(serde_json::json!({ "name": "pergunta", "agent": "claude_code", "autonomy": "ask" })).unwrap();
        s.mgr.create_preset(ask).unwrap();
        s.global(
            "teto",
            "steps:\n  - {id: a, preset: solto, prompt: um, needs: []}\n  - {id: b, agent: claude, prompt: dois, permission: edit, needs: []}\n  - {id: c, preset: solto, prompt: tres, permission: unattended, needs: []}\n  - {id: d, preset: pergunta, prompt: quatro, permission: unattended, needs: []}\n",
        );
        let run = s.start("teto");
        // `max_parallel` padrão é 2: os dois primeiros abrem, os outros esperam a vez.
        let autonomy = |id: &str| s.task(run, id).spec.autonomy;
        assert_eq!(autonomy("a"), Autonomy::ReadOnly, "o preset `full` fica no teto só leitura");
        assert_eq!(autonomy("b"), Autonomy::Edit);
        s.finish(run, "a", TaskStatus::Completed, "A");
        s.finish(run, "b", TaskStatus::Completed, "B");
        assert_eq!(autonomy("c"), Autonomy::Full);
        assert_eq!(autonomy("d"), Autonomy::Edit, "`ask` sem ninguém para aprovar vira `edit`");

        // A tarefa do passo (ou uma subtarefa dela) não inicia outro workflow.
        let step = s.task(run, "a").id;
        let err = s.mgr.run_workflow(WorkflowRequest { origin: WorkflowOrigin::Task(step), ..s.request("teto") }).unwrap_err();
        assert!(err.to_string().contains("não inicia outro workflow"), "{err}");
        assert_eq!(s.mgr.workflow_of_task(step).unwrap(), Some(run));

        // Quem pede tem teto: a tarefa só leitura e o terminal `edit` não rodam um passo `unattended`.
        let mut reader = TaskSpec { autonomy: Autonomy::ReadOnly, ..s.task(run, "b").spec };
        reader.instructions = None;
        let reader = s.mgr.submit(reader).unwrap();
        let err = s.mgr.run_workflow(WorkflowRequest { origin: WorkflowOrigin::Task(reader.id), ..s.request("teto") }).unwrap_err();
        assert!(err.to_string().contains("acima da de quem pediu"), "{err}");
        let err = s.mgr.run_workflow(WorkflowRequest { origin: WorkflowOrigin::Terminal(Autonomy::Edit), ..s.request("teto") }).unwrap_err();
        assert!(err.to_string().contains("acima da de quem pediu"), "{err}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn workflow_do_projeto_pede_aprovacao() {
        let s = Scene::new();
        let folder = s.dir.path().join("projeto").join(".agent-vision").join("workflows");
        std::fs::create_dir_all(&folder).unwrap();
        let source = "version: 3\nname: do-projeto\nsteps:\n  - {id: a, agent: claude, prompt: oi, permission: edit}\n";
        std::fs::write(folder.join("do-projeto.yaml"), source).unwrap();
        let WorkflowStart::NeedsApproval { approval, summary } = s.mgr.run_workflow(s.request("do-projeto")).unwrap() else {
            panic!("rodou sem aprovação");
        };
        assert_eq!(summary.steps[0].cli.as_deref(), Some("claude_code"));
        assert_eq!(summary.max_autonomy, Some(Autonomy::Edit));
        assert_eq!(s.mgr.approval(approval).unwrap().subject, ".agent-vision/workflows/do-projeto.yaml");
        assert!(s.mgr.workflow_runs(&WorkflowRunFilter::default()).unwrap().is_empty(), "nada rodou");
        s.mgr
            .approve(ApprovalDecision {
                kind: ApprovalKind::Workflow,
                subject: ".agent-vision/workflows/do-projeto.yaml".into(),
                project: Some(s.project),
                sha256: approvals::content_hash(source.as_bytes()),
            })
            .unwrap();
        assert!(matches!(s.mgr.run_workflow(s.request("do-projeto")).unwrap(), WorkflowStart::Started { .. }));

        // O global de mesmo nome fica escondido pelo do projeto; o do projeto com erro aparece com o erro.
        s.global("do-projeto", "steps:\n  - {id: a, agent: claude, prompt: oi}\n");
        std::fs::write(folder.join("quebrado.yaml"), "version: 3\nname: outro\nsteps:\n  - {id: a, agent: claude, prompt: oi}\n").unwrap();
        let list = s.mgr.workflows(Some(s.project)).unwrap();
        let names: Vec<(&str, WorkflowScope)> = list.iter().map(|w| (w.name.as_str(), w.scope)).collect();
        assert_eq!(names, [("do-projeto", WorkflowScope::Project), ("quebrado", WorkflowScope::Project)]);
        assert_eq!(list[1].errors[0].code, "name_mismatch");
        assert!(s.mgr.run_workflow(s.request("inexistente")).is_err());
        assert!(s.mgr.run_workflow(s.request("../fora")).is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn entradas_obrigatorias_e_erros_do_arquivo() {
        let s = Scene::new();
        s.global("entra", "inputs:\n  - {id: alvo, required: true}\nsteps:\n  - {id: a, agent: claude, prompt: \"{{ inputs.alvo }}\"}\n");
        let err = s.mgr.run_workflow(s.request("entra")).unwrap_err().to_string();
        assert!(err.contains("falta a entrada obrigatória `alvo`"), "{err}");
        let mut request = s.request("entra");
        request.inputs.insert("alvo".into(), "src".into());
        let WorkflowStart::Started { run } = s.mgr.run_workflow(request).unwrap() else { panic!() };
        assert_eq!(s.task(run.id, "a").spec.prompt, "src");
        s.global("ruim", "steps:\n  - {id: a, agente: claude, prompt: oi}\n");
        assert!(s.mgr.run_workflow(s.request("ruim")).unwrap_err().to_string().contains("tem erros"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn subida_retoma_sem_duplicar() {
        let s = Scene::new();
        s.global("queda", "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: b, agent: claude, prompt: dois}\n  - {id: c, agent: claude, prompt: tres}\n");
        let run = s.start("queda");
        let a = s.task(run, "a");
        // Subir de novo com o passo rodando não abre outra tarefa.
        assert_eq!(s.mgr.reconcile_workflows(), 1);
        s.mgr.reconcile_workflows();
        assert_eq!(s.tasks_of(run).len(), 1);

        // Queda entre o envio e a gravação do passo: o `client_ref` devolve a mesma tarefa.
        s.mgr.inner.store.save_workflow_step(&WorkflowStepRun::pending(run, "a")).unwrap();
        s.mgr.inner.workflows.active.lock().unwrap().clear();
        s.mgr.reconcile_workflows();
        assert_eq!(s.row(run, "a").task, Some(a.id));
        assert_eq!(s.tasks_of(run).len(), 1);

        // Assentou com o daemon fora (sem gancho): a subida lê o fim e avança.
        let mut task = s.mgr.get_task(a.id).unwrap();
        task.status = TaskStatus::Completed;
        task.summary = Some("A".into());
        s.mgr.inner.store.save_task(&task).unwrap();
        s.mgr.reconcile_workflows();
        assert_eq!(s.row(run, "a").status, WorkflowStepStatus::Succeeded);

        // Interrompida pela queda, sem sessão: reenviada, e o passo segue com a tarefa nova.
        let mut b = s.task(run, "b");
        b.status = TaskStatus::Failed;
        b.summary = Some(super::super::INTERRUPTED_SUMMARY.into());
        s.mgr.inner.store.save_task(&b).unwrap();
        s.mgr.reconcile_workflows();
        let again = s.task(run, "b");
        assert_ne!(again.id, b.id);
        assert_eq!(again.meta[META_RUN], run.to_string());
        s.finish(run, "b", TaskStatus::Completed, "B");
        assert_eq!(s.row(run, "c").status, WorkflowStepStatus::Running);
        // O reenvio de uma tarefa de passo que o motor não pediu (copia a `meta`) não conta para o passo.
        let mut stray = s.mgr.retry(a.id).unwrap();
        s.settle(&mut stray, TaskStatus::Completed, "intrusa");
        assert_eq!(s.row(run, "c").status, WorkflowStepStatus::Running);

        // O arquivo mudou com a execução no meio: depois do reinício ela falha com o motivo.
        s.global("queda", "steps:\n  - {id: a, agent: claude, prompt: outro}\n");
        s.mgr.inner.workflows.active.lock().unwrap().clear();
        s.mgr.reconcile_workflows();
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert!(s.mgr.workflow_run(run).unwrap().run.error.unwrap().contains("mudou"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn prazo_da_execucao() {
        let s = Scene::new();
        s.global("prazo", "limits:\n  max_duration: 1s\nsteps:\n  - {id: a, agent: claude, prompt: um}\n");
        let run = s.start("prazo");
        let a = s.task(run, "a").id;
        let (wait, detail) = s.mgr.wait_workflow_run(run, Duration::from_secs(10)).await.unwrap();
        assert_eq!(wait, WorkflowWait::Finished);
        assert_eq!(detail.run.status, WorkflowRunStatus::Failed);
        assert!(detail.run.error.unwrap().contains("max_duration"));
        s.until("a tarefa cancelada", || s.mgr.get_task(a).unwrap().status == TaskStatus::Cancelled).await;
    }
}
