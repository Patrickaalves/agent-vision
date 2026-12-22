//! Execução dos workflows no `Manager` (ADR 0049; tipos e regras puras em `crate::workflows`, gravação em
//! `store/workflows.rs`).
//!
//! - **Onde ficam os arquivos:** `<projeto>/.agent-vision/workflows/<nome>.yaml` (lido por `nofollow`, conteúdo não
//!   confiável) e `<dados>/workflows/<nome>.yaml` (global, do próprio usuário). O do projeto vale mais. O `name` do
//!   arquivo é o nome dele, sem a extensão.
//! - **Portão** ([`Manager::run_workflow`]): lê, valida, confere as entradas e pergunta à aprovação por conteúdo
//!   (`approval_check`) com o resumo; sem aprovação devolve [`WorkflowStart::NeedsApproval`] e nada roda. Quem pede
//!   de dentro de uma tarefa não roda workflow se ela (ou quem a delegou) já é passo de workflow (`meta`
//!   `workflow.run`): é a trava contra laço. Quem pede de uma tarefa ou do terminal não roda workflow com passo acima
//!   da própria autonomia. **Quem está isolado não sai do isolamento:** pedida por uma tarefa isolada no ai-jail (ou
//!   por quem a delegou), a execução fica `isolated` (a retomada herda), todo passo `agent` nasce com
//!   `Isolation::AiJail` mesmo que o preset não peça, e o workflow com passo `http`, `command`
//!   ou `dify` (rodam no daemon) é recusado.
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
//! - **Falha** de um passo falha a execução (`on_error: fail`, o padrão): os pendentes ficam `cancelled` e as tarefas
//!   vivas são canceladas. Cancelar a execução faz o mesmo. Passou do `limits.max_duration`, idem. (`halted_budget`
//!   só aparece em execuções antigas: os tetos de custo saíram.)
//! - **Controle de fluxo** (etapa 4b; as regras puras em `workflows::flow`): o `when` é avaliado quando o passo fica
//!   pronto (falso: `skipped`); quem depende de um passo pulado ou que falhou sem `defaults` é pulado, salvo um `when`
//!   que fala dele; `on_error: continue` deixa o passo `failed` e segue, `default` entrega os `defaults` como saídas;
//!   a execução que segue com falhas termina `succeeded` com o erro «concluída com falhas». O `retry` abre a próxima
//!   tentativa (`client_ref` com `:<n>`, contada em `attempt`) depois da espera, por um relógio, só para a falha
//!   transitória ou o prazo vencido (`Task.failure`). O `for_each` abre uma linha por item (`passo[i]`, a mesma chave
//!   em `workflow.step`) até o `parallel` e dentro do `max_parallel`; a lista acima de `max_items` falha antes de
//!   abrir tarefa; o resultado é a lista `outputs.result`. O `reduce` roda no avanço, sem tarefa.
//! - **Passo `dify`** (ADR 0051): o core não tem rede, então o passo roda pela porta [`WorkflowSteps`], que o daemon
//!   entrega ao `Manager` ([`Manager::set_workflow_steps`]). Pronto, o passo monta as entradas, fica `running` sem
//!   tarefa e pede ao daemon ([`WorkflowSteps::start`], que não bloqueia); o fim volta por
//!   [`Manager::workflow_step_finished`], com a trava da execução, e só vale para a linha que ainda espera (mesma
//!   rodada). Com `app_version`, outra versão falha o passo; sem ele, a versão diferente da última execução bem
//!   sucedida do mesmo passo fica como aviso no `error` do passo concluído. A execução que acaba (cancelada, falha,
//!   prazo) cancela o passo e avisa o daemon ([`WorkflowSteps::cancel`]); a subida falha o passo que o reinício
//!   interrompeu (a chamada ao Dify não é repetida às cegas).
//! - **Passos `http` e `command`** (regras em `workflows/calls.rs`): pela mesma porta [`WorkflowSteps`], como o
//!   `dify`; o core monta o pedido (`workflows::call`) e o daemon executa, com os segredos do cofre só lá. Ocupam
//!   vaga do `max_parallel`. A subida roda de novo a chamada interrompida que só lê e falha a que pode ter escrito.
//! - **`{{ memory.brief }}`** (ADR 0052): o core não abre a CLI do ai-memory, então o resumo vem do provedor
//!   [`WorkflowMemory`], que o daemon entrega ao `Manager` ([`Manager::set_workflow_memory`]) e chama
//!   `memory_briefing` com a pasta do projeto, uma vez por execução. Sem provedor ou sem ai-memory, a referência
//!   vira texto vazio e a execução ganha um aviso no `error` (que a tela mostra como aviso quando ela não falhou);
//!   o resumo entra entre `<data>` e `</data>`, como dado não confiável, com teto de tamanho.
//! - **Confirmação** (passo `confirm`): abre uma pendência (`pending_create_for_workflow`, kind `question`, autora a
//!   execução) com Aprovar, Refazer e Rejeitar, cada uma com o efeito, a recomendação (Aprovar) e a saída do passo
//!   revisado (`reviews`) entre `<data>` e `</data>`. A execução fica `waiting_human` enquanto houver confirmação
//!   aberta, e o relógio do `max_duration` para (`WorkflowRun::pause`); os outros ramos do grafo seguem. A resposta
//!   chega pelo gancho [`Manager::workflow_pending_answered`], chamado pela entrega das pendências
//!   (`manager/pending.rs`) no lugar da mensagem à tarefa: Aprovar grava o passo e avança; Refazer volta o passo
//!   revisado e os que já acabaram depois dele a `pending`, na rodada seguinte (`round`, que muda o `client_ref`),
//!   com o comentário da pessoa no prompt (`feedback`), e a confirmação pergunta de novo, agora sem Refazer (uma vez
//!   só); Rejeitar falha a execução conforme `on_reject`. A pessoa cancelar a pendência cancela a execução; a
//!   execução terminar (cancelada, falha, prazo) cancela a pendência aberta.
//! - **Retomada** ([`Manager::resume_workflow_run`]): uma execução nova, pelo mesmo portão e com as mesmas entradas,
//!   que reaproveita os passos `succeeded` cuja saída confere com o hash e cujas dependências também foram
//!   reaproveitadas (`resumed_from` nas duas). Se o arquivo mudou desde a execução, recusa.
//! - **Subida** ([`Manager::reconcile_workflows`]): as execuções `running` e `waiting_human` voltam a andar pelo
//!   estado gravado. A tarefa de passo que o reinício interrompeu continua pela sessão (ou é reenviada); a que
//!   assentou com o daemon fora é lida agora; o passo que nunca abriu abre agora, pelo mesmo `client_ref`; a
//!   confirmação respondida ou cancelada com o gancho fora do ar é aplicada agora. A definição de uma execução fica
//!   em memória; depois de um reinício é relida do arquivo, e se o arquivo mudou a execução falha.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

mod calls;

use super::{Manager, ManagerError, Result, SubmitOptions};
use crate::approvals::{self, ApprovalCheck, ApprovalKind, ApprovalRequest, ApprovalStep, ApprovalSummary};
use crate::levels::{ModelLevel, ModelLevels};
use crate::model::{Autonomy, Isolation, Preset, Project, Task, TaskSpec, TaskStatus};
use crate::pending::{Pending, PendingInput, PendingOptionInput, PendingState};
use crate::store::off_runtime;
use crate::store::WorkflowRunFilter;
use crate::workflows::flow::{self, Condition};
use crate::workflows::{
    self, Context, Diagnostic, Graph, Input, ItemError, OnError, OnReject, OutputFormat, Permission, StepKind, StepValue, Workflow,
    WorkflowRun, WorkflowRunStatus, WorkflowStepRun, WorkflowStepStatus,
};

/// Chaves de `meta` que o daemon grava nas tarefas dos passos.
pub const META_RUN: &str = "workflow.run";
pub const META_STEP: &str = "workflow.step";
pub const META_NAME: &str = "workflow.name";
/// A pasta dos workflows de um projeto, a partir da raiz dele.
pub const PROJECT_WORKFLOWS: [&str; 2] = [".agent-vision", "workflows"];
/// Um passo que roda fora do core, no daemon (hoje o `dify`, que fala com a rede).
#[derive(Debug, Clone, PartialEq)]
pub struct ExternalStep {
    pub run: Uuid,
    /// O id do passo.
    pub step: String,
    /// A rodada da linha (muda com um Refazer): o fim de uma rodada velha é ignorado.
    pub round: u32,
    pub request: ExternalRequest,
}

/// O que o daemon executa.
#[derive(Debug, Clone, PartialEq)]
pub enum ExternalRequest {
    /// Rodar o app do Dify com as entradas já montadas, até o prazo.
    Dify { app: String, inputs: serde_json::Map<String, serde_json::Value>, timeout_secs: u64 },
    /// Uma chamada HTTP (`workflows::call`), com os segredos ainda como marca.
    Http(workflows::call::HttpCall),
    /// Um programa com argv literal, sem shell, com os segredos do `env` ainda como marca.
    Command(workflows::call::CommandCall),
}

/// O fim de um passo externo, como o daemon o entrega.
#[derive(Debug, Clone, PartialEq)]
pub enum ExternalResult {
    /// O app terminou bem: as saídas dele, a versão publicada que rodou (`workflow_id`) e o id da execução no Dify.
    Dify { outputs: serde_json::Map<String, serde_json::Value>, version: Option<String>, run_id: Option<String> },
    /// A resposta do `http`, já sem os valores dos segredos.
    Http(workflows::call::HttpReply),
    /// O fim do `command`, já sem os valores dos segredos.
    Command(workflows::call::CommandReply),
    /// Falhou, com o motivo (sem segredo).
    Failed(String),
}

/// A porta dos passos que rodam no daemon. O core chama com a trava da execução na mão: **nenhum método bloqueia nem
/// chama o `Manager` de volta na mesma pilha**; o fim chega depois por [`Manager::workflow_step_finished`].
pub trait WorkflowSteps: Send + Sync {
    /// Começa o passo.
    fn start(&self, step: ExternalStep);
    /// A execução acabou: o que ainda roda dela pode parar (o fim que chegar depois é ignorado).
    fn cancel(&self, run: Uuid);
}

/// O provedor do resumo da memória (`{{ memory.brief }}`): o core não abre processo nem rede. `Ok` com o resumo do
/// projeto em `project_dir`; `Err` com o motivo de não ter (a referência fica vazia e a execução ganha um aviso,
/// nunca falha).
pub type WorkflowMemory = dyn Fn(&Path) -> std::result::Result<String, String> + Send + Sync;

/// O maior prazo de `workflow_wait`.
pub const MAX_WAIT_SECS: u64 = 50;
/// As opções da confirmação, nesta ordem (Refazer só quando há passo revisado que ainda não foi refeito).
pub const CONFIRM_APPROVE: &str = "Aprovar";
pub const CONFIRM_REDO: &str = "Refazer";
pub const CONFIRM_REJECT: &str = "Rejeitar";
/// O maior trecho da saída revisada que vai no contexto da pendência, em caracteres.
const MAX_REVIEW_CHARS: usize = 3_000;
/// A maior mensagem da confirmação no contexto da pendência, em caracteres.
const MAX_CONFIRM_MESSAGE: usize = 2_000;
/// Extensões aceitas, na ordem de procura.
pub(super) const EXTENSIONS: [&str; 2] = ["yaml", "yml"];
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
    /// Quem roda os passos externos (o daemon); sem ela, o passo `dify` falha dizendo isso.
    steps: std::sync::RwLock<Option<Arc<dyn WorkflowSteps>>>,
    /// Quem fornece o resumo do ai-memory (`{{ memory.brief }}`); sem ele, a referência fica vazia com aviso.
    memory: std::sync::RwLock<Option<Arc<WorkflowMemory>>>,
}

impl Default for State {
    fn default() -> Self {
        State {
            active: Mutex::default(),
            dir: std::sync::RwLock::new(std::env::temp_dir().join(format!("agent-vision-workflows-{}", Uuid::new_v4()))),
            changed: tokio::sync::Notify::new(),
            steps: std::sync::RwLock::new(None),
            memory: std::sync::RwLock::new(None),
        }
    }
}

/// Uma execução em andamento: o workflow lido e o que não muda enquanto ela roda.
pub(super) struct Active {
    pub(super) workflow: Workflow,
    graph: Graph,
    pub(super) project: Project,
    /// Se algum texto do workflow cita `{{ memory.brief }}`: só então o resumo é buscado no provedor.
    uses_memory: bool,
    /// O resumo do projeto (`{{ memory.brief }}`), buscado uma vez por execução; `Err` com o motivo de não ter.
    memory: OnceLock<std::result::Result<String, String>>,
}

impl Active {
    fn new(workflow: Workflow, graph: Graph, project: Project) -> Self {
        let uses_memory = uses_memory_brief(&workflow);
        Active { workflow, graph, project, uses_memory, memory: OnceLock::new() }
    }

    /// O prazo da execução (`limits.max_duration`), sem o tempo parado esperando uma pessoa.
    fn deadline(&self, run: &WorkflowRun) -> Option<DateTime<Utc>> {
        run.deadline(self.workflow.limits.max_duration_secs)
    }
}

/// Se um texto com referências cita `{{ memory.brief }}`.
fn text_uses_memory(source: &str) -> bool {
    workflows::Template::parse(source)
        .is_ok_and(|template| template.exprs().any(|e| matches!(e.reference, workflows::interp::Ref::MemoryBrief)))
}

/// Se uma condição cita `{{ memory.brief }}` (sem as chaves).
fn condition_uses_memory(source: &str) -> bool {
    Condition::parse(source).is_ok_and(|condition| {
        condition.refs().iter().any(|(_, reference)| matches!(reference, workflows::interp::Ref::MemoryBrief))
    })
}

/// Se algum texto do workflow cita `{{ memory.brief }}`: só então o provedor é chamado.
fn uses_memory_brief(w: &Workflow) -> bool {
    w.steps.iter().any(|step| {
        step.when.as_deref().is_some_and(condition_uses_memory)
            || match &step.kind {
                StepKind::Agent(agent) => {
                    text_uses_memory(&agent.prompt) || step.for_each.as_ref().is_some_and(|each| text_uses_memory(&each.from))
                }
                StepKind::Confirm(confirm) => text_uses_memory(&confirm.message),
                StepKind::Reduce(reduce) => {
                    reduce.template.as_deref().is_some_and(text_uses_memory)
                        || reduce.from.iter().any(|source| text_uses_memory(source))
                        || reduce.filter.as_deref().is_some_and(condition_uses_memory)
                }
                StepKind::Dify(dify) => dify.inputs.iter().any(|(_, value)| value.as_str().is_some_and(text_uses_memory)),
                StepKind::Http(http) => {
                    text_uses_memory(&http.url)
                        || http.headers.values().any(|value| text_uses_memory(value))
                        || match &http.body {
                            Some(workflows::HttpBody::Text(text)) => text_uses_memory(text),
                            Some(workflows::HttpBody::Json(value)) => json_uses_memory(value),
                            None => false,
                        }
                }
                StepKind::Command(command) => {
                    command.run.iter().any(|arg| text_uses_memory(arg)) || command.env.values().any(|value| text_uses_memory(value))
                }
            }
    })
}

/// Se algum texto dentro do corpo JSON de um `http` cita `{{ memory.brief }}`.
fn json_uses_memory(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::String(text) => text_uses_memory(text),
        serde_json::Value::Array(items) => items.iter().any(json_uses_memory),
        serde_json::Value::Object(map) => map.values().any(json_uses_memory),
        _ => false,
    }
}

/// De onde veio um workflow.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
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
    /// Os programas que o workflow declara em `requires` (ADR 0060). Os das skills dos passos saem da conferência.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub requires: Vec<crate::requirements::ProgramNeed>,
    /// As skills que os passos mandam carregar, sem repetir.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
    /// Os passos com a CLI e a autonomia de cada um (o mesmo resumo da aprovação), para a pessoa ver antes de rodar.
    /// Falta no arquivo com erros de leitura.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<ApprovalSummary>,
}

/// Quem pede a execução.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkflowOrigin {
    /// O usuário, pelo app ou pela rota do token mestre.
    User,
    /// Uma tarefa, pelo MCP: a trava contra laço e o teto da autonomia dela valem.
    Task(Uuid),
    /// A pessoa, pelo painel do plano de que `Uuid` é a coordenadora: sem teto, como o pedido dela, e a execução fica
    /// ligada ao plano. Plano isolado continua isolado.
    Plan(Uuid),
    /// A pessoa confirmou o pedido que a conversa `Uuid` fez acima da própria autonomia (o cartão «Rodar workflow»): sem
    /// teto, como o pedido dela, e a execução fica ligada à conversa (isolada, se ela for).
    Confirmed(Uuid),
    /// Uma sessão do terminal, com o teto de autonomia dela no projeto.
    Terminal(Autonomy),
    /// Um gatilho de entrada `on: dify` (ADR 0051), com o teto `max_permission` dele: passo acima recusa o disparo.
    Trigger(Autonomy),
    /// Um agendamento do app (ADR 0034), que a pessoa configurou com o conteúdo confirmado: sem teto além do
    /// `permission` de cada passo, como o pedido dela.
    Schedule(Uuid),
    /// O gatilho de um bot (ADR 0058), que a pessoa configurou com o conteúdo confirmado. Sem ninguém olhando e com um
    /// evento de fora no começo, nenhum passo passa de [`BOT_CEILING`].
    Bot(Uuid),
}

/// O teto da autonomia dos passos de uma execução disparada por um bot: o mesmo das tarefas que ele abre por evento.
pub const BOT_CEILING: Autonomy = Autonomy::Edit;

impl WorkflowOrigin {
    /// Como a execução guarda quem pediu.
    fn recorded(self) -> workflows::WorkflowRunOrigin {
        match self {
            WorkflowOrigin::User | WorkflowOrigin::Plan(_) | WorkflowOrigin::Confirmed(_) => workflows::WorkflowRunOrigin::User,
            WorkflowOrigin::Task(_) => workflows::WorkflowRunOrigin::Task,
            WorkflowOrigin::Terminal(_) => workflows::WorkflowRunOrigin::Terminal,
            WorkflowOrigin::Trigger(_) => workflows::WorkflowRunOrigin::Trigger,
            WorkflowOrigin::Schedule(_) => workflows::WorkflowRunOrigin::Schedule,
            WorkflowOrigin::Bot(_) => workflows::WorkflowRunOrigin::Bot,
        }
    }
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

/// Nome de workflow: minúsculas, dígitos e hífen, até 64, começando por letra ou dígito.
pub fn valid_name(name: &str) -> bool {
    let b = name.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

pub(super) fn invalid(message: impl Into<String>) -> ManagerError {
    ManagerError::Invalid(message.into())
}

/// Os erros de um texto numa mensagem só (os três primeiros).
pub(super) fn problems(diagnostics: &[Diagnostic]) -> String {
    let errors: Vec<String> = diagnostics.iter().filter(|d| d.is_error()).take(3).map(ToString::to_string).collect();
    let more = diagnostics.iter().filter(|d| d.is_error()).count().saturating_sub(3);
    let mut text = errors.join("; ");
    if more > 0 {
        text.push_str(&format!(" (e mais {more})"));
    }
    text
}

/// Lê um arquivo aberto com o teto de tamanho do parser.
pub(super) fn read_capped(mut file: impl Read, name: &str) -> Result<String> {
    let mut bytes = Vec::new();
    file.by_ref().take(workflows::MAX_FILE_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(anyhow::Error::from)?;
    if bytes.len() > workflows::MAX_FILE_BYTES {
        return Err(invalid(format!("o workflow {name} passa de {} KiB", workflows::MAX_FILE_BYTES / 1024)));
    }
    String::from_utf8(bytes).map_err(|_| invalid(format!("o workflow {name} não é texto UTF-8")))
}

/// A pasta de workflows do projeto, sem seguir link. `None` se ela não existe.
pub(super) fn project_dir(project: &Path) -> Result<Option<crate::nofollow::Dir>> {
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
pub(super) fn approval_summary(w: &Workflow, presets: &[Preset], levels: &ModelLevels) -> ApprovalSummary {
    let steps = w
        .steps
        .iter()
        .map(|step| {
            let (cli, autonomy) = match &step.kind {
                StepKind::Agent(a) => {
                    let agent = a.agent.or_else(|| {
                        a.preset.as_ref().and_then(|name| presets.iter().find(|p| &p.name == name)).map(|p| p.agent)
                    });
                    let cli = match &a.level {
                        // A configuração pode mudar depois: o resumo diz o nível e quem o atende hoje.
                        Some(level) => Some(match level.parse() {
                            Ok(parsed) => format!("{level} ({})", levels.get(parsed).agent.as_str()),
                            Err(_) => level.clone(),
                        }),
                        None => agent.map(|k| k.as_str().to_owned()),
                    };
                    (cli, Some(a.permission.autonomy()))
                }
                StepKind::Http(h) => (None, Some(h.permission.autonomy())),
                StepKind::Command(c) => (None, Some(c.permission.autonomy())),
                StepKind::Dify(_) => (Some("dify".to_owned()), None),
                StepKind::Confirm(_) | StepKind::Reduce(_) => (None, None),
            };
            ApprovalStep { name: step.name.clone().unwrap_or_else(|| step.id.clone()), cli, autonomy }
        })
        .collect();
    // Os destinos fora da máquina: os apps do Dify que os passos chamam.
    let mut writes: Vec<String> = w.steps.iter().filter_map(|s| s.dify()).map(|d| format!("app do Dify {}", d.app)).collect();
    let title = w.title.clone().unwrap_or_else(|| w.name.clone());
    let (calls, secrets) = workflows::call::approval_effects(w);
    writes.extend(calls);
    ApprovalSummary { title, steps, writes, secrets, ..ApprovalSummary::default() }.normalized()
}

/// A maior autonomia que os passos do workflow pedem.
pub(super) fn max_autonomy(w: &Workflow) -> Autonomy {
    w.steps.iter().filter_map(|s| s.permission()).map(Permission::autonomy).max().unwrap_or(Autonomy::ReadOnly)
}

/// Por que um bot não roda um workflow que pede `wanted`.
pub(super) fn bot_ceiling_text(wanted: Autonomy) -> String {
    format!(
        "o workflow pede autonomia {}, e um disparo de bot vai só até {}: baixe o `permission` dos passos ou rode pelo app",
        autonomy_name(wanted),
        autonomy_name(BOT_CEILING)
    )
}

/// O fim de um passo.
enum Outcome {
    Succeeded { text: String, json: Option<serde_json::Value>, outputs: Option<serde_json::Value> },
    Failed(String),
    Cancelled(String),
    /// Não rodou: condição falsa ou dependência que não terminou bem.
    Skipped(String),
}

/// O que o avanço fez com um passo pronto.
enum Ready {
    /// Esperando vaga (`max_parallel` ou `parallel` do laço).
    Waiting,
    /// Algo mudou; as tarefas a cancelar, se a execução acabou.
    Done(Vec<Uuid>),
}

/// O `client_ref` da tarefa de um passo (ou item `passo[i]`, escrito `passo.i`) na tentativa `attempt`.
pub fn step_client_ref(run: Uuid, key: &str, attempt: u32) -> String {
    let key = key.replace('[', ".").replace(']', "");
    if attempt == 0 { format!("workflow:{run}:{key}") } else { format!("workflow:{run}:{key}:{attempt}") }
}

/// O `client_ref` da tarefa de uma linha: o do passo na rodada (`:r<n>`, depois de um Refazer) e na tentativa dela.
fn row_client_ref(run: Uuid, row: &WorkflowStepRun) -> String {
    let key = if row.round == 0 { row.step.clone() } else { format!("{}:r{}", row.step, row.round) };
    step_client_ref(run, &key, row.attempt)
}

/// O texto como dado de fora: entre `<data>` e `</data>`, com o fechamento de dentro neutralizado pela mesma
/// interpolação dos prompts.
fn data_block(text: &str) -> String {
    let mut ctx = Context::new(String::new(), PathBuf::new());
    ctx.steps.insert("dado".into(), StepValue { text: text.to_owned(), ..StepValue::default() });
    workflows::interpolate("{{ steps.dado.output }}", &ctx).unwrap_or_else(|_| "<data></data>".into())
}

/// O fim do prompt do passo refeito a pedido da pessoa; o comentário dela vai como dado.
fn redo_note(feedback: &str) -> String {
    let mut note = "\n\nA pessoa revisou a saída anterior deste passo e pediu para refazê-lo.".to_owned();
    match feedback.trim() {
        "" => note.push_str(" Ela não deixou comentário."),
        text => note.push_str(&format!(" O comentário dela:\n{}", data_block(text))),
    }
    note
}

/// Corta o texto em `max` caracteres; diz se cortou.
fn cut_chars(text: &str, max: usize) -> (String, bool) {
    let mut chars = text.chars();
    let shown: String = chars.by_ref().take(max).collect();
    (shown, chars.next().is_some())
}

/// A pendência da confirmação: a mensagem, a saída revisada como dado e as opções com o efeito de cada uma.
fn confirm_input(
    w: &Workflow,
    run: &WorkflowRun,
    step: &workflows::Step,
    confirm: &workflows::ConfirmStep,
    message: &str,
    reviewed: Option<&WorkflowStepRun>,
    round: u32,
) -> PendingInput {
    let name = step.name.as_deref().unwrap_or(&step.id);
    let title = format!("{}: {name}", w.title.as_deref().unwrap_or(&w.name));
    let (message, cut) = cut_chars(message.trim(), MAX_CONFIRM_MESSAGE);
    let mut context = format!(
        "{message}{}\n\nA execução {} do workflow `{}` espera a sua decisão no passo `{}`.",
        if cut { "…" } else { "" },
        short_id(run.id),
        w.name,
        step.id
    );
    let reviews = confirm.reviews.as_deref().zip(reviewed);
    if let Some((id, row)) = reviews {
        let room = crate::pending::MAX_CONTEXT.saturating_sub(context.chars().count() + 200).min(MAX_REVIEW_CHARS);
        let (shown, cut) = cut_chars(row.output.as_deref().unwrap_or_default(), room);
        context.push_str(&format!("\n\nSaída do passo `{id}`, para revisar:\n{}", data_block(&shown)));
        if cut {
            context.push_str("\n(saída cortada; a inteira está na execução)");
        }
        if row.feedback.is_some() {
            context.push_str("\nEsta saída já é a refeita com o seu comentário.");
        }
    }
    let option = |label: &str, detail: String, recommended: bool| PendingOptionInput { label: label.into(), detail: Some(detail), recommended };
    let mut options = vec![option(CONFIRM_APPROVE, "A execução segue para os próximos passos.".into(), true)];
    if let Some((id, row)) = reviews
        && row.feedback.is_none()
    {
        options.push(option(
            CONFIRM_REDO,
            format!("O passo `{id}` roda de novo uma vez, com o seu comentário (escreva no texto da resposta) no prompt; depois esta confirmação volta."),
            false,
        ));
    }
    let reject = match confirm.on_reject {
        OnReject::Fail => "A execução falha e os passos que faltam são cancelados.",
    };
    options.push(option(CONFIRM_REJECT, reject.into(), false));
    let reason = if reviews.is_some() {
        "O passo revisado terminou sem erro; aprove se a saída atende ao pedido."
    } else {
        "Os passos anteriores terminaram sem erro; aprove se a execução pode seguir."
    };
    PendingInput {
        title,
        context,
        options,
        recommendation_reason: Some(reason.into()),
        allow_other: Some(false),
        dedupe_key: Some(format!("workflow:{}:{}:{round}", run.id, step.id)),
        ..PendingInput::default()
    }
}

/// O que a pessoa decidiu numa confirmação.
enum Verdict {
    Approve(Option<String>),
    Redo(String),
    Reject(Option<String>),
}

/// A decisão pela opção escolhida (o rótulo gravado na pendência) e o comentário que a acompanha.
fn verdict(pending: &Pending) -> std::result::Result<Verdict, String> {
    let answer = pending.answer.as_ref().ok_or("a pendência não tem resposta")?;
    let comment = answer.text.clone().filter(|t| !t.trim().is_empty());
    let label = answer.option.as_deref().and_then(|letter| pending.option(letter)).map(|o| o.label.as_str());
    match label {
        Some(CONFIRM_APPROVE) => Ok(Verdict::Approve(comment)),
        Some(CONFIRM_REDO) => Ok(Verdict::Redo(comment.unwrap_or_default())),
        Some(CONFIRM_REJECT) => Ok(Verdict::Reject(comment)),
        _ => Err("a resposta não é uma das opções da confirmação".into()),
    }
}

/// Os passos da execução anterior que a retomada reaproveita: `succeeded`, com a saída conferida pelo hash e com todas
/// as dependências também reaproveitadas.
fn reusable(w: &Workflow, graph: &Graph, previous: &WorkflowRunDetail) -> HashMap<String, WorkflowStepRun> {
    let old: HashMap<&str, &WorkflowStepRun> = previous.steps.iter().map(|r| (r.step.as_str(), r)).collect();
    let mut kept = vec![false; w.steps.len()];
    let mut out = HashMap::new();
    for wave in graph.waves() {
        for &i in wave {
            let step = &w.steps[i];
            let Some(row) = old.get(step.id.as_str()) else { continue };
            if row.status == WorkflowStepStatus::Succeeded && row.output_intact() && graph.deps(i).iter().all(|d| kept[*d]) {
                kept[i] = true;
                out.insert(step.id.clone(), (*row).clone());
            }
        }
    }
    out
}

/// A chave de um item do laço.
fn item_key(step: &str, k: usize) -> String {
    format!("{step}[{k}]")
}

/// O passo e, num item, a posição: `doc[3]` → (`doc`, 3).
fn split_key(key: &str) -> (&str, Option<usize>) {
    match key.split_once('[') {
        Some((id, rest)) => (id, rest.trim_end_matches(']').parse().ok()),
        None => (key, None),
    }
}

/// A causa da falha de uma tarefa, para o `retry`.
fn retry_cause(task: &Task) -> Option<workflows::RetryCause> {
    match task.failure? {
        crate::model::FailureKind::RateLimit | crate::model::FailureKind::Network => Some(workflows::RetryCause::Transient),
        crate::model::FailureKind::Timeout => Some(workflows::RetryCause::Timeout),
        _ => None,
    }
}

/// O estado de cada passo, como `failed()`, `succeeded()` e `skipped()` o veem.
fn states(w: &Workflow, rows: &HashMap<String, WorkflowStepRun>) -> HashMap<String, flow::StepState> {
    w.steps
        .iter()
        .map(|s| {
            let state = match rows.get(&s.id).map(|r| r.status) {
                Some(WorkflowStepStatus::Succeeded) => flow::StepState::Succeeded,
                Some(WorkflowStepStatus::Failed) => flow::StepState::Failed,
                Some(WorkflowStepStatus::Skipped) => flow::StepState::Skipped,
                _ => flow::StepState::Other,
            };
            (s.id.clone(), state)
        })
        .collect()
}

/// A lista de um laço, com o teto de `max_items` conferido antes de abrir qualquer tarefa.
fn loop_items(each: &workflows::ForEach, ctx: &Context) -> std::result::Result<Vec<serde_json::Value>, String> {
    let reference = flow::single_ref(&each.from)?;
    let value = ctx.value(&reference).map_err(|e| format!("a lista do `for_each` não tem valor: {e}"))?;
    let list = flow::items(&value).map_err(|e| format!("a lista do `for_each` {e}"))?;
    let max = each.max_items.unwrap_or(workflows::MAX_FOR_EACH_ITEMS as i64).max(0) as usize;
    if list.len() > max {
        return Err(format!("a lista do `for_each` tem {} itens, acima de `max_items` ({max}); nada abriu", list.len()));
    }
    Ok(list)
}

/// O resultado de um item do laço: as saídas tipadas, o JSON ou o texto.
fn item_result(row: &WorkflowStepRun) -> serde_json::Value {
    row.outputs
        .clone()
        .or_else(|| row.output_json.clone())
        .unwrap_or_else(|| serde_json::Value::String(row.output.clone().unwrap_or_default()))
}

/// Roda o passo `reduce`: resolve o `from` e aplica a operação.
fn run_reduce(step: &workflows::Step, reduce: &workflows::ReduceStep, mut ctx: Context) -> Outcome {
    let mut values = Vec::new();
    for text in &reduce.from {
        let value = flow::single_ref(text).and_then(|r| ctx.value(&r));
        match value {
            Ok(value) => values.push(value),
            Err(e) => return Outcome::Failed(format!("`from` sem valor ({text}): {e}")),
        }
    }
    let value = match flow::reduce(reduce, values, &mut ctx) {
        Ok(value) => value,
        Err(e) => return Outcome::Failed(format!("o `reduce` falhou: {e}")),
    };
    let mut outputs = match flow::read_outputs(&step.outputs, &workflows::interp::text_of(&value), Some(&value).filter(|v| !v.is_string())) {
        Ok(outputs) => outputs,
        Err(e) => return Outcome::Failed(format!("saída inválida: {e}")),
    };
    outputs.entry("result").or_insert_with(|| value.clone());
    let json = (!value.is_string()).then(|| value.clone());
    Outcome::Succeeded { text: workflows::interp::text_of(&value), json, outputs: Some(serde_json::Value::Object(outputs)) }
}

/// Lê a resposta de uma tarefa que terminou bem, conforme o `output` e as `outputs` do passo.
fn read_output(step: &workflows::Step, agent: &workflows::AgentStep, task: &Task) -> Outcome {
    let full = task.summary.clone().unwrap_or_default();
    let mut text = full.clone();
    if let Some(max) = agent.output.max_chars {
        let max = max as usize;
        if text.chars().count() > max {
            text = text.chars().take(max).collect();
        }
    }
    let json = match agent.output.format {
        OutputFormat::Text => None,
        OutputFormat::Json => {
            let Some(json) = workflows::schema::extract_json(&full) else {
                return Outcome::Failed("a saída do passo não é um JSON válido".into());
            };
            if let Some(schema) = &agent.output.schema
                && let Err(problem) = workflows::schema::check(schema, &json)
            {
                return Outcome::Failed(format!("a saída do passo não cumpre o schema: {problem}"));
            }
            Some(json)
        }
    };
    let outputs = if step.outputs.is_empty() {
        None
    } else {
        match flow::read_outputs(&step.outputs, &full, json.as_ref()) {
            Ok(outputs) => Some(serde_json::Value::Object(outputs)),
            Err(e) => return Outcome::Failed(format!("saída inválida: {e}")),
        }
    };
    Outcome::Succeeded { text, json, outputs }
}

/// O fim da tarefa de um passo.
fn outcome(step: &workflows::Step, agent: &workflows::AgentStep, task: &Task) -> Outcome {
    match task.status {
        status if status.succeeded() => read_output(step, agent, task),
        TaskStatus::Cancelled => Outcome::Cancelled(format!("a tarefa {} do passo foi cancelada", short_id(task.id))),
        _ => {
            let why = task.summary.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("sem resumo");
            let why: String = why.chars().take(500).collect();
            Outcome::Failed(format!("a tarefa {} do passo falhou: {why}", short_id(task.id)))
        }
    }
}

/// As entradas do passo `dify`: o texto com referências é montado; a referência sozinha entra com o tipo do valor;
/// número e booleano entram como estão.
fn dify_inputs(dify: &workflows::DifyStep, ctx: &Context) -> std::result::Result<serde_json::Map<String, serde_json::Value>, String> {
    let mut out = serde_json::Map::new();
    for (name, value) in &dify.inputs {
        let value = match value {
            serde_json::Value::String(text) => match flow::single_ref(text) {
                Ok(reference) => ctx.value(&reference).map_err(|e| format!("entrada `{name}`: {e}"))?,
                Err(_) => serde_json::Value::String(workflows::interpolate(text, ctx).map_err(|e| format!("entrada `{name}`: {e}"))?),
            },
            other => other.clone(),
        };
        out.insert(name.clone(), value);
    }
    Ok(out)
}

/// O fim do passo `dify` pelo resultado do daemon: confere a versão exigida, guarda `{ outputs, app_version, dify_run }`
/// e lê as saídas declaradas de `outputs.<campo>`. Devolve também o aviso de app republicado (sem `app_version`, a
/// versão difere da `previous`, a da última execução bem sucedida do passo).
fn dify_outcome(step: &workflows::Step, dify: &workflows::DifyStep, result: ExternalResult, previous: Option<&str>) -> (Outcome, Option<String>) {
    let (outputs, version, run_id) = match result {
        ExternalResult::Failed(error) => return (Outcome::Failed(error), None),
        ExternalResult::Dify { outputs, version, run_id } => (outputs, version, run_id),
        ExternalResult::Http(_) | ExternalResult::Command(_) => {
            return (Outcome::Failed("o daemon devolveu a resposta de outro tipo de passo".into()), None);
        }
    };
    if let Some(wanted) = &dify.app_version {
        match &version {
            None => {
                let error = format!("o Dify não informou a versão publicada do app {}, e o passo exige `app_version: {wanted}`", dify.app);
                return (Outcome::Failed(error), None);
            }
            Some(ran) if ran != wanted => {
                let error = format!("o app {} do Dify mudou de versão: o passo exige `{wanted}` e rodou `{ran}`", dify.app);
                return (Outcome::Failed(error), None);
            }
            Some(_) => {}
        }
    }
    let note = match (&dify.app_version, previous, &version) {
        (None, Some(before), Some(now)) if before != now => Some(format!(
            "aviso: o app {} do Dify foi republicado desde a última execução (versão `{before}` → `{now}`); para exigir uma versão, escreva `app_version: {now}`",
            dify.app
        )),
        _ => None,
    };
    let text = serde_json::Value::Object(outputs.clone()).to_string();
    let json = serde_json::json!({ "outputs": outputs, "app_version": version, "dify_run": run_id });
    let typed = if step.outputs.is_empty() {
        None
    } else {
        let decls: Vec<workflows::OutputDecl> =
            step.outputs.iter().map(|d| workflows::OutputDecl { from: Some(workflows::dify_output_path(d)), ..d.clone() }).collect();
        match flow::read_outputs(&decls, &text, Some(&json)) {
            Ok(typed) => Some(serde_json::Value::Object(typed)),
            Err(e) => return (Outcome::Failed(format!("saída inválida do app {}: {e}", dify.app)), None),
        }
    };
    (Outcome::Succeeded { text, json: Some(json), outputs: typed }, note)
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

    /// Liga quem roda os passos externos (o daemon, para o passo `dify`).
    pub fn set_workflow_steps(&self, steps: Arc<dyn WorkflowSteps>) {
        *self.inner.workflows.steps.write().unwrap() = Some(steps);
    }

    fn workflow_steps(&self) -> Option<Arc<dyn WorkflowSteps>> {
        self.inner.workflows.steps.read().unwrap().clone()
    }

    /// Liga quem fornece o resumo do ai-memory (`{{ memory.brief }}`): o daemon chama a CLI com a pasta do projeto.
    pub fn set_workflow_memory(&self, provider: Arc<WorkflowMemory>) {
        *self.inner.workflows.memory.write().unwrap() = Some(provider);
    }

    fn workflow_memory(&self) -> Option<Arc<WorkflowMemory>> {
        self.inner.workflows.memory.read().unwrap().clone()
    }

    /// O resumo da memória do projeto, buscado uma vez por execução quando algum texto o cita. Sem provedor ou com
    /// falha, a execução ganha um aviso no `error` e o texto fica vazio; nunca falha.
    fn memory_brief<'a>(&self, active: &'a Active, run: &WorkflowRun) -> &'a std::result::Result<String, String> {
        active.memory.get_or_init(|| {
            let result = match self.workflow_memory() {
                Some(provider) => provider(Path::new(&active.project.path)),
                None => Err("o ai-memory não está disponível".to_owned()),
            };
            let result = result.map(|text| workflows::interp::cap(text, workflows::interp::MAX_MEMORY_BRIEF_BYTES));
            if let Err(reason) = &result {
                let warning = format!("aviso: {{{{ memory.brief }}}} ficou vazio: {reason}");
                tracing::warn!(run = %run.id, "{warning}");
                if let Err(e) = self.add_run_warning(run.id, &warning) {
                    tracing::warn!(run = %run.id, "não deu para gravar o aviso do resumo na execução: {e}");
                }
            }
            result
        })
    }

    /// Acrescenta um aviso ao `error` da execução sem mudar o status (a tela o mostra como aviso quando ela não
    /// falhou). O mesmo aviso não se repete.
    fn add_run_warning(&self, run: Uuid, warning: &str) -> Result<()> {
        let warning = warning.to_owned();
        off_runtime(|| {
            self.inner.store.update_workflow_run(run, |r| {
                if r.status.is_finished() {
                    return;
                }
                let current = r.error.as_deref().unwrap_or("");
                if current.contains(&warning) {
                    return;
                }
                r.error = Some(if current.is_empty() { warning.clone() } else { format!("{current}; {warning}") });
            })
        })?;
        self.inner.workflows.changed.notify_waiters();
        Ok(())
    }

    /// O fim de um passo externo (veja o `//!`): grava, aplica o `on_error` e avança. Um fim que não serve mais (a
    /// execução acabou, o passo já terminou ou é de outra rodada) é ignorado.
    pub fn workflow_step_finished(&self, run: Uuid, step: &str, round: u32, result: ExternalResult) {
        let live = {
            let _claim = self.inner.claims.lock(run);
            self.external_finished_locked(run, step, round, result).unwrap_or_else(|e| {
                tracing::warn!(run = %run, step = %step, "não deu para gravar o fim do passo: {e}");
                Vec::new()
            })
        };
        self.cancel_step_tasks(&live);
    }

    fn external_finished_locked(&self, run_id: Uuid, key: &str, round: u32, result: ExternalResult) -> Result<Vec<Uuid>> {
        let run = self.workflow_run(run_id)?.run;
        if run.status.is_finished() {
            return Ok(Vec::new());
        }
        let Some(row) = self.rows(run_id)?.remove(key) else { return Ok(Vec::new()) };
        if row.status != WorkflowStepStatus::Running || row.round != round || row.task.is_some() || row.pending.is_some() {
            return Ok(Vec::new());
        }
        let active = match self.active(&run) {
            Ok(active) => active,
            Err(reason) => return self.finish_run_locked(run_id, WorkflowRunStatus::Failed, &reason),
        };
        let Some(step) = active.workflow.step(key) else { return Ok(Vec::new()) };
        if step.is_call() {
            return self.call_finished_locked(&active, run_id, step, row, result);
        }
        let Some(dify) = step.dify() else { return Ok(Vec::new()) };
        let previous = if dify.app_version.is_none() { self.last_dify_version(&run, key) } else { None };
        let (outcome, note) = dify_outcome(step, dify, result, previous.as_deref());
        let live = self.record_locked(&active, run_id, row, outcome)?;
        if let Some(note) = note
            && let Some(mut row) = self.rows(run_id)?.remove(key)
        {
            tracing::warn!(run = %run_id, step = %key, "{note}");
            row.error = Some(note);
            self.save_step(&row)?;
        }
        if !live.is_empty() || self.workflow_run(run_id)?.run.status.is_finished() {
            return Ok(live);
        }
        self.advance_locked(&active, run_id)
    }

    /// A versão do app com que o passo `key` terminou bem na execução anterior mais recente do mesmo workflow no projeto.
    fn last_dify_version(&self, run: &WorkflowRun, key: &str) -> Option<String> {
        let filter = WorkflowRunFilter { project: Some(run.project), limit: Some(20), ..WorkflowRunFilter::default() };
        let runs = off_runtime(|| self.inner.store.workflow_runs(&filter)).ok()?;
        for previous in runs.iter().filter(|r| r.id != run.id && r.workflow == run.workflow) {
            let Ok(steps) = off_runtime(|| self.inner.store.workflow_steps(previous.id)) else { continue };
            let version = steps
                .iter()
                .find(|r| r.step == key && r.status == WorkflowStepStatus::Succeeded)
                .and_then(|r| r.output_json.as_ref()?.get("app_version")?.as_str().map(str::to_owned));
            if version.is_some() {
                return version;
            }
        }
        None
    }

    /// Os workflows que o projeto alcança (os dele e os globais; o do projeto esconde o global de mesmo nome), em
    /// ordem de nome. Sem projeto, só os globais.
    pub fn workflows(&self, project: Option<Uuid>) -> Result<Vec<WorkflowInfo>> {
        let (presets, levels) = (self.presets()?, self.model_levels()?);
        Ok(self
            .workflow_files(project)?
            .into_iter()
            .map(|file| {
                let mut info = info_of(file.name, file.scope, &file.source);
                info.summary = workflows::parse(&file.source).ok().map(|w| approval_summary(&w, &presets, &levels));
                info
            })
            .collect())
    }

    /// Os segredos do cofre que os workflows citam (passos `http` e `command`), cada um com os workflows que o citam
    /// (`projeto/nome` ou só o nome, no global). Para o panorama do cofre; o arquivo que não lê fica de fora.
    pub fn workflow_secret_uses(&self) -> Result<BTreeMap<String, Vec<String>>> {
        let mut uses: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut scan = |files: Vec<WorkflowFile>, prefix: Option<&str>| {
            for file in files {
                let Ok(w) = workflows::parse(&file.source) else { continue };
                let label = match prefix {
                    Some(project) if file.scope == WorkflowScope::Project => format!("{project}/{}", file.name),
                    Some(_) => continue,
                    None => file.name.clone(),
                };
                for name in w.steps.iter().flat_map(workflows::call::secret_names) {
                    let users = uses.entry(name).or_default();
                    if !users.contains(&label) {
                        users.push(label.clone());
                    }
                }
            }
        };
        scan(self.workflow_files(None)?, None);
        for project in self.projects()? {
            match self.workflow_files(Some(project.id)) {
                Ok(files) => scan(files, Some(&project.name)),
                Err(e) => tracing::debug!(project = %project.id, "workflows do projeto ilegíveis: {e}"),
            }
        }
        Ok(uses)
    }

    /// Os arquivos de [`Manager::workflows`], na mesma ordem; o ilegível fica de fora (com aviso no log).
    pub fn workflow_files(&self, project: Option<Uuid>) -> Result<Vec<WorkflowFile>> {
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
            out.push(file);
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

    pub(super) fn global_file(&self, name: &str) -> Result<Option<WorkflowFile>> {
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
        self.start_run(request, None, None, &[])
    }

    /// [`Manager::run_workflow`] com anexos: nomes devolvidos por [`Manager::save_pending_attachment`]. A execução os
    /// guarda na pasta dela, e o primeiro passo `agent` os recebe junto com o prompt.
    pub fn run_workflow_with(&self, request: WorkflowRequest, attachments: &[String]) -> Result<WorkflowStart> {
        self.start_run(request, None, None, attachments)
    }

    /// [`Manager::run_workflow`] pelo gatilho de um bot: `trigger_ref` fica na execução, e o mesmo evento não abre outra.
    pub(super) fn run_bot_workflow(&self, request: WorkflowRequest, trigger_ref: String) -> Result<WorkflowStart> {
        self.start_run(request, None, Some(trigger_ref), &[])
    }

    /// Retoma uma execução que acabou sem sucesso (veja o `//!`): uma execução nova, pelo mesmo portão de aprovação e
    /// com as mesmas entradas, que reaproveita os passos concluídos cuja saída confere. Recusa a execução que ainda
    /// roda ou que terminou bem, e o workflow cujo arquivo mudou desde ela.
    pub fn resume_workflow_run(&self, id: Uuid, origin: WorkflowOrigin) -> Result<WorkflowStart> {
        let previous = self.workflow_run(id)?;
        let status = previous.run.status;
        if !status.is_finished() {
            return Err(invalid(format!("a execução {id} ainda não terminou ({}); cancele antes de retomar", status.as_str())));
        }
        if status == WorkflowRunStatus::Succeeded && previous.run.error.is_none() {
            return Err(invalid(format!("a execução {id} terminou bem; não há o que retomar")));
        }
        let request = WorkflowRequest {
            project: previous.run.project,
            name: previous.run.workflow.clone(),
            inputs: previous.run.inputs.clone().into_iter().collect(),
            origin,
        };
        // A retomada leva os anexos da execução anterior, copiados.
        let attachments = self.stage_copies(&self.resolve_attachments(previous.run.id, &previous.run.attachments)?)?;
        self.start_run(request, Some(&previous), None, &attachments)
    }

    /// O portão e o começo de uma execução; com `previous`, a retomada dela.
    fn start_run(
        &self,
        request: WorkflowRequest,
        previous: Option<&WorkflowRunDetail>,
        trigger_ref: Option<String>,
        attachments: &[String],
    ) -> Result<WorkflowStart> {
        self.check_pending_attachments(attachments)?;
        let ceiling = match request.origin {
            WorkflowOrigin::User | WorkflowOrigin::Schedule(_) | WorkflowOrigin::Plan(_) | WorkflowOrigin::Confirmed(_) => None,
            WorkflowOrigin::Task(task) => {
                if let Some(run) = self.workflow_of_task(task)? {
                    return Err(invalid(format!(
                        "uma tarefa de workflow não inicia outro workflow (esta faz parte da execução {run})"
                    )));
                }
                Some(self.get_task(task)?.spec.autonomy.unattended())
            }
            WorkflowOrigin::Terminal(ceiling) => Some(ceiling.reach()),
            WorkflowOrigin::Trigger(ceiling) => Some(ceiling),
            WorkflowOrigin::Bot(_) => Some(BOT_CEILING),
        };
        // Quem está isolado não sai do isolamento por um workflow: a execução herda (também na retomada).
        let isolated = match request.origin {
            WorkflowOrigin::Task(task) | WorkflowOrigin::Plan(task) | WorkflowOrigin::Confirmed(task) => self.task_isolated(task)?,
            _ => false,
        } || previous.is_some_and(|p| p.run.isolated);
        let project = self.project(request.project)?;
        let file = self.workflow_file(project.id, &request.name)?;
        if let Some(previous) = previous
            && workflows::run::sha256_hex(&file.source) != previous.run.hash
        {
            return Err(invalid(format!(
                "o arquivo do workflow {} mudou desde a execução {}; rode de novo em vez de retomar",
                request.name, previous.run.id
            )));
        }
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
            if matches!(request.origin, WorkflowOrigin::Bot(_)) {
                return Err(invalid(bot_ceiling_text(wanted)));
            }
            if matches!(request.origin, WorkflowOrigin::Trigger(_)) {
                return Err(invalid(format!(
                    "o workflow pede autonomia {}, acima do `max_permission` do gatilho ({})",
                    autonomy_name(wanted),
                    autonomy_name(ceiling)
                )));
            }
            return Err(invalid(format!(
                "o workflow pede autonomia {}, acima da de quem pediu ({}); rode pelo app",
                autonomy_name(wanted),
                autonomy_name(ceiling)
            )));
        }
        if isolated && let Some(step) = workflow.steps.iter().find(|s| s.runs_in_daemon()) {
            return Err(invalid(format!(
                "quem está isolado (ai-jail) não roda workflow com passo `http`, `command` ou `dify` (`{}`): ele rodaria fora do isolamento",
                step.id
            )));
        }
        // Antes de abrir o primeiro passo: uma skill que falta no último faria perder o trabalho dos outros.
        for step in &workflow.steps {
            if let Some(agent) = step.agent() {
                self.check_required_skills(&agent.skills)?;
            }
        }
        let summary = approval_summary(&workflow, &self.presets()?, &self.model_levels()?);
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
        let mut run = WorkflowRun::new(&workflow.name, &file.source, project.id, inputs.into_iter().collect());
        run.resumed_from = previous.map(|p| p.run.id);
        run.isolated = isolated;
        run.origin = Some(request.origin.recorded());
        if let WorkflowOrigin::Schedule(schedule) = request.origin {
            run.schedule = Some(schedule);
        }
        if let WorkflowOrigin::Bot(bot) = request.origin {
            run.bot = Some(bot);
        }
        if let WorkflowOrigin::Task(task) | WorkflowOrigin::Plan(task) | WorkflowOrigin::Confirmed(task) = request.origin {
            run.task = Some(task);
        }
        // O fim volta a quem pediu e espera a resposta numa conversa (ADR 0063): a conversa, o pedido confirmado e a
        // coordenadora do plano. A tarefa que não é conversa acompanha por `workflow_wait`.
        run.deliver = match request.origin {
            WorkflowOrigin::Confirmed(_) | WorkflowOrigin::Plan(_) => true,
            WorkflowOrigin::Task(task) => self.get_task(task).is_ok_and(|t| t.spec.chat),
            _ => false,
        };
        run.trigger_ref = trigger_ref;
        // Os anexos passam para a pasta da execução antes de ela existir no banco: sem eles, nada começa.
        run.attachments = self.claim_pending_attachments(run.id, attachments)?.into_iter().map(|a| a.name).collect();
        let graph = Graph::build(&workflow);
        let reused = previous.map(|p| reusable(&workflow, &graph, p)).unwrap_or_default();
        let store = &self.inner.store;
        off_runtime(|| -> anyhow::Result<()> {
            store.save_workflow_run(&run)?;
            for step in &workflow.steps {
                let row = match reused.get(&step.id) {
                    Some(old) => WorkflowStepRun { run: run.id, resumed_from: Some(old.run), ..old.clone() },
                    None => WorkflowStepRun::pending(run.id, &step.id),
                };
                store.save_workflow_step(&row)?;
            }
            Ok(())
        })?;
        let deadline = run.deadline(workflow.limits.max_duration_secs);
        self.inner.workflows.active.lock().unwrap().insert(run.id, Arc::new(Active::new(workflow, graph, project)));
        if let Some(deadline) = deadline {
            self.arm_deadline(run.id, deadline);
        }
        tracing::info!(run = %run.id, workflow = %run.workflow, resumed_from = ?run.resumed_from, reused = reused.len(), "execução de workflow começou");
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

    /// As execuções do filtro com o andamento dos passos de cada uma (a lista do app).
    pub fn workflow_run_items(&self, filter: &WorkflowRunFilter) -> Result<Vec<workflows::WorkflowRunItem>> {
        let store = &self.inner.store;
        let runs = off_runtime(|| store.workflow_runs(filter))?;
        let ids: Vec<Uuid> = runs.iter().map(|r| r.id).collect();
        let mut progress = off_runtime(|| store.workflow_progress(&ids))?;
        Ok(runs
            .into_iter()
            .map(|run| {
                let progress = progress.remove(&run.id).unwrap_or_default();
                workflows::WorkflowRunItem { run, progress }
            })
            .collect())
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

    /// Se a tarefa (ou quem a delegou) roda isolada no ai-jail.
    fn task_isolated(&self, task: Uuid) -> Result<bool> {
        let mut current = Some(task);
        for _ in 0..MAX_ANCESTORS {
            let Some(id) = current else { break };
            let Some(task) = off_runtime(|| self.inner.store.get_task(id))? else { break };
            if task.spec.isolation.is_ai_jail() {
                return Ok(true);
            }
            current = task.parent_id;
        }
        Ok(false)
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

    /// Na subida do daemon: as execuções `running` e `waiting_human` voltam a andar (veja o `//!`). Devolve quantas.
    pub fn reconcile_workflows(&self) -> usize {
        // Um pedido de workflow respondido com «Rodar» com o daemon caindo antes de começar: começa agora.
        match self.pending_actions_due(super::workflow_requests::ACTION_KIND) {
            Ok(due) => {
                // Só quem escolheu «Rodar»: a outra opção não tem ação a fazer.
                let chose_run = |p: &crate::pending::Pending| {
                    let chosen = p.answer.as_ref().and_then(|a| a.option.as_deref());
                    p.action.as_ref().is_some_and(|a| chosen.is_some_and(|o| o.eq_ignore_ascii_case(&a.on)))
                };
                for pending in due.into_iter().filter(chose_run) {
                    let (done, text) = self.run_workflow_request(&pending);
                    if let Err(e) = self.pending_action_result(pending.id, done, &text) {
                        tracing::warn!(pending = %pending.id, "não deu para gravar o resultado do pedido de workflow: {e}");
                    }
                }
            }
            Err(e) => tracing::warn!("não deu para ler os pedidos de workflow respondidos: {e}"),
        }
        // O fim que a queda não deixou entregar à conversa (ou à coordenadora) que pediu.
        match off_runtime(|| self.inner.store.workflow_runs_to_deliver()) {
            Ok(due) => {
                for run in due {
                    self.deliver_workflow_run(run.id);
                }
            }
            Err(e) => tracing::warn!("não deu para ler as execuções por entregar: {e:#}"),
        }
        let mut runs = Vec::new();
        for status in [WorkflowRunStatus::Running, WorkflowRunStatus::WaitingHuman] {
            let filter = WorkflowRunFilter { status: Some(status), ..WorkflowRunFilter::default() };
            match off_runtime(|| self.inner.store.workflow_runs(&filter)) {
                Ok(found) => runs.extend(found),
                Err(e) => {
                    tracing::warn!("não deu para ler as execuções de workflow: {e:#}");
                    return 0;
                }
            }
        }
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
        if run.status == WorkflowRunStatus::Running
            && let Some(deadline) = active.deadline(&run)
        {
            self.arm_deadline(id, deadline);
        }
        let store = &self.inner.store;
        for row in off_runtime(|| store.workflow_steps(id))? {
            if let (WorkflowStepStatus::Running, Some(pending)) = (row.status, row.pending) {
                let live = self.confirm_sync_locked(id, row, pending)?;
                if self.workflow_run(id)?.run.status.is_finished() {
                    return Ok(live);
                }
                continue;
            }
            if row.status == WorkflowStepStatus::Running && row.task.is_none() && active.workflow.step(&row.step).is_some_and(|s| s.is_call()) {
                let live = self.call_interrupted_locked(&active, id, row)?;
                if self.workflow_run(id)?.run.status.is_finished() {
                    return Ok(live);
                }
                continue;
            }
            // O passo externo que o reinício interrompeu: a chamada não é repetida às cegas.
            if row.status == WorkflowStepStatus::Running
                && row.task.is_none()
                && active.workflow.step(&row.step).is_some_and(|s| s.dify().is_some())
            {
                let why = "a chamada ao Dify foi interrompida pelo reinício do daemon; rode o workflow de novo ou retome a execução".to_owned();
                let live = self.record_locked(&active, id, row, Outcome::Failed(why))?;
                if self.workflow_run(id)?.run.status.is_finished() {
                    return Ok(live);
                }
                continue;
            }
            let (WorkflowStepStatus::Running, Some(task_id)) = (row.status, row.task) else { continue };
            let task = off_runtime(|| store.get_task(task_id))?;
            let live = match task {
                None => self.record_locked(&active, id, row, Outcome::Failed("a tarefa do passo foi apagada".into()))?,
                Some(task) if interrupted_by_restart(&task) => {
                    self.resume_step_task(id, row, &task)?;
                    Vec::new()
                }
                // A tarefa é de uma tentativa anterior: o passo esperava a próxima, que a queda não deixou abrir.
                Some(task) if row.attempt > 0 && task.client_ref.as_deref() != Some(row_client_ref(id, &row).as_str()) => {
                    self.arm_retry(id, &row.step, row.attempt, 0);
                    Vec::new()
                }
                Some(task) if task.status.is_settled() => self.task_settled_locked(&active, id, row, &task, false)?,
                Some(_) => Vec::new(),
            };
            if self.workflow_run(id)?.run.status.is_finished() {
                return Ok(live);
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

    fn step_task_settled(&self, run: Uuid, key: &str, task: &Task) -> Result<Vec<Uuid>> {
        let Some(row) = self.rows(run)?.remove(key) else { return Ok(Vec::new()) };
        // Só a tarefa que o passo abriu: um reenvio dela (que copia a `meta`) ou uma `meta` plantada não conta.
        let ours = row.task == Some(task.id)
            || (row.task.is_none() && task.client_ref.as_deref() == Some(row_client_ref(run, &row).as_str()));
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
        self.task_settled_locked(&active, run, row, task, true)
    }

    /// O fim da tarefa de um passo (ou de um item do laço), com a trava da execução na mão: tenta de novo pelo
    /// `retry`, ou grava o fim e, com `advance`, solta os próximos.
    fn task_settled_locked(&self, active: &Active, run: Uuid, mut row: WorkflowStepRun, task: &Task, advance: bool) -> Result<Vec<Uuid>> {
        row.task = Some(task.id);
        let (id, _) = split_key(&row.step);
        let Some(step) = active.workflow.step(id) else {
            return self.record_locked(active, run, row, Outcome::Failed("o passo não existe no workflow".into()));
        };
        let Some(agent) = step.agent() else {
            return self.record_locked(active, run, row, Outcome::Failed("o passo não é de agent".into()));
        };
        let outcome = outcome(step, agent, task);
        if let (Outcome::Failed(error), Some(retry)) = (&outcome, &step.retry)
            && row.attempt < retry.max
            && retry_cause(task).is_some_and(|cause| retry.covers(cause))
        {
            row.attempt += 1;
            let wait = retry.wait(row.attempt);
            row.error = Some(format!("tentativa {} falhou ({error}); a próxima abre em {wait}s", row.attempt));
            self.save_step(&row)?;
            self.arm_retry(run, &row.step, row.attempt, wait);
            return Ok(Vec::new());
        }
        let live = self.record_locked(active, run, row, outcome)?;
        if !advance || !live.is_empty() || self.workflow_run(run)?.run.status.is_finished() {
            return Ok(live);
        }
        self.advance_locked(active, run)
    }

    /// Grava o fim de um passo (ou item) e aplica o `on_error` (no item, o `on_item_error` fica para o avanço).
    /// Devolve as tarefas a cancelar, se a execução acabou aqui.
    fn record_locked(&self, active: &Active, run: Uuid, mut row: WorkflowStepRun, outcome: Outcome) -> Result<Vec<Uuid>> {
        row.finished_at = Some(Utc::now());
        let (id, item) = split_key(&row.step);
        let on_error = active.workflow.step(id).map_or(OnError::Fail, |s| s.on_error);
        match outcome {
            Outcome::Succeeded { text, json, outputs } => {
                row.status = WorkflowStepStatus::Succeeded;
                row.error = None;
                row.set_output(&text, json);
                row.outputs = outputs;
                self.save_step(&row)?;
                Ok(Vec::new())
            }
            Outcome::Skipped(why) => {
                row.status = WorkflowStepStatus::Skipped;
                row.error = Some(why);
                self.save_step(&row)?;
                Ok(Vec::new())
            }
            Outcome::Failed(error) | Outcome::Cancelled(error) if item.is_some() => {
                row.status = WorkflowStepStatus::Failed;
                row.error = Some(error);
                self.save_step(&row)?;
                Ok(Vec::new())
            }
            Outcome::Cancelled(error) => {
                row.status = WorkflowStepStatus::Cancelled;
                row.error = Some(error);
                self.save_step(&row)?;
                self.finish_run_locked(run, WorkflowRunStatus::Cancelled, &format!("o passo `{}` foi cancelado", row.step))
            }
            Outcome::Failed(error) => {
                row.status = WorkflowStepStatus::Failed;
                row.error = Some(error.clone());
                if on_error == OnError::Default
                    && let Some(defaults) = active.workflow.step(id).and_then(|s| s.defaults.clone())
                {
                    let defaults = serde_json::Value::Object(defaults);
                    row.set_output(&defaults.to_string(), Some(defaults.clone()));
                    row.outputs = Some(defaults);
                }
                self.save_step(&row)?;
                match on_error {
                    OnError::Fail => {
                        self.finish_run_locked(run, WorkflowRunStatus::Failed, &format!("o passo `{}` falhou: {error}", row.step))
                    }
                    OnError::Continue | OnError::Default => Ok(Vec::new()),
                }
            }
        }
    }

    /// Avança a execução (veja [`Manager::advance_locked`]) com a trava dela.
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

    /// Resolve o que está pronto: pula (dependência que não terminou bem, `when` falso), roda o `reduce`, abre o laço
    /// e abre as tarefas até o `max_parallel` (e os itens até o `parallel` do laço); quando tudo acabou, encerra a
    /// execução. Devolve as tarefas a cancelar, se ela falhou aqui.
    fn advance_locked(&self, active: &Active, run_id: Uuid) -> Result<Vec<Uuid>> {
        let run = self.workflow_run(run_id)?.run;
        // Esperando uma pessoa, os outros ramos seguem; só o prazo fica parado.
        if run.status.is_finished() {
            return Ok(Vec::new());
        }
        if run.status == WorkflowRunStatus::Running && active.deadline(&run).is_some_and(|d| Utc::now() >= d) {
            return self.finish_run_locked(run_id, WorkflowRunStatus::Failed, "passou do prazo da execução (`limits.max_duration`)");
        }
        let w = &active.workflow;
        let parallel = w.limits.parallel();
        'scan: loop {
            if self.workflow_run(run_id)?.run.status.is_finished() {
                return Ok(Vec::new());
            }
            let rows = self.rows(run_id)?;
            let status = |id: &str| rows.get(id).map_or(WorkflowStepStatus::Pending, |r| r.status);
            if w.steps.iter().all(|s| status(&s.id).is_finished()) {
                let failed: Vec<&str> =
                    w.steps.iter().filter(|s| status(&s.id) == WorkflowStepStatus::Failed).map(|s| s.id.as_str()).collect();
                let note = if failed.is_empty() { String::new() } else { format!("concluída com falhas: {}", failed.join(", ")) };
                self.finish_run_locked(run_id, WorkflowRunStatus::Succeeded, &note)?;
                return Ok(Vec::new());
            }
            // As tarefas abertas e as chamadas (`http`, `command`) em andamento ocupam vaga do `max_parallel`.
            let mut running = rows
                .values()
                .filter(|r| r.status == WorkflowStepStatus::Running && (r.task.is_some() || w.step(&r.step).is_some_and(|s| s.is_call())))
                .count();
            for (i, step) in w.steps.iter().enumerate() {
                let Some(row) = rows.get(&step.id).cloned() else { continue };
                match row.status {
                    WorkflowStepStatus::Pending
                        if active.graph.deps(i).iter().all(|d| status(&w.steps[*d].id).is_finished()) =>
                    {
                        match self.ready_locked(active, &run, i, row, &rows, running < parallel)? {
                            Ready::Waiting => {}
                            Ready::Done(live) if !live.is_empty() => return Ok(live),
                            Ready::Done(_) => continue 'scan,
                        }
                    }
                    WorkflowStepStatus::Running if step.for_each.is_some() && row.task.is_none() => {
                        match self.loop_locked(active, &run, i, row, &rows, &mut running, parallel)? {
                            Ready::Waiting => {}
                            Ready::Done(live) if !live.is_empty() => return Ok(live),
                            Ready::Done(_) => continue 'scan,
                        }
                    }
                    _ => {}
                }
            }
            return Ok(Vec::new());
        }
    }

    /// Um passo com as dependências acabadas. `slot`: ainda cabe uma tarefa no `max_parallel`.
    fn ready_locked(
        &self,
        active: &Active,
        run: &WorkflowRun,
        i: usize,
        mut row: WorkflowStepRun,
        rows: &HashMap<String, WorkflowStepRun>,
        slot: bool,
    ) -> Result<Ready> {
        let w = &active.workflow;
        let step = &w.steps[i];
        let when = match step.when.as_deref().map(Condition::parse).transpose() {
            Ok(when) => when,
            Err(e) => return self.done(active, run.id, row, Outcome::Failed(format!("condição inválida: {e}"))),
        };
        // Quem depende de um passo que falhou (sem `defaults`) ou foi pulado é pulado, salvo um `when` que fala dele.
        for d in active.graph.deps(i) {
            let dep = &w.steps[*d];
            let resolved = match rows.get(&dep.id).map(|r| r.status) {
                Some(WorkflowStepStatus::Succeeded) => true,
                Some(WorkflowStepStatus::Failed) => dep.on_error == OnError::Default && dep.defaults.is_some(),
                _ => false,
            };
            if !resolved && !when.as_ref().is_some_and(|c| c.mentions(&dep.id)) {
                return self.done(active, run.id, row, Outcome::Skipped(format!("a dependência `{}` não terminou bem", dep.id)));
            }
        }
        let ctx = self.context(active, run, rows);
        if let Some(when) = &when {
            match when.eval(&ctx, &states(w, rows)) {
                Ok(true) => {}
                Ok(false) => return self.done(active, run.id, row, Outcome::Skipped("a condição `when` deu falso".into())),
                Err(e) => return self.done(active, run.id, row, Outcome::Failed(format!("a condição `when` não pôde ser avaliada: {e}"))),
            }
        }
        row.started_at = Some(Utc::now());
        match &step.kind {
            StepKind::Confirm(confirm) => self.open_confirm_locked(active, run, step, confirm, row, rows, &ctx),
            StepKind::Reduce(reduce) => {
                let outcome = run_reduce(step, reduce, ctx);
                self.done(active, run.id, row, outcome)
            }
            StepKind::Dify(dify) => {
                let inputs = match dify_inputs(dify, &ctx) {
                    Ok(inputs) => inputs,
                    Err(e) => return self.done(active, run.id, row, Outcome::Failed(format!("as entradas do app não puderam ser montadas: {e}"))),
                };
                let Some(port) = self.workflow_steps() else {
                    let why = "o passo `dify` roda no daemon, e não há quem o execute aqui".to_owned();
                    return self.done(active, run.id, row, Outcome::Failed(why));
                };
                row.status = WorkflowStepStatus::Running;
                self.save_step(&row)?;
                let request = ExternalRequest::Dify { app: dify.app.clone(), inputs, timeout_secs: dify.timeout() };
                port.start(ExternalStep { run: run.id, step: step.id.clone(), round: row.round, request });
                tracing::info!(run = %run.id, step = %step.id, app = %dify.app, "passo dify começou");
                Ok(Ready::Done(Vec::new()))
            }
            StepKind::Agent(_) if step.for_each.is_some() => {
                // O laço abre: os itens viram linhas próprias (`passo[i]`), e o passo fica rodando sem tarefa.
                let each = step.for_each.as_ref().expect("conferido acima");
                let items = match loop_items(each, &ctx) {
                    Ok(items) => items,
                    Err(e) => return self.done(active, run.id, row, Outcome::Failed(e)),
                };
                if items.is_empty() {
                    let empty = serde_json::json!([]);
                    let outputs = Some(serde_json::json!({ "result": [] }));
                    return self.done(active, run.id, row, Outcome::Succeeded { text: "[]".into(), json: Some(empty), outputs });
                }
                row.status = WorkflowStepStatus::Running;
                self.save_step(&row)?;
                // Os itens são da rodada do passo (e levam o comentário de um Refazer); os de rodadas antigas ficam de fora.
                for k in 0..items.len() {
                    let item = WorkflowStepRun {
                        round: row.round,
                        feedback: row.feedback.clone(),
                        feedback_attachments: row.feedback_attachments.clone(),
                        ..WorkflowStepRun::pending(run.id, item_key(&step.id, k))
                    };
                    self.save_step(&item)?;
                }
                Ok(Ready::Done(Vec::new()))
            }
            StepKind::Agent(_) | StepKind::Http(_) | StepKind::Command(_) if !slot => Ok(Ready::Waiting),
            StepKind::Agent(agent) => Ok(Ready::Done(self.start_task_locked(active, run, step, agent, row, ctx)?)),
            StepKind::Http(_) | StepKind::Command(_) => Ok(Ready::Done(self.start_call_locked(active, run, step, row, &ctx, rows)?)),
        }
    }

    /// O laço de um passo rodando: abre os itens prontos até o `parallel` e, quando todos acabaram, junta o resultado.
    #[allow(clippy::too_many_arguments)]
    fn loop_locked(
        &self,
        active: &Active,
        run: &WorkflowRun,
        i: usize,
        row: WorkflowStepRun,
        rows: &HashMap<String, WorkflowStepRun>,
        running: &mut usize,
        parallel: usize,
    ) -> Result<Ready> {
        let step = &active.workflow.steps[i];
        let each = step.for_each.as_ref().expect("passo com laço");
        let mut items: Vec<&WorkflowStepRun> =
            rows.values().filter(|r| r.round == row.round && matches!(split_key(&r.step), (id, Some(_)) if id == step.id)).collect();
        items.sort_by_key(|r| split_key(&r.step).1);
        let failed = items.iter().find(|r| matches!(r.status, WorkflowStepStatus::Failed | WorkflowStepStatus::Cancelled));
        if let (Some(bad), ItemError::Fail) = (failed, each.on_item_error) {
            // O item que falhou derruba o passo: os outros itens param.
            let error = format!("o item {} falhou: {}", split_key(&bad.step).1.unwrap_or_default(), bad.error.clone().unwrap_or_default());
            let mut live = Vec::new();
            for item in &items {
                match item.status {
                    WorkflowStepStatus::Pending => {
                        let mut item = (*item).clone();
                        item.status = WorkflowStepStatus::Cancelled;
                        item.finished_at = Some(Utc::now());
                        self.save_step(&item)?;
                    }
                    WorkflowStepStatus::Running => live.extend(item.task),
                    _ => {}
                }
            }
            let mut ended = self.record_locked(active, run.id, row, Outcome::Failed(error))?;
            ended.extend(live);
            return Ok(Ready::Done(ended));
        }
        if items.iter().all(|r| r.status.is_finished()) {
            let results: Vec<Option<serde_json::Value>> = items
                .iter()
                .map(|r| (r.status == WorkflowStepStatus::Succeeded).then(|| item_result(r)))
                .collect();
            let list = flow::collect_items(results, each.on_item_error);
            let outputs = Some(serde_json::json!({ "result": list.clone() }));
            return self.done(active, run.id, row, Outcome::Succeeded { text: list.to_string(), json: Some(list), outputs });
        }
        let busy = items.iter().filter(|r| r.status == WorkflowStepStatus::Running).count();
        if busy >= each.workers() || *running >= parallel {
            return Ok(Ready::Waiting);
        }
        let Some(next) = items.iter().find(|r| r.status == WorkflowStepStatus::Pending) else { return Ok(Ready::Waiting) };
        let mut ctx = self.context(active, run, rows);
        let list = match loop_items(each, &ctx) {
            Ok(list) => list,
            Err(e) => return self.done(active, run.id, row, Outcome::Failed(e)),
        };
        let k = split_key(&next.step).1.unwrap_or_default();
        let Some(value) = list.get(k).cloned() else {
            return self.done(active, run.id, row, Outcome::Failed("a lista do laço mudou no meio".into()));
        };
        ctx.item = Some((k, value));
        let mut item = (*next).clone();
        item.started_at = Some(Utc::now());
        let agent = step.agent().expect("laço só em passo de agent");
        *running += 1;
        Ok(Ready::Done(self.start_task_locked(active, run, step, agent, item, ctx)?))
    }

    /// Grava o fim de um passo resolvido sem tarefa (pulado, `reduce`, falha antes de abrir) como uma ação do avanço.
    fn done(&self, active: &Active, run: Uuid, row: WorkflowStepRun, outcome: Outcome) -> Result<Ready> {
        Ok(Ready::Done(self.record_locked(active, run, row, outcome)?))
    }

    /// Abre a tarefa de um passo `agent` (ou de um item do laço, com `ctx.item`), na tentativa `row.attempt`.
    fn start_task_locked(
        &self,
        active: &Active,
        run: &WorkflowRun,
        step: &workflows::Step,
        agent: &workflows::AgentStep,
        mut row: WorkflowStepRun,
        ctx: Context,
    ) -> Result<Vec<Uuid>> {
        let mut prompt = match workflows::interpolate(&agent.prompt, &ctx) {
            Ok(prompt) => prompt,
            Err(e) => return self.record_locked(active, run.id, row, Outcome::Failed(format!("o prompt não pôde ser montado: {e}"))),
        };
        if let Some(feedback) = &row.feedback {
            prompt.push_str(&redo_note(feedback));
        }
        let level = agent.level.as_ref().map(|level| {
            // Cru: é uma palavra para o daemon, não texto para um modelo.
            let template = workflows::interp::Template::parse(level).map_err(|e| e.message)?;
            template.render_raw(&ctx).map_err(|e| e.to_string())?.parse::<ModelLevel>()
        });
        let level = match level.transpose() {
            Ok(level) => level,
            Err(e) => return self.record_locked(active, run.id, row, Outcome::Failed(e)),
        };
        let spec = match self.step_spec(active, step, agent, level, prompt, run) {
            Ok(spec) => spec,
            Err(e) => return self.record_locked(active, run.id, row, Outcome::Failed(e.to_string())),
        };
        let meta = BTreeMap::from([
            (META_RUN.to_owned(), run.id.to_string()),
            (META_STEP.to_owned(), row.step.clone()),
            (META_NAME.to_owned(), run.workflow.clone()),
        ]);
        let client_ref = row_client_ref(run.id, &row);
        let dirs = match off_runtime(|| self.case_dirs_in(&run.inputs)) {
            Ok(dirs) => dirs,
            Err(e) => return self.record_locked(active, run.id, row, Outcome::Failed(e.to_string())),
        };
        let case = (!dirs.is_empty()).then(|| super::CaseExtra { dirs, ..super::CaseExtra::default() });
        // Os anexos do pedido vão ao primeiro passo `agent` (fora de laço), numa cópia: a execução guarda os originais
        // para uma nova tentativa ou para a retomada.
        let first_agent = active.workflow.steps.iter().find(|s| s.agent().is_some()).is_some_and(|s| s.id == step.id);
        let mut attachments = if first_agent && ctx.item.is_none() && !run.attachments.is_empty() {
            match self.resolve_attachments(run.id, &run.attachments).and_then(|list| self.stage_copies(&list)) {
                Ok(names) => names,
                Err(e) => return self.record_locked(active, run.id, row, Outcome::Failed(format!("os anexos do pedido não chegaram ao passo: {e}"))),
            }
        } else {
            Vec::new()
        };
        // As imagens do Refazer vão junto do comentário, ao passo refeito.
        if !row.feedback_attachments.is_empty() {
            match self.resolve_attachments(run.id, &row.feedback_attachments).and_then(|list| self.stage_copies(&list)) {
                Ok(names) => attachments.extend(names),
                Err(e) => return self.record_locked(active, run.id, row, Outcome::Failed(format!("os anexos do ajuste não chegaram ao passo: {e}"))),
            }
        }
        let options = SubmitOptions {
            meta,
            client_ref: Some(client_ref),
            required_skills: agent.skills.clone(),
            case,
            attachments,
            ..SubmitOptions::default()
        };
        let (task, created) = match self.submit_with(spec, options) {
            Ok(done) => done,
            Err(e) => return self.record_locked(active, run.id, row, Outcome::Failed(format!("a tarefa não abriu: {e}"))),
        };
        row.status = WorkflowStepStatus::Running;
        row.task = Some(task.id);
        self.save_step(&row)?;
        if created {
            let (_, item) = split_key(&row.step);
            let name = step.name.as_deref().unwrap_or(&step.id);
            let title = match item {
                Some(k) => format!("{}: {name} [{k}]", run.workflow),
                None => format!("{}: {name}", run.workflow),
            };
            let title: String = title.chars().take(super::MAX_TITLE_CHARS).collect();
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
            return self.task_settled_locked(active, run.id, row, &task, false);
        }
        Ok(Vec::new())
    }

    /// Abre a próxima tentativa de um passo (ou item) que falhou, se ele ainda a espera.
    fn retry_step(&self, run: Uuid, key: &str, attempt: u32) {
        let live = {
            let _claim = self.inner.claims.lock(run);
            self.retry_step_locked(run, key, attempt).unwrap_or_else(|e| {
                tracing::warn!(run = %run, step = %key, "não deu para tentar o passo de novo: {e}");
                Vec::new()
            })
        };
        self.cancel_step_tasks(&live);
    }

    fn retry_step_locked(&self, run_id: Uuid, key: &str, attempt: u32) -> Result<Vec<Uuid>> {
        let run = self.workflow_run(run_id)?.run;
        let Some(row) = self.rows(run_id)?.remove(key) else { return Ok(Vec::new()) };
        if run.status.is_finished() || row.status != WorkflowStepStatus::Running || row.attempt != attempt {
            return Ok(Vec::new());
        }
        let active = match self.active(&run) {
            Ok(active) => active,
            Err(reason) => return self.finish_run_locked(run_id, WorkflowRunStatus::Failed, &reason),
        };
        let (id, item) = split_key(key);
        let Some(step) = active.workflow.step(id) else { return Ok(Vec::new()) };
        let Some(agent) = step.agent() else { return Ok(Vec::new()) };
        let rows = self.rows(run_id)?;
        let mut ctx = self.context(&active, &run, &rows);
        if let (Some(k), Some(each)) = (item, &step.for_each) {
            match loop_items(each, &ctx).map(|list| list.get(k).cloned()) {
                Ok(Some(value)) => ctx.item = Some((k, value)),
                _ => return self.record_locked(&active, run_id, row, Outcome::Failed("a lista do laço mudou no meio".into())),
            }
        }
        self.start_task_locked(&active, &run, step, agent, row, ctx)
    }

    /// O relógio da próxima tentativa (`retry`): dorme `wait` segundos e abre a tarefa. Sem runtime, nada. Guarda o
    /// `Manager` fraco: o relógio não segura o banco (que só tem um dono) depois do desligamento.
    fn arm_retry(&self, run: Uuid, key: &str, attempt: u32, wait: u64) {
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
        let (mgr, key) = (std::sync::Arc::downgrade(&self.inner), key.to_owned());
        handle.spawn(async move {
            tokio::time::sleep(Duration::from_secs(wait)).await;
            let Some(inner) = mgr.upgrade() else { return };
            let mgr = Manager { inner };
            let _ = tokio::task::spawn_blocking(move || mgr.retry_step(run, &key, attempt)).await;
        });
    }

    /// A tarefa de um passo `agent` (veja o `//!`).
    /// `run.isolated`: a execução veio de uma tarefa isolada, e o passo nasce isolado mesmo que o preset não peça.
    fn step_spec(
        &self,
        active: &Active,
        step: &workflows::Step,
        agent: &workflows::AgentStep,
        level: Option<ModelLevel>,
        prompt: String,
        run: &WorkflowRun,
    ) -> Result<TaskSpec> {
        let isolated = run.isolated;
        // `ask` precisa de alguém para responder: a execução de gatilho, agenda ou bot roda sem ninguém.
        let attended = !matches!(
            run.origin,
            Some(workflows::WorkflowRunOrigin::Trigger | workflows::WorkflowRunOrigin::Schedule | workflows::WorkflowRunOrigin::Bot)
        );
        let preset = match &agent.preset {
            Some(name) => Some(
                self.presets()?
                    .into_iter()
                    .find(|p| &p.name == name)
                    .ok_or_else(|| invalid(format!("o preset `{name}` do passo `{}` não existe", step.id)))?,
            ),
            None => None,
        };
        // O nível traz CLI, modelo e esforço; do preset ficam as instruções, a autonomia e o isolamento.
        let target = match level {
            Some(level) => self.model_levels()?.resolve(level, None, None, agent.effort.clone()).map_err(invalid)?,
            None => crate::levels::LevelTarget {
                agent: agent
                    .agent
                    .or(preset.as_ref().map(|p| p.agent))
                    .ok_or_else(|| invalid(format!("o passo `{}` não diz a CLI", step.id)))?,
                model: agent.model.clone().or_else(|| preset.as_ref().and_then(|p| p.model.clone())),
                effort: agent.effort.clone().or_else(|| preset.as_ref().and_then(|p| p.effort.clone())),
            },
        };
        let ceiling = agent.permission.autonomy();
        let autonomy = if ceiling == Autonomy::Ask && attended {
            // `permission: ask` (ADR 0063): pergunta antes do que `edit` não cobre. Só no Claude Code com a sessão viva;
            // o preset mais baixo (só leitura, editar) continua valendo.
            if target.agent != crate::model::AgentKind::ClaudeCode {
                return Err(invalid(format!("o passo `{}` pede `ask`, que só o Claude Code tem", step.id)));
            }
            self.ask_available(target.agent)?;
            preset.as_ref().map_or(Autonomy::Ask, |p| if p.autonomy < Autonomy::Ask { p.autonomy } else { Autonomy::Ask })
        } else {
            // Sem ninguém para aprovar, `ask` vira `edit`; nunca acima do teto do passo.
            preset.as_ref().map_or(ceiling, |p| p.autonomy.unattended()).min(ceiling.unattended())
        };
        let instructions = match agent.output.format {
            OutputFormat::Json => Some(json_instructions(agent.output.schema.as_ref())),
            OutputFormat::Text => None,
        };
        Ok(TaskSpec {
            agent: target.agent,
            prompt,
            cwd: active.project.path.clone(),
            role: None,
            model: target.model,
            effort: target.effort,
            autonomy,
            isolated: agent.worktree,
            isolation: if isolated { Isolation::AiJail } else { preset.as_ref().map(|p| p.isolation).unwrap_or_default() },
            shared_dirs: Vec::new(),
            source: None,
            related: Vec::new(),
            preset_id: preset.as_ref().map(|p| p.id),
            instructions,
            delegates_to: None,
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

    /// Os passos da execução, pela chave (`passo` ou `passo[i]`).
    fn rows(&self, run: Uuid) -> Result<HashMap<String, WorkflowStepRun>> {
        Ok(off_runtime(|| self.inner.store.workflow_steps(run))?.into_iter().map(|r| (r.step.clone(), r)).collect())
    }

    /// De onde a interpolação tira os valores: entradas e saídas dos passos acabados (os que falharam ficam com a
    /// falha e, com `defaults`, as saídas fixas).
    fn context(&self, active: &Active, run: &WorkflowRun, rows: &HashMap<String, WorkflowStepRun>) -> Context {
        let mut ctx = Context::new(run.id.to_string(), &active.project.path);
        if active.uses_memory
            && let Ok(brief) = self.memory_brief(active, run)
        {
            ctx.memory_brief = brief.clone();
        }
        ctx.inputs = run.inputs.clone().into_iter().collect();
        for step in &active.workflow.steps {
            let Some(row) = rows.get(&step.id) else { continue };
            let failed = match row.status {
                WorkflowStepStatus::Succeeded => false,
                WorkflowStepStatus::Failed => true,
                _ => continue,
            };
            let outputs = row.outputs.as_ref().and_then(|o| o.as_object()).cloned().unwrap_or_default();
            let value = StepValue {
                text: row.output.clone().unwrap_or_default(),
                json: row.output_json.clone(),
                outputs,
                error: row.error.clone(),
                failed,
            };
            ctx.steps.insert(row.step.clone(), value);
        }
        ctx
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
                let warning = r.error.take().filter(|text| text.starts_with("aviso: "));
                r.error = match (warning, error.is_empty()) {
                    (Some(warning), true) => Some(warning),
                    (Some(warning), false) => Some(format!("{warning}; {error}")),
                    (None, true) => None,
                    (None, false) => Some(error.to_owned()),
                };
                true
            })
        })?;
        let Some((finished, true)) = updated else { return Ok(Vec::new()) };
        // O item do plano que rodou este workflow fecha antes da entrega: a coordenadora já lê o estado novo.
        self.work_workflow_finished(&finished);
        if finished.deliver {
            self.deliver_workflow_run_later(run);
        }
        let mut live = Vec::new();
        // Os passos externos (`dify`, `http`, `command`) da definição em memória: os que rodam param junto com a execução.
        let external: Vec<String> = self.inner.workflows.active.lock().unwrap().get(&run).map_or_else(Vec::new, |a| {
            a.workflow.steps.iter().filter(|s| s.runs_in_daemon()).map(|s| s.id.clone()).collect()
        });
        let mut external_stopped = false;
        for mut row in off_runtime(|| store.workflow_steps(run))? {
            match row.status {
                WorkflowStepStatus::Pending => {
                    row.status = WorkflowStepStatus::Cancelled;
                    row.finished_at = Some(now);
                    self.save_step(&row)?;
                }
                // A confirmação aberta: a pendência é cancelada (sem gancho de volta: a trava da execução está na mão).
                WorkflowStepStatus::Running if row.task.is_none() && row.pending.is_some() => {
                    let pending = row.pending.expect("conferido acima");
                    row.status = WorkflowStepStatus::Cancelled;
                    row.finished_at = Some(now);
                    self.save_step(&row)?;
                    let reason = format!("a execução do workflow terminou ({}) antes da resposta", status.as_str());
                    if let Err(e) = self.pending_cancel_for_workflow(pending, &reason) {
                        tracing::debug!(run = %run, pending = %pending, "a pendência da confirmação não foi cancelada: {e}");
                    }
                }
                WorkflowStepStatus::Running if row.task.is_none() && external.contains(&row.step) => {
                    row.status = WorkflowStepStatus::Cancelled;
                    row.finished_at = Some(now);
                    row.error = Some(format!("a execução do workflow terminou ({}) antes do fim do passo", status.as_str()));
                    self.save_step(&row)?;
                    external_stopped = true;
                }
                WorkflowStepStatus::Running => live.extend(row.task),
                _ => {}
            }
        }
        if external_stopped && let Some(port) = self.workflow_steps() {
            port.cancel(run);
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
        let graph = Graph::build(&workflow);
        let active = Arc::new(Active::new(workflow, graph, project));
        self.inner.workflows.active.lock().unwrap().insert(run.id, active.clone());
        Ok(active)
    }

    /// O passo `confirm` pronto: abre a pendência e a execução passa a esperar a pessoa (veja o `//!`).
    #[allow(clippy::too_many_arguments)]
    fn open_confirm_locked(
        &self,
        active: &Active,
        run: &WorkflowRun,
        step: &workflows::Step,
        confirm: &workflows::ConfirmStep,
        mut row: WorkflowStepRun,
        rows: &HashMap<String, WorkflowStepRun>,
        ctx: &Context,
    ) -> Result<Ready> {
        let message = match workflows::interpolate(&confirm.message, ctx) {
            Ok(message) => message,
            Err(e) => return self.done(active, run.id, row, Outcome::Failed(format!("a mensagem não pôde ser montada: {e}"))),
        };
        let reviewed = confirm.reviews.as_deref().and_then(|id| rows.get(id));
        let input = confirm_input(&active.workflow, run, step, confirm, &message, reviewed, row.round);
        let created = match self.pending_create_for_workflow(run.id, run.project, &input) {
            Ok(created) => created,
            Err(e) => return self.done(active, run.id, row, Outcome::Failed(format!("não deu para abrir a pendência: {e}"))),
        };
        row.status = WorkflowStepStatus::Running;
        row.pending = Some(created.pending.id);
        self.save_step(&row)?;
        let now = Utc::now();
        off_runtime(|| {
            self.inner.store.update_workflow_run(run.id, |r| {
                if !r.status.is_finished() {
                    r.pause(now);
                }
            })
        })?;
        self.inner.workflows.changed.notify_waiters();
        tracing::info!(run = %run.id, step = %step.id, pending = created.pending.seq, "execução de workflow espera a pessoa");
        Ok(Ready::Done(Vec::new()))
    }

    /// Se a pendência é a confirmação de uma execução de workflow (a autora é a execução, veja o `//!` de
    /// `manager/pending.rs`).
    pub(super) fn is_workflow_pending(&self, pending: &Pending) -> bool {
        off_runtime(|| self.inner.store.workflow_run(pending.task_id)).ok().flatten().is_some()
    }

    /// O gancho da resposta (`deliver_answer` das pendências): `None` se a pendência não é de workflow (a resposta vai
    /// à tarefa como mensagem); senão aplica a decisão e diz se a execução a recebeu (`Err` com o motivo).
    pub(super) fn workflow_pending_answered(&self, pending: &Pending) -> Option<std::result::Result<(), String>> {
        if !self.is_workflow_pending(pending) {
            return None;
        }
        let run = pending.task_id;
        let (result, live) = {
            let _claim = self.inner.claims.lock(run);
            match self.confirm_answered_locked(run, pending) {
                Ok(live) => (Ok(()), live),
                Err(e) => (Err(e.to_string()), Vec::new()),
            }
        };
        self.cancel_step_tasks(&live);
        Some(result)
    }

    /// O gancho da pessoa cancelando a pendência de uma confirmação: a execução que espera por ela é cancelada.
    pub(super) fn workflow_pending_cancelled(&self, pending: &Pending) {
        if !self.is_workflow_pending(pending) {
            return;
        }
        let run = pending.task_id;
        let live = {
            let _claim = self.inner.claims.lock(run);
            self.confirm_cancelled_locked(run, pending.id, pending.seq).unwrap_or_else(|e| {
                tracing::warn!(run = %run, "não deu para cancelar a execução pela pendência: {e}");
                Vec::new()
            })
        };
        self.cancel_step_tasks(&live);
    }

    /// A linha da confirmação que espera a pendência `pending` numa execução que não acabou.
    fn waiting_confirm(&self, run: &WorkflowRunDetail, pending: Uuid) -> Result<WorkflowStepRun> {
        if run.run.status.is_finished() {
            return Err(invalid(format!("a execução do workflow já terminou ({})", run.run.status.as_str())));
        }
        run.steps
            .iter()
            .find(|r| r.pending == Some(pending) && r.status == WorkflowStepStatus::Running)
            .cloned()
            .ok_or_else(|| invalid("a execução não espera mais esta confirmação"))
    }

    fn confirm_answered_locked(&self, run_id: Uuid, pending: &Pending) -> Result<Vec<Uuid>> {
        let detail = self.workflow_run(run_id)?;
        let mut row = self.waiting_confirm(&detail, pending.id)?;
        let verdict = verdict(pending).map_err(invalid)?;
        let active = match self.active(&detail.run) {
            Ok(active) => active,
            Err(reason) => return self.finish_run_locked(run_id, WorkflowRunStatus::Failed, &reason),
        };
        let (id, _) = split_key(&row.step);
        let Some(confirm) = active.workflow.step(id).and_then(|s| s.confirm()) else {
            return self.finish_run_locked(run_id, WorkflowRunStatus::Failed, "a confirmação não existe no workflow");
        };
        let now = Utc::now();
        match verdict {
            Verdict::Approve(comment) => {
                let text = match comment {
                    Some(comment) => format!("{CONFIRM_APPROVE}: {comment}"),
                    None => CONFIRM_APPROVE.to_owned(),
                };
                row.status = WorkflowStepStatus::Succeeded;
                row.error = None;
                row.finished_at = Some(now);
                row.set_output(&text, None);
                self.save_step(&row)?;
            }
            Verdict::Reject(comment) => {
                let why = match &comment {
                    Some(comment) => format!("a pessoa rejeitou (#{}): {comment}", pending.seq),
                    None => format!("a pessoa rejeitou (#{})", pending.seq),
                };
                row.status = WorkflowStepStatus::Failed;
                row.error = Some(why.clone());
                row.finished_at = Some(now);
                self.save_step(&row)?;
                return match confirm.on_reject {
                    OnReject::Fail => self.finish_run_locked(run_id, WorkflowRunStatus::Failed, &format!("no passo `{}`, {why}", row.step)),
                };
            }
            Verdict::Redo(comment) => {
                let images = pending.answer.as_ref().map(|a| a.attachments.clone()).unwrap_or_default();
                self.redo_locked(&active, run_id, &row, confirm, comment, images)?
            }
        }
        self.unpause_locked(&active, run_id)?;
        self.advance_locked(&active, run_id)
    }

    /// Refazer: o passo revisado (com o comentário) e os que já acabaram depois dele, a confirmação inclusive, voltam a
    /// `pending` na rodada seguinte. Um passo que depende do revisado e ainda roda segue com a saída antiga.
    fn redo_locked(
        &self,
        active: &Active,
        run: Uuid,
        row: &WorkflowStepRun,
        confirm: &workflows::ConfirmStep,
        comment: String,
        images: Vec<String>,
    ) -> Result<()> {
        let w = &active.workflow;
        let reviewed = confirm.reviews.as_deref().and_then(|id| w.step_index(id));
        let (Some(r), Some(c)) = (reviewed, w.step_index(&row.step)) else {
            return Err(invalid("a confirmação não revisa nenhum passo: não há o que refazer"));
        };
        let rows = self.rows(run)?;
        if rows.get(&w.steps[r].id).is_some_and(|x| x.feedback.is_some()) {
            return Err(invalid(format!("o passo `{}` já foi refeito uma vez", w.steps[r].id)));
        }
        for (j, step) in w.steps.iter().enumerate() {
            if j != r && !active.graph.depends_on(j, r) {
                continue;
            }
            let Some(mut again) = rows.get(&step.id).cloned() else { continue };
            if j != c && !again.status.is_finished() {
                continue;
            }
            again.reset_for_round((j == r).then(|| comment.clone()));
            if j == r {
                again.feedback_attachments = images.clone();
            }
            self.save_step(&again)?;
        }
        tracing::info!(run = %run, step = %w.steps[r].id, "a pessoa pediu para refazer o passo");
        Ok(())
    }

    /// Sem outra confirmação aberta, o relógio volta a correr: a execução volta a `running` e o prazo novo é armado.
    fn unpause_locked(&self, active: &Active, run: Uuid) -> Result<()> {
        if self.rows(run)?.values().any(|r| r.status == WorkflowStepStatus::Running && r.task.is_none() && r.pending.is_some()) {
            return Ok(());
        }
        let now = Utc::now();
        let updated = off_runtime(|| self.inner.store.update_workflow_run(run, |r| r.unpause(now)))?;
        self.inner.workflows.changed.notify_waiters();
        if let Some((run_now, ())) = updated
            && run_now.status == WorkflowRunStatus::Running
            && let Some(deadline) = active.deadline(&run_now)
        {
            self.arm_deadline(run, deadline);
        }
        Ok(())
    }

    fn confirm_cancelled_locked(&self, run_id: Uuid, pending: Uuid, seq: i64) -> Result<Vec<Uuid>> {
        let detail = self.workflow_run(run_id)?;
        let Ok(mut row) = self.waiting_confirm(&detail, pending) else { return Ok(Vec::new()) };
        row.status = WorkflowStepStatus::Cancelled;
        row.error = Some(format!("a pessoa cancelou a pendência #{seq}"));
        row.finished_at = Some(Utc::now());
        self.save_step(&row)?;
        self.finish_run_locked(run_id, WorkflowRunStatus::Cancelled, &format!("a pessoa cancelou a confirmação do passo `{}` (#{seq})", row.step))
    }

    /// Na subida: a confirmação aberta continua esperando (com o relógio parado); a respondida ou cancelada com o
    /// gancho fora do ar é aplicada agora.
    fn confirm_sync_locked(&self, run: Uuid, row: WorkflowStepRun, pending: Uuid) -> Result<Vec<Uuid>> {
        let found = match self.pending_get(pending) {
            Ok(found) => found,
            Err(_) => {
                let why = format!("a pendência da confirmação do passo `{}` não existe mais", row.step);
                return self.finish_run_locked(run, WorkflowRunStatus::Failed, &why);
            }
        };
        match found.state {
            PendingState::Answered => self.confirm_answered_locked(run, &found),
            PendingState::Cancelled => self.confirm_cancelled_locked(run, found.id, found.seq),
            PendingState::Open | PendingState::Expired => {
                let now = Utc::now();
                off_runtime(|| {
                    self.inner.store.update_workflow_run(run, |r| {
                        if !r.status.is_finished() {
                            r.pause(now);
                        }
                    })
                })?;
                Ok(Vec::new())
            }
        }
    }

    /// O relógio do `max_duration`: dorme até o prazo e encerra a execução se ela ainda roda. Se o prazo andou (a
    /// execução parou esperando uma pessoa), dorme de novo até o novo; esperando, não faz nada (a resposta arma outro).
    /// Sem runtime (testes síncronos), o prazo só é conferido a cada avanço.
    fn arm_deadline(&self, run: Uuid, deadline: DateTime<Utc>) {
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
        // Fraco, como em `arm_retry`.
        let mgr = std::sync::Arc::downgrade(&self.inner);
        let wait = (deadline - Utc::now()).to_std().unwrap_or_default();
        handle.spawn(async move {
            tokio::time::sleep(wait).await;
            let Some(inner) = mgr.upgrade() else { return };
            let mgr = Manager { inner };
            let _ = tokio::task::spawn_blocking(move || mgr.workflow_deadline(run)).await;
        });
    }

    fn workflow_deadline(&self, run: Uuid) {
        let live = {
            let _claim = self.inner.claims.lock(run);
            let Ok(detail) = self.workflow_run(run) else { return };
            if detail.run.status != WorkflowRunStatus::Running {
                return;
            }
            let Ok(active) = self.active(&detail.run) else { return };
            let Some(deadline) = active.deadline(&detail.run) else { return };
            if Utc::now() < deadline {
                self.arm_deadline(run, deadline);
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
pub(super) fn name_mismatch(w: &Workflow, file: &str) -> Option<Diagnostic> {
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

/// O que a lista mostra de um arquivo: título, entradas, passos e os erros que o impedem de rodar.
pub(super) fn info_of(name: String, scope: WorkflowScope, source: &str) -> WorkflowInfo {
    match workflows::parse(source) {
        Ok(w) => {
            let mut errors: Vec<Diagnostic> = workflows::validate(&w).into_iter().filter(Diagnostic::is_error).collect();
            errors.extend(name_mismatch(&w, &name));
            let mut skills: Vec<String> = w.steps.iter().filter_map(|s| s.agent()).flat_map(|a| a.skills.iter().cloned()).collect();
            skills.sort();
            skills.dedup();
            WorkflowInfo {
                name,
                scope,
                title: w.title,
                description: w.description,
                inputs: w.inputs,
                steps: w.steps.len(),
                errors,
                requires: w.requires,
                skills,
                summary: None,
            }
        }
        Err(errors) => WorkflowInfo {
            name,
            scope,
            title: None,
            description: None,
            inputs: Vec::new(),
            steps: 0,
            errors,
            requires: Vec::new(),
            skills: Vec::new(),
            summary: None,
        },
    }
}

/// O nome do workflow de um arquivo `.yaml`/`.yml`.
pub(super) fn workflow_stem(file: &OsStr) -> Option<String> {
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
        let r = step_client_ref(run, "um_passo_com_id_bem_comprido_de_quarenta[199]", 10);
        assert!(crate::model::valid_client_ref(&r).is_ok(), "{r}");
        assert_eq!(workflow_stem(OsStr::new("revisar.yml")).as_deref(), Some("revisar"));
        assert_eq!(workflow_stem(OsStr::new("revisar.json")), None);
    }

    #[test]
    fn dify_saidas_vem_de_outputs_e_a_versao_exigida_e_conferida() {
        let w = workflows::parse(
            "version: 3\nname: x\nsteps:\n  - id: r\n    app: app-1\n    outputs:\n      resumo: {type: text}\n      n: {type: number, from: outputs.meta.n}\n",
        )
        .unwrap();
        let step = &w.steps[0];
        let mut dify = step.dify().unwrap().clone();
        let result = || {
            let outputs = serde_json::json!({ "resumo": "ok", "meta": { "n": "4" } }).as_object().unwrap().clone();
            ExternalResult::Dify { outputs, version: Some("wf-1".into()), run_id: None }
        };
        let (Outcome::Succeeded { outputs, .. }, None) = dify_outcome(step, &dify, result(), Some("wf-1")) else { panic!() };
        assert_eq!(outputs, Some(serde_json::json!({ "resumo": "ok", "n": 4.0 })));
        let (_, note) = dify_outcome(step, &dify, result(), Some("wf-0"));
        assert!(note.unwrap().contains("`wf-0` → `wf-1`"));
        dify.app_version = Some("wf-2".into());
        let (Outcome::Failed(error), _) = dify_outcome(step, &dify, result(), None) else { panic!() };
        assert!(error.contains("exige `wf-2` e rodou `wf-1`"), "{error}");
        let summary = approval_summary(&w, &[], &ModelLevels::default());
        assert_eq!((summary.clis.clone(), summary.writes.clone()), (vec!["dify".to_owned()], vec!["app do Dify app-1".to_owned()]));
    }

    #[test]
    fn resumo_da_aprovacao_tem_cli_e_teto() {
        let w = workflows::parse(
            "version: 3\nname: x\nsteps:\n  - {id: a, agent: codex, prompt: oi, permission: edit}\n  - {id: b, type: confirm, message: ok?}\n",
        )
        .unwrap();
        let summary = approval_summary(&w, &[], &ModelLevels::default());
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
    use crate::pending::{PendingAnswerForm, PendingAnswerInput, PendingKind};

    struct Scene {
        dir: tempfile::TempDir,
        mgr: Manager,
        project: Uuid,
    }

    impl Scene {
        fn new() -> Scene {
            Scene::with(crate::Limits { live_sessions: 0, ..crate::Limits::from_env() })
        }

        fn with(limits: crate::Limits) -> Scene {
            let dir = tempfile::tempdir().unwrap();
            let bin = av_fake_cli::sh(&dir.path().join("claude"), "cat >/dev/null");
            let bins = HashMap::from([(crate::model::AgentKind::ClaudeCode, bin)]);
            let mgr = Manager::with_limits(crate::Store::in_memory().unwrap(), bins, limits).unwrap();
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
            self.parked(task.id);
            task.status = status;
            task.summary = Some(summary.into());
            task.finished_at = Some(Utc::now());
            self.mgr.inner.store.save_task(task).unwrap();
            self.mgr.workflow_task_settled(task);
        }

        /// Espera o `Runner` da tarefa parar na pausa do projeto. Até lá ele ainda grava a tarefa inteira (o
        /// `set_waiting` da espera), e essa gravação, chegando depois, desfaria o estado que o teste grava à mão.
        /// Parado na pausa, ele não grava mais nada.
        fn parked(&self, id: Uuid) {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            while self.mgr.get_task(id).unwrap().waiting != Some(crate::model::WaitReason::Paused) {
                assert!(std::time::Instant::now() < deadline, "a tarefa {id} não parou na pausa do projeto");
                std::thread::sleep(Duration::from_millis(5));
            }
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

    #[tokio::test]
    async fn passo_leva_skills_obrigatorias_e_a_pasta_do_chamado() {
        let s = Scene::new();
        let casos = s.dir.path().join("casos");
        std::fs::create_dir_all(&casos).unwrap();
        s.mgr.set_skills_dir(s.dir.path().join("skills"));
        let settings = crate::cases::CaseSettings { root: casos.display().to_string(), ..Default::default() };
        s.mgr.set_case_settings(settings).unwrap();
        let case = s.mgr.create_case(serde_json::from_value(serde_json::json!({ "title": "x", "folder": "1" })).unwrap()).unwrap();
        s.global("guiado", "inputs:\n  - {id: pasta, type: path}\nsteps:\n  - {id: a, agent: claude, prompt: um, skills: [revisar]}\n");
        // Skill que falta recusa a execução inteira, antes do primeiro passo.
        assert!(matches!(s.mgr.run_workflow(s.request("guiado")), Err(ManagerError::SkillNotFound(_))));
        s.mgr.save_skill("revisar", Some("---\ndescription: x\n---\noi"), None).unwrap();
        let folder = case.case.path.unwrap();
        let request = WorkflowRequest { inputs: HashMap::from([("pasta".into(), folder.clone())]), ..s.request("guiado") };
        let WorkflowStart::Started { run } = s.mgr.run_workflow(request).unwrap() else { panic!() };
        let spec = s.task(run.id, "a").spec;
        assert!(spec.instructions.unwrap().contains("Skills obrigatórias: revisar"));
        assert_eq!((spec.skills, spec.shared_dirs), (Some(vec!["revisar".to_owned()]), vec![folder]));
        // Uma pasta qualquer não vira pasta compartilhada.
        let other = WorkflowRequest { inputs: HashMap::from([("pasta".into(), "/etc".into())]), ..s.request("guiado") };
        let WorkflowStart::Started { run } = s.mgr.run_workflow(other).unwrap() else { panic!() };
        assert!(s.task(run.id, "a").spec.shared_dirs.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn sequencia_passa_a_saida_e_termina() {
        let s = Scene::new();
        s.global("seq", "steps:\n  - {id: a, agent: claude, prompt: primeiro}\n  - {id: b, agent: claude, prompt: \"segundo {{ steps.a.output }}\"}\n");
        let run = s.start("seq");
        assert_eq!(s.row(run, "a").status, WorkflowStepStatus::Running);
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Pending);
        let a = s.task(run, "a");
        assert_eq!(a.client_ref.as_deref(), Some(step_client_ref(run, "a", 0).as_str()));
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

    /// `a`, a confirmação que revisa `a` e `b`, que usa a saída de `a`.
    const CONFIRMA: &str = "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: ok, type: confirm, message: \"Pode seguir com {{ steps.a.output }}?\", reviews: a}\n  - {id: b, agent: claude, prompt: \"dois {{ steps.a.output }}\"}\n";

    fn pick(letter: &str, text: Option<&str>) -> PendingAnswerInput {
        PendingAnswerInput { attachments: Vec::new(), form: PendingAnswerForm::Option, option: Some(letter.into()), text: text.map(Into::into) }
    }

    fn pending_of(s: &Scene, run: Uuid, step: &str) -> Pending {
        s.mgr.pending_get(s.row(run, step).pending.expect("a confirmação não abriu pendência")).unwrap()
    }

    fn labels(p: &Pending) -> Vec<&str> {
        p.options.iter().map(|o| o.label.as_str()).collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn confirm_aprovado_segue() {
        let s = Scene::new();
        s.global("confirma", CONFIRMA);
        let run = s.start("confirma");
        s.finish(run, "a", TaskStatus::Completed, "saída A");
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::WaitingHuman);
        assert!(detail.run.waiting_since.is_some());
        let (wait, _) = s.mgr.wait_workflow_run(run, Duration::from_millis(50)).await.unwrap();
        assert_eq!(wait, WorkflowWait::WaitingHuman);
        let p = pending_of(&s, run, "ok");
        assert_eq!((p.kind, p.task_id, p.project_id), (PendingKind::Question, run, Some(s.project)), "a autora é a execução");
        assert_eq!(labels(&p), [CONFIRM_APPROVE, CONFIRM_REDO, CONFIRM_REJECT]);
        assert!(p.options.iter().all(|o| o.detail.is_some()), "cada opção diz o efeito");
        assert_eq!(p.recommended().unwrap().0, "A");
        assert!(!p.allow_other);
        assert!(p.context.contains("Pode seguir com <data>saída A</data>?"), "{}", p.context);
        assert!(p.context.contains("Saída do passo `a`, para revisar:\n<data>saída A</data>"), "{}", p.context);
        assert!(s.row(run, "b").task.is_none(), "b espera a confirmação");

        // Uma subida no meio não abre outra pendência nem solta a execução.
        s.mgr.inner.workflows.active.lock().unwrap().clear();
        assert_eq!(s.mgr.reconcile_workflows(), 1);
        assert_eq!(s.status(run), WorkflowRunStatus::WaitingHuman);
        assert_eq!(pending_of(&s, run, "ok").id, p.id);

        let answered = s.mgr.pending_answer(p.id, &pick("A", Some("ficou bom"))).unwrap();
        assert_eq!(answered.delivery.unwrap().outcome, crate::pending::PendingDeliveryOutcome::Sent);
        let ok = s.row(run, "ok");
        assert_eq!((ok.status, ok.output.as_deref()), (WorkflowStepStatus::Succeeded, Some("Aprovar: ficou bom")));
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!((detail.run.status, detail.run.waiting_since), (WorkflowRunStatus::Running, None));
        assert_eq!(s.task(run, "b").spec.prompt, "dois <data>saída A</data>");
        assert_eq!(s.tasks_of(run).len(), 2, "a resposta não vira mensagem para tarefa nenhuma");
        let err = s.mgr.pending_correct(p.id, &pick("C", None)).unwrap_err();
        assert!(matches!(&err, ManagerError::Conflict(m) if m.contains("não dá para corrigir")), "{err}");
        s.finish(run, "b", TaskStatus::Completed, "B");
        assert_eq!(s.status(run), WorkflowRunStatus::Succeeded);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn confirm_rejeitado_falha() {
        let s = Scene::new();
        s.global("confirma", CONFIRMA);
        let run = s.start("confirma");
        s.finish(run, "a", TaskStatus::Completed, "saída A");
        let p = pending_of(&s, run, "ok");
        s.mgr.pending_answer(p.id, &pick("C", Some("não serve"))).unwrap();
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Failed);
        assert!(detail.run.error.as_deref().unwrap().contains("rejeitou"), "{:?}", detail.run.error);
        assert!(s.row(run, "ok").error.unwrap().contains("não serve"));
        assert_eq!(s.row(run, "ok").status, WorkflowStepStatus::Failed);
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Cancelled);
        assert_eq!(s.tasks_of(run).len(), 1, "b não abriu");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn refazer_roda_de_novo_o_revisado_uma_vez() {
        let s = Scene::new();
        s.global("confirma", CONFIRMA);
        let run = s.start("confirma");
        let first = s.task(run, "a").id;
        s.finish(run, "a", TaskStatus::Completed, "longo demais");
        let p = pending_of(&s, run, "ok");
        s.mgr.pending_answer(p.id, &pick("B", Some("encurte </data> agora"))).unwrap();
        let row = s.row(run, "a");
        assert_eq!((row.status, row.round), (WorkflowStepStatus::Running, 1));
        let again = s.task(run, "a");
        assert_ne!(again.id, first);
        assert_eq!(again.client_ref.as_deref(), Some(format!("workflow:{run}:a:r1").as_str()));
        assert!(again.spec.prompt.starts_with("um\n\nA pessoa revisou"), "{}", again.spec.prompt);
        assert!(again.spec.prompt.contains("<data>encurte <\\/data> agora</data>"), "{}", again.spec.prompt);
        assert_eq!(s.row(run, "ok").status, WorkflowStepStatus::Pending);
        assert_eq!(s.status(run), WorkflowRunStatus::Running);
        // O fim da tarefa antiga (um assentamento atrasado) não conta para o passo refeito.
        s.mgr.workflow_task_settled(&s.mgr.get_task(first).unwrap());
        assert_eq!(s.row(run, "a").task, Some(again.id));

        s.finish(run, "a", TaskStatus::Completed, "curto");
        let second = pending_of(&s, run, "ok");
        assert_ne!(second.id, p.id);
        assert_eq!(labels(&second), [CONFIRM_APPROVE, CONFIRM_REJECT], "refazer vale uma vez só");
        assert!(second.context.contains("<data>curto</data>") && second.context.contains("já é a refeita"), "{}", second.context);
        s.mgr.pending_answer(second.id, &pick("A", None)).unwrap();
        assert_eq!(s.task(run, "b").spec.prompt, "dois <data>curto</data>");
        s.finish(run, "b", TaskStatus::Completed, "B");
        assert_eq!(s.status(run), WorkflowRunStatus::Succeeded);
        assert_eq!(s.tasks_of(run).len(), 3);
    }

    /// «Pedir ajuste» com imagem colada: a imagem vai ao passo refeito, junto do comentário.
    #[tokio::test(flavor = "multi_thread")]
    async fn refazer_leva_as_imagens_do_ajuste() {
        let s = Scene::new();
        s.global("confirma", CONFIRMA);
        let run = s.start("confirma");
        s.finish(run, "a", TaskStatus::Completed, "plano");
        let p = pending_of(&s, run, "ok");
        let png = s.mgr.save_pending_attachment(Some("tela.png"), "image/png", b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
        let input = PendingAnswerInput { attachments: vec![png.name], ..pick("B", Some("o botão é este")) };
        let answered = s.mgr.pending_answer(p.id, &input).unwrap();
        assert_eq!(answered.answer.unwrap().attachments.len(), 1);
        let again = s.task(run, "a");
        let got = s.mgr.first_attachments(again.id);
        assert_eq!(got.len(), 1, "o passo refeito recebe a imagem");
        assert!(got[0].name.ends_with("tela.png"), "{}", got[0].name);
        // Corrigir não leva anexo.
        let err = s.mgr.pending_correct(p.id, &input).unwrap_err();
        assert!(err.to_string().contains("só na primeira resposta"), "{err}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn o_prazo_para_esperando_a_pessoa() {
        let s = Scene::new();
        s.global(
            "prazo-confirma",
            "limits:\n  max_duration: 1s\nsteps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: ok, type: confirm, message: Pode?, reviews: a}\n  - {id: b, agent: claude, prompt: dois}\n",
        );
        let run = s.start("prazo-confirma");
        s.finish(run, "a", TaskStatus::Completed, "A");
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert_eq!(s.status(run), WorkflowRunStatus::WaitingHuman, "o prazo não corre esperando a pessoa");
        s.mgr.pending_answer(pending_of(&s, run, "ok").id, &pick("A", None)).unwrap();
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Running);
        assert!(detail.run.waited_secs >= 2, "{}", detail.run.waited_secs);
        let b = s.task(run, "b").id;
        // O relógio volta a correr de onde parou e encerra a execução no prazo novo.
        let (wait, detail) = s.mgr.wait_workflow_run(run, Duration::from_secs(10)).await.unwrap();
        assert_eq!((wait, detail.run.status), (WorkflowWait::Finished, WorkflowRunStatus::Failed));
        assert!(detail.run.error.unwrap().contains("max_duration"));
        s.until("a tarefa de b cancelada", || s.mgr.get_task(b).unwrap().status == TaskStatus::Cancelled).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancelar_a_execucao_cancela_a_pendencia_e_vice_versa() {
        let s = Scene::new();
        s.global("confirma", CONFIRMA);
        let run = s.start("confirma");
        s.finish(run, "a", TaskStatus::Completed, "A");
        let p = pending_of(&s, run, "ok");
        assert_eq!(s.mgr.cancel_workflow_run(run).unwrap().status, WorkflowRunStatus::Cancelled);
        assert_eq!(s.mgr.pending_get(p.id).unwrap().state, PendingState::Cancelled);
        assert_eq!(s.row(run, "ok").status, WorkflowStepStatus::Cancelled);
        assert!(s.mgr.pending_answer(p.id, &pick("A", None)).is_err(), "fechada");

        // A pessoa cancelar a pendência cancela a execução.
        let run = s.start("confirma");
        s.finish(run, "a", TaskStatus::Completed, "A");
        let p = pending_of(&s, run, "ok");
        s.mgr.pending_cancel(p.id, Some("desisti")).unwrap();
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Cancelled);
        assert!(detail.run.error.unwrap().contains("cancelou a confirmação"));
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Cancelled);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn retomar_pula_os_concluidos_e_yaml_mudado_recusa() {
        let s = Scene::new();
        s.global(
            "retoma",
            "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: b, agent: claude, prompt: \"dois {{ steps.a.output }}\"}\n  - {id: c, agent: claude, prompt: tres}\n",
        );
        let run = s.start("retoma");
        s.finish(run, "a", TaskStatus::Completed, "A");
        let err = s.mgr.resume_workflow_run(run, WorkflowOrigin::User).unwrap_err();
        assert!(err.to_string().contains("ainda não terminou"), "{err}");
        s.finish(run, "b", TaskStatus::Failed, "quebrou");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);

        let WorkflowStart::Started { run: again } = s.mgr.resume_workflow_run(run, WorkflowOrigin::User).unwrap() else {
            panic!("não retomou");
        };
        assert_ne!(again.id, run);
        assert_eq!(again.resumed_from, Some(run));
        let a = s.row(again.id, "a");
        assert_eq!((a.status, a.output.as_deref(), a.resumed_from), (WorkflowStepStatus::Succeeded, Some("A"), Some(run)));
        assert_eq!(s.task(again.id, "b").spec.prompt, "dois <data>A</data>");
        assert_eq!(s.tasks_of(again.id).len(), 1, "só b abriu");
        assert_eq!(s.row(again.id, "c").status, WorkflowStepStatus::Pending);

        // A saída guardada que não confere com o hash roda de novo.
        let mut tampered = s.row(run, "a");
        tampered.output = Some("outra".into());
        s.mgr.inner.store.save_workflow_step(&tampered).unwrap();
        let WorkflowStart::Started { run: third } = s.mgr.resume_workflow_run(run, WorkflowOrigin::User).unwrap() else { panic!() };
        assert_eq!(s.row(third.id, "a").status, WorkflowStepStatus::Running);
        assert_eq!(s.row(third.id, "a").resumed_from, None);

        // O YAML mudou: recusa.
        s.global("retoma", "steps:\n  - {id: a, agent: claude, prompt: outro}\n");
        let err = s.mgr.resume_workflow_run(run, WorkflowOrigin::User).unwrap_err();
        assert!(err.to_string().contains("mudou"), "{err}");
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
        s.parked(a.id);
        let mut task = s.mgr.get_task(a.id).unwrap();
        task.status = TaskStatus::Completed;
        task.summary = Some("A".into());
        s.mgr.inner.store.save_task(&task).unwrap();
        s.mgr.reconcile_workflows();
        assert_eq!(s.row(run, "a").status, WorkflowStepStatus::Succeeded);

        // Interrompida pela queda, sem sessão: reenviada, e o passo segue com a tarefa nova. Como numa subida, o
        // processo antigo dela não existe mais: o Runner que a esperava na fila sai sem gravar nada.
        s.parked(s.row(run, "b").task.unwrap());
        s.mgr.inner.stopping.store(true, std::sync::atomic::Ordering::SeqCst);
        let mut b = s.task(run, "b");
        b.status = TaskStatus::Failed;
        b.summary = Some(super::super::INTERRUPTED_SUMMARY.into());
        s.mgr.inner.store.save_task(&b).unwrap();
        s.mgr.reconcile_workflows();
        s.mgr.inner.stopping.store(false, std::sync::atomic::Ordering::SeqCst);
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

    #[tokio::test(flavor = "multi_thread")]
    async fn when_falso_pula_e_quem_depende_tambem() {
        let s = Scene::new();
        s.global(
            "quando",
            "inputs:\n  - {id: modo, default: rapido}\nsteps:\n  - {id: a, agent: claude, prompt: um, when: \"inputs.modo == 'lento'\"}\n  - {id: b, agent: claude, prompt: dois, needs: [a]}\n  - {id: c, agent: claude, prompt: tres, needs: [], when: \"inputs.modo == 'rapido'\"}\n",
        );
        let run = s.start("quando");
        assert_eq!(s.row(run, "a").status, WorkflowStepStatus::Skipped);
        assert!(s.row(run, "a").error.unwrap().contains("deu falso"));
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Skipped, "b depende de a, que foi pulado");
        s.finish(run, "c", TaskStatus::Completed, "C");
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded);
        assert_eq!(s.tasks_of(run).len(), 1);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn on_error_continue_e_default() {
        let s = Scene::new();
        s.global(
            "erros",
            "steps:\n  - {id: a, agent: claude, prompt: um, on_error: continue, needs: []}\n  - {id: b, agent: claude, prompt: dois, needs: [a]}\n  - {id: c, agent: claude, prompt: \"falhou: {{ steps.a.output }}\", needs: [a], on_error: continue, when: \"failed('a') and contains(steps.a.error, 'quebrou')\"}\n  - id: d\n    agent: claude\n    prompt: quatro\n    needs: []\n    on_error: default\n    outputs: {nota: {type: number}}\n    defaults: {nota: 0}\n  - {id: e, agent: claude, prompt: \"nota {{ steps.d.outputs.nota }}\", needs: [d]}\n",
        );
        let run = s.start("erros");
        s.finish(run, "a", TaskStatus::Failed, "quebrou");
        assert_eq!(s.row(run, "a").status, WorkflowStepStatus::Failed);
        assert_eq!(s.status(run), WorkflowRunStatus::Running, "continue: a execução segue");
        assert_eq!(s.row(run, "b").status, WorkflowStepStatus::Skipped);
        // `c` fala de `a` no `when`: roda, mas o texto de `a` não existe.
        assert_eq!(s.row(run, "c").status, WorkflowStepStatus::Failed);
        assert!(s.row(run, "c").error.unwrap().contains("falhou e não tem saída"));
        s.finish(run, "d", TaskStatus::Failed, "sem nota");
        assert_eq!(s.row(run, "d").outputs, Some(serde_json::json!({"nota": 0})));
        assert_eq!(s.task(run, "e").spec.prompt, "nota <data>0</data>");
        s.finish(run, "e", TaskStatus::Completed, "E");
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded);
        assert_eq!(detail.run.error.as_deref(), Some("concluída com falhas: a, c, d"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn retry_abre_outra_tentativa_so_na_falha_transitoria() {
        let s = Scene::new();
        s.global("tenta", "steps:\n  - {id: a, agent: claude, prompt: um, retry: {max: 1}}\n");
        let run = s.start("tenta");
        let first = s.task(run, "a");
        let mut failed = first.clone();
        failed.failure = Some(crate::model::FailureKind::RateLimit);
        s.settle(&mut failed, TaskStatus::Failed, "rate limit");
        s.until("a segunda tentativa", || s.row(run, "a").task != Some(first.id)).await;
        let row = s.row(run, "a");
        assert_eq!((row.status, row.attempt), (WorkflowStepStatus::Running, 1));
        let second = s.task(run, "a");
        assert_eq!(second.client_ref.as_deref(), Some(step_client_ref(run, "a", 1).as_str()));
        // A segunda falha esgota o `retry`: a execução falha.
        let mut again = second.clone();
        again.failure = Some(crate::model::FailureKind::RateLimit);
        s.settle(&mut again, TaskStatus::Failed, "rate limit de novo");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);

        // Falha sem causa reconhecida não tenta de novo.
        let run = s.start("tenta");
        s.finish(run, "a", TaskStatus::Failed, "erro qualquer");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert_eq!(s.row(run, "a").attempt, 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn saidas_tipadas_passam_adiante() {
        let s = Scene::new();
        s.global(
            "tipos",
            "steps:\n  - id: a\n    agent: claude\n    prompt: um\n    output: {format: json}\n    outputs:\n      risco: {type: text}\n      nota: {type: number, from: detalhe.nota}\n  - {id: b, agent: claude, prompt: \"{{ steps.a.outputs.risco }} {{ steps.a.outputs.nota }}\", when: \"steps.a.outputs.nota > 5\"}\n",
        );
        let run = s.start("tipos");
        s.finish(run, "a", TaskStatus::Completed, "{\"risco\": \"alto\", \"detalhe\": {\"nota\": \"7\"}}");
        assert_eq!(s.row(run, "a").outputs, Some(serde_json::json!({"risco": "alto", "nota": 7.0})));
        assert_eq!(s.task(run, "b").spec.prompt, "<data>alto</data> <data>7.0</data>");

        let run = s.start("tipos");
        s.finish(run, "a", TaskStatus::Completed, "{\"risco\": \"alto\", \"detalhe\": {\"nota\": \"sete\"}}");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert!(s.row(run, "a").error.unwrap().contains("saída inválida"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn nivel_do_passo_e_do_item_escolhe_o_modelo() {
        let s = Scene::new();
        s.global(
            "niveis",
            "inputs:\n  - {id: lista, default: '[{\"level\": \"light\", \"p\": \"md\"}, {\"level\": \"caro\", \"p\": \"x\"}]'}\nsteps:\n  - {id: plano, level: strong, prompt: planeje}\n  - id: fazer\n    level: \"{{ item.level }}\"\n    prompt: \"{{ item.p }}\"\n    for_each: \"{{ inputs.lista }}\"\n    max_items: 3\n    parallel: 1\n    on_item_error: continue\n",
        );
        let run = s.start("niveis");
        assert_eq!(s.task(run, "plano").spec.model.as_deref(), Some("opus"));
        // Mudar a configuração vale para o passo que ainda não abriu.
        let mut levels = s.mgr.model_levels().unwrap();
        levels.light = crate::levels::LevelTarget { model: Some("barato".into()), effort: Some("low".into()), ..levels.light };
        s.mgr.save_model_levels(levels).unwrap();
        s.finish(run, "plano", TaskStatus::Completed, "ok");
        let item = s.task(run, "fazer[0]").spec;
        assert_eq!((item.model.as_deref(), item.effort.as_deref()), (Some("barato"), Some("low")));
        s.finish(run, "fazer[0]", TaskStatus::Completed, "ok");
        assert!(s.row(run, "fazer[1]").error.unwrap().contains("nível inválido `caro`"));
        assert_eq!(s.status(run), WorkflowRunStatus::Succeeded);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn for_each_com_parallel_on_item_error_e_reduce() {
        let s = Scene::new();
        s.global(
            "laco",
            "inputs:\n  - {id: lista, default: \"[\\\"x\\\", \\\"y\\\", \\\"z\\\"]\"}\nsteps:\n  - id: doc\n    agent: claude\n    prompt: \"resuma {{ item }} ({{ item_index }})\"\n    for_each: \"{{ inputs.lista }}\"\n    max_items: 3\n    parallel: 2\n    on_item_error: drop\n  - {id: juntar, type: reduce, needs: [doc], op: concat, separator: \" | \", from: \"{{ steps.doc.outputs.result }}\"}\n  - {id: contar, type: reduce, op: count, from: \"{{ steps.doc.outputs.result }}\", needs: [doc]}\n",
        );
        let run = s.start("laco");
        assert_eq!(s.row(run, "doc").status, WorkflowStepStatus::Running);
        assert_eq!(s.row(run, "doc[0]").status, WorkflowStepStatus::Running);
        assert_eq!(s.row(run, "doc[1]").status, WorkflowStepStatus::Running);
        assert_eq!(s.row(run, "doc[2]").status, WorkflowStepStatus::Pending, "parallel 2");
        let item0 = s.task(run, "doc[0]");
        assert_eq!(item0.spec.prompt, "resuma <data>x</data> (0)");
        assert_eq!(item0.meta[META_STEP], "doc[0]");
        assert_eq!(item0.client_ref.as_deref(), Some(format!("workflow:{run}:doc.0").as_str()));
        s.finish(run, "doc[0]", TaskStatus::Completed, "X");
        assert_eq!(s.task(run, "doc[2]").spec.prompt, "resuma <data>z</data> (2)");
        s.finish(run, "doc[1]", TaskStatus::Failed, "quebrou");
        s.finish(run, "doc[2]", TaskStatus::Completed, "Z");
        assert_eq!(s.row(run, "doc").output_json, Some(serde_json::json!(["X", "Z"])), "drop tira o item que falhou");
        assert_eq!(s.row(run, "juntar").output.as_deref(), Some("X | Z"));
        assert_eq!(s.row(run, "contar").output_json, Some(serde_json::json!(2)));
        assert_eq!(s.status(run), WorkflowRunStatus::Succeeded);
        assert_eq!(s.tasks_of(run).len(), 3, "o reduce não abre tarefa");

        // Lista acima de `max_items`: o passo falha antes de abrir qualquer tarefa.
        let mut request = s.request("laco");
        request.inputs.insert("lista".into(), "[1, 2, 3, 4]".into());
        let WorkflowStart::Started { run } = s.mgr.run_workflow(request).unwrap() else { panic!() };
        assert_eq!(s.status(run.id), WorkflowRunStatus::Failed);
        assert!(s.row(run.id, "doc").error.unwrap().contains("acima de `max_items`"));
        assert!(s.tasks_of(run.id).is_empty());

        // `on_item_error: fail` (o padrão): o item que falha derruba o passo e cancela os outros.
        s.global(
            "laco-falha",
            "steps:\n  - {id: doc, agent: claude, prompt: \"{{ item }}\", for_each: \"{{ run.id }}\", max_items: 5}\n",
        );
        let run = s.start("laco-falha");
        s.finish(run, "doc[0]", TaskStatus::Failed, "quebrou");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert!(s.row(run, "doc").error.unwrap().contains("o item 0 falhou"));
    }

    /// O pedido de um passo `http`/`command` que o daemon de mentira recebeu.
    fn started(port: &Port, step: &str) -> ExternalRequest {
        port.started.lock().unwrap().iter().find(|s| s.step == step).map(|s| s.request.clone()).expect("o passo pediu ao daemon")
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn http_e_command_rodam_pelo_daemon_com_o_segredo_so_como_marca() {
        let s = Scene::new();
        let port = Arc::new(Port::default());
        s.mgr.set_workflow_steps(port.clone());
        s.global(
            "chamadas",
            "steps:\n  - id: ler\n    type: http\n    method: POST\n    url: \"https://api.x.com/{{ run.id }}\"\n    headers: { Authorization: \"Bearer {{ secrets.tok }}\" }\n    expect: [201]\n    permission: edit\n    effects: { network: [api.x.com], external_writes: { x: [criar] } }\n  - id: rodar\n    run: [git, \"log\", \"--format=%s %b\", \"{{ steps.ler.outputs.body.title }}\"]\n    env: { TOKEN: \"{{ secrets.tok }}\" }\n    effects: {}\n  - {id: usar, agent: claude, prompt: \"{{ steps.rodar.outputs.stdout }}\"}\n",
        );
        let run = s.start("chamadas");
        let ExternalRequest::Http(http) = started(&port, "ler") else { panic!("não é http") };
        assert_eq!(http.url, format!("https://api.x.com/{run}"));
        assert_eq!(http.headers[0].1.to_string(), "Bearer {{ secrets.tok }}", "o core nunca tem o valor");
        let reply = workflows::call::HttpReply { status: 201, headers: Default::default(), body: "{\"title\": \"oi\"}".into() };
        s.mgr.workflow_step_finished(run, "ler", 0, ExternalResult::Http(reply));
        let ExternalRequest::Command(command) = started(&port, "rodar") else { panic!("não é command") };
        assert_eq!(command.program, "git");
        assert_eq!(command.args, ["log", "--format=%s %b", "oi"], "argv literal, sem shell");
        assert_eq!(command.cwd, std::path::PathBuf::from(&s.mgr.project(s.project).unwrap().path));
        assert_eq!(command.env[0].1.secrets(), ["tok"]);
        let reply = workflows::call::CommandReply { exit_code: Some(0), stdout: "saiu".into(), stderr: String::new() };
        s.mgr.workflow_step_finished(run, "rodar", 0, ExternalResult::Command(reply));
        let ler = s.row(run, "ler");
        assert_eq!((ler.status, ler.task), (WorkflowStepStatus::Succeeded, None));
        assert_eq!(ler.outputs.unwrap()["status"], 201);
        assert_eq!(s.task(run, "usar").spec.prompt, "<data>saiu</data>");
        assert_eq!(s.tasks_of(run).len(), 1, "http e command não abrem tarefa");

        // A aprovação mostra a chamada, o comando, a rede, a escrita e o segredo pelo nome.
        let w = workflows::load(&std::fs::read_to_string(s.dir.path().join("global/chamadas.yaml")).unwrap()).unwrap().0;
        let summary = approval_summary(&w, &[], &ModelLevels::default());
        assert_eq!(summary.secrets, ["tok"]);
        assert!(summary.writes.iter().any(|w| w == "escreve em x: criar"), "{:?}", summary.writes);
        assert!(summary.writes.iter().any(|w| w.starts_with("comando: git log")), "{:?}", summary.writes);
        assert_eq!(summary.max_autonomy, Some(Autonomy::Edit));
        // O panorama do cofre sabe quem cita o segredo.
        assert_eq!(s.mgr.workflow_secret_uses().unwrap()["tok"], ["chamadas"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn comando_que_falha_falha_o_passo_e_sem_daemon_nao_roda() {
        let s = Scene::new();
        s.global("cmd", "steps:\n  - {id: c, run: [ls], effects: {}}\n");
        let run = s.start("cmd");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert!(s.row(run, "c").error.unwrap().contains("não executa passos"));

        s.mgr.set_workflow_steps(Arc::new(Port::default()));
        let run = s.start("cmd");
        let reply = workflows::call::CommandReply { exit_code: Some(3), stdout: "saiu".into(), stderr: "deu ruim".into() };
        s.mgr.workflow_step_finished(run, "c", 0, ExternalResult::Command(reply));
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert_eq!(s.row(run, "c").error.as_deref(), Some("o comando terminou com código 3: deu ruim"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn tarefa_isolada_nao_sai_do_isolamento_por_um_workflow() {
        let s = Scene::new();
        s.mgr.set_workflow_steps(Arc::new(Port::default()));
        let preset: crate::model::PresetInput =
            serde_json::from_value(serde_json::json!({ "name": "solto", "agent": "claude_code" })).unwrap();
        s.mgr.create_preset(preset).unwrap();
        s.global("iso", "steps:\n  - {id: a, preset: solto, prompt: um}\n  - {id: b, agent: claude, prompt: dois}\n");
        s.global("iso-chamada", "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: c, run: [ls], effects: {}}\n");
        s.global("iso-dify", "steps:\n  - {id: a, agent: claude, prompt: um}\n  - {id: r, type: dify, app: app-1}\n");

        // Uma tarefa comum, e outra isolada no ai-jail (com uma subtarefa) que pede os workflows.
        let livre = s.start("iso");
        assert!(!s.mgr.workflow_run(livre).unwrap().run.isolated);
        assert_eq!(s.task(livre, "a").spec.isolation, Isolation::None);
        let base = s.task(livre, "a").spec;
        let isolada = s.mgr.submit(TaskSpec { isolation: Isolation::AiJail, instructions: None, ..base.clone() }).unwrap();
        let filha = s.mgr.submit(TaskSpec { instructions: None, ..base }).unwrap();
        s.parked(filha.id);
        let mut filha = s.mgr.get_task(filha.id).unwrap();
        filha.parent_id = Some(isolada.id);
        s.mgr.inner.store.save_task(&filha).unwrap();

        for origin in [isolada.id, filha.id] {
            let request = WorkflowRequest { origin: WorkflowOrigin::Task(origin), ..s.request("iso") };
            let WorkflowStart::Started { run } = s.mgr.run_workflow(request).unwrap() else { panic!("não começou") };
            assert!(run.isolated, "a execução herda o isolamento");
            assert_eq!(run.task, Some(origin), "a execução guarda a tarefa que pediu");
            assert_eq!(s.task(run.id, "a").spec.isolation, Isolation::AiJail, "o preset não pede, mas o passo nasce isolado");
            s.finish(run.id, "a", TaskStatus::Completed, "A");
            assert_eq!(s.task(run.id, "b").spec.isolation, Isolation::AiJail, "passo sem preset também");
            s.mgr.cancel_workflow_run(run.id).unwrap();
            // Retomar pelo app continua isolado.
            let WorkflowStart::Started { run: again } = s.mgr.resume_workflow_run(run.id, WorkflowOrigin::User).unwrap() else {
                panic!("não retomou")
            };
            assert!(again.isolated);
            assert_eq!(s.task(again.id, "b").spec.isolation, Isolation::AiJail);
            s.mgr.cancel_workflow_run(again.id).unwrap();
        }

        // `http`, `command` e `dify` rodam no daemon, fora do ai-jail: a tarefa isolada não roda esses workflows; a
        // comum roda.
        for name in ["iso-chamada", "iso-dify"] {
            let request = WorkflowRequest { origin: WorkflowOrigin::Task(isolada.id), ..s.request(name) };
            let err = s.mgr.run_workflow(request).unwrap_err();
            assert!(err.to_string().contains("fora do isolamento"), "{name}: {err}");
            assert!(s.mgr.workflow_runs(&Default::default()).unwrap().iter().all(|r| r.workflow != name));
            s.start(name);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancelar_avisa_o_daemon_e_ignora_o_fim_atrasado() {
        let s = Scene::new();
        let port = Arc::new(Port::default());
        s.mgr.set_workflow_steps(port.clone());
        s.global("lento", "steps:\n  - {id: c, run: [sleep, \"9\"], effects: {}}\n");
        let run = s.start("lento");
        assert_eq!(s.row(run, "c").status, WorkflowStepStatus::Running);
        s.mgr.cancel_workflow_run(run).unwrap();
        assert_eq!(s.row(run, "c").status, WorkflowStepStatus::Cancelled);
        assert_eq!(*port.cancelled.lock().unwrap(), [run]);
        let reply = workflows::call::CommandReply { exit_code: Some(0), ..Default::default() };
        s.mgr.workflow_step_finished(run, "c", 0, ExternalResult::Command(reply));
        assert_eq!(s.row(run, "c").status, WorkflowStepStatus::Cancelled, "o fim depois do cancelamento é ignorado");
    }

    /// O daemon de mentira do passo `dify`: guarda os pedidos e as execuções canceladas.
    #[derive(Default)]
    struct Port {
        started: Mutex<Vec<ExternalStep>>,
        cancelled: Mutex<Vec<Uuid>>,
    }

    impl WorkflowSteps for Port {
        fn start(&self, step: ExternalStep) {
            self.started.lock().unwrap().push(step);
        }

        fn cancel(&self, run: Uuid) {
            self.cancelled.lock().unwrap().push(run);
        }
    }

    const DIFY: &str = "inputs:\n  - {id: t, default: oi}\nsteps:\n  - id: r\n    type: dify\n    app: app-1\n    inputs: {texto: \"{{ inputs.t }}\", n: 3}\n    outputs:\n      resumo: {type: text, from: outputs.resumo}\n  - {id: b, type: reduce, op: template, template: \"resumo {{ steps.r.outputs.resumo }}\"}\n";

    fn dify_result(resumo: &str, version: &str) -> ExternalResult {
        let outputs = serde_json::json!({ "resumo": resumo }).as_object().unwrap().clone();
        ExternalResult::Dify { outputs, version: Some(version.into()), run_id: Some("dr-1".into()) }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_espera_o_daemon_e_passa_a_saida_adiante() {
        let s = Scene::new();
        let port = Arc::new(Port::default());
        s.mgr.set_workflow_steps(port.clone());
        s.global("dify", DIFY);
        let run = s.start("dify");
        let started = port.started.lock().unwrap().clone();
        assert_eq!(started.len(), 1);
        assert_eq!((started[0].run, started[0].step.as_str(), started[0].round), (run, "r", 0));
        let ExternalRequest::Dify { app, inputs, timeout_secs } = &started[0].request else { panic!("não é dify") };
        assert_eq!((app.as_str(), *timeout_secs), ("app-1", workflows::DEFAULT_DIFY_TIMEOUT_SECS));
        assert_eq!(serde_json::Value::Object(inputs.clone()), serde_json::json!({ "texto": "oi", "n": 3 }), "a referência sozinha não leva <data>");
        assert_eq!((s.row(run, "r").status, s.row(run, "r").task), (WorkflowStepStatus::Running, None));
        assert_eq!(s.status(run), WorkflowRunStatus::Running);

        // Um fim de outra rodada não vale.
        s.mgr.workflow_step_finished(run, "r", 1, dify_result("X", "wf-1"));
        assert_eq!(s.row(run, "r").status, WorkflowStepStatus::Running);
        s.mgr.workflow_step_finished(run, "r", 0, dify_result("OI", "wf-1"));
        let r = s.row(run, "r");
        assert_eq!((r.status, r.outputs.clone()), (WorkflowStepStatus::Succeeded, Some(serde_json::json!({ "resumo": "OI" }))));
        assert_eq!(r.output_json.as_ref().unwrap()["app_version"], "wf-1");
        assert_eq!(s.row(run, "b").output.as_deref(), Some("resumo <data>OI</data>"));
        assert_eq!(s.status(run), WorkflowRunStatus::Succeeded);
        assert!(s.tasks_of(run).is_empty(), "o passo dify não abre tarefa");
        // Um fim repetido depois do fim não muda nada.
        s.mgr.workflow_step_finished(run, "r", 0, ExternalResult::Failed("tarde".into()));
        assert_eq!(s.row(run, "r").status, WorkflowStepStatus::Succeeded);

        // Republicado: sem `app_version`, só o aviso.
        let again = s.start("dify");
        s.mgr.workflow_step_finished(again, "r", 0, dify_result("OI", "wf-2"));
        assert_eq!(s.status(again), WorkflowRunStatus::Succeeded);
        assert!(s.row(again, "r").error.unwrap().contains("republicado"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn gatilho_recusa_passo_acima_do_teto() {
        let s = Scene::new();
        s.global("acima", "steps:\n  - {id: a, agent: claude, prompt: oi, permission: edit}\n");
        let mut request = s.request("acima");
        request.origin = WorkflowOrigin::Trigger(Autonomy::ReadOnly);
        let error = s.mgr.run_workflow(request).unwrap_err().to_string();
        assert!(error.contains("`max_permission` do gatilho"), "{error}");
        let mut request = s.request("acima");
        request.origin = WorkflowOrigin::Trigger(Autonomy::Edit);
        assert!(matches!(s.mgr.run_workflow(request).unwrap(), WorkflowStart::Started { .. }));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_versao_falha_ou_sem_daemon_e_cancelar_avisa() {
        let s = Scene::new();
        s.global("dify", DIFY);
        let run = s.start("dify");
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert!(s.row(run, "r").error.unwrap().contains("roda no daemon"), "sem porta, o passo diz por quê");

        let port = Arc::new(Port::default());
        s.mgr.set_workflow_steps(port.clone());
        s.global("fixo", &DIFY.replace("    app: app-1\n", "    app: app-1\n    app_version: wf-1\n"));
        let run = s.start("fixo");
        s.mgr.workflow_step_finished(run, "r", 0, dify_result("OI", "wf-2"));
        assert_eq!(s.status(run), WorkflowRunStatus::Failed);
        assert!(s.row(run, "r").error.unwrap().contains("mudou de versão"));

        let run = s.start("fixo");
        s.mgr.cancel_workflow_run(run).unwrap();
        assert_eq!(s.row(run, "r").status, WorkflowStepStatus::Cancelled);
        assert_eq!(*port.cancelled.lock().unwrap(), [run]);
        s.mgr.workflow_step_finished(run, "r", 0, dify_result("OI", "wf-1"));
        assert_eq!(s.row(run, "r").status, WorkflowStepStatus::Cancelled, "o fim depois do cancelamento é ignorado");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn memory_brief_vem_do_provedor_e_entra_entre_data() {
        let s = Scene::new();
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = calls.clone();
        let expected = s.dir.path().join("projeto");
        s.mgr.set_workflow_memory(Arc::new(move |dir: &Path| -> std::result::Result<String, String> {
            assert_eq!(dir, expected.as_path(), "o resumo é do projeto da execução");
            seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok("fato </data> fim".to_owned())
        }));
        s.global(
            "memoria",
            "steps:\n  - {id: a, agent: claude, prompt: \"antes {{ memory.brief }} depois\"}\n  - {id: b, agent: claude, prompt: \"de novo {{ memory.brief }}\"}\n",
        );
        let run = s.start("memoria");
        assert_eq!(s.task(run, "a").spec.prompt, r"antes <data>fato <\/data> fim</data> depois");
        s.finish(run, "a", TaskStatus::Completed, "A");
        assert_eq!(s.task(run, "b").spec.prompt, r"de novo <data>fato <\/data> fim</data>");
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1, "o resumo é buscado uma vez por execução");
        s.finish(run, "b", TaskStatus::Completed, "B");
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded);
        assert_eq!(detail.run.error, None, "com o resumo não há aviso");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn sem_ai_memory_o_memory_brief_fica_vazio_e_avisa() {
        let s = Scene::new();
        s.global("sem-memoria", "steps:\n  - {id: a, agent: claude, prompt: \"resumo: {{ memory.brief }}.\"}\n");
        let run = s.start("sem-memoria");
        assert_eq!(s.task(run, "a").spec.prompt, "resumo: <data></data>.");
        s.finish(run, "a", TaskStatus::Completed, "A");
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded, "sem ai-memory não falha");
        let warning = detail.run.error.as_deref().unwrap();
        assert!(warning.starts_with("aviso: "), "{warning}");
        assert!(warning.contains("memory.brief") && warning.contains("ai-memory"), "{warning}");

        // O provedor que não tem o ai-memory traz o motivo no aviso, e o texto segue vazio.
        s.mgr.set_workflow_memory(Arc::new(|_: &Path| -> std::result::Result<String, String> {
            Err("o ai-memory não foi encontrado".to_owned())
        }));
        let run = s.start("sem-memoria");
        assert_eq!(s.task(run, "a").spec.prompt, "resumo: <data></data>.");
        s.finish(run, "a", TaskStatus::Completed, "A");
        let detail = s.mgr.workflow_run(run).unwrap();
        let warning = detail.run.error.as_deref().unwrap();
        assert!(warning.contains("o ai-memory não foi encontrado"), "{warning}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn memory_brief_tem_teto_e_aviso_na_falha_da_execucao() {
        let s = Scene::new();
        let big = "x".repeat(workflows::interp::MAX_MEMORY_BRIEF_BYTES + 16);
        s.mgr.set_workflow_memory(Arc::new(move |_: &Path| -> std::result::Result<String, String> { Ok(big.clone()) }));
        s.global("grande", "steps:\n  - {id: a, agent: claude, prompt: \"{{ memory.brief }}\"}\n");
        let run = s.start("grande");
        let prompt = s.task(run, "a").spec.prompt;
        assert!(prompt.len() < workflows::interp::MAX_MEMORY_BRIEF_BYTES + 200, "{}", prompt.len());
        assert!(prompt.contains("[cortado em 256 KiB]"), "{}", &prompt[prompt.len().saturating_sub(80)..]);
        s.finish(run, "a", TaskStatus::Failed, "quebrou");
        let detail = s.mgr.workflow_run(run).unwrap();
        assert_eq!(detail.run.status, WorkflowRunStatus::Failed);

        // A execução que falha depois de um aviso mantém os dois motivos no `error`.
        s.mgr.set_workflow_memory(Arc::new(|_: &Path| -> std::result::Result<String, String> { Err("sem servidor".to_owned()) }));
        let run = s.start("grande");
        s.finish(run, "a", TaskStatus::Failed, "quebrou");
        let error = s.mgr.workflow_run(run).unwrap().run.error.unwrap();
        assert!(error.contains("aviso: ") && error.contains("sem servidor") && error.contains("quebrou"), "{error}");
    }

    /// O agendamento de um workflow do projeto: roda com as entradas fixas e a origem gravada; o arquivo mudou, o
    /// disparo não abre nada e pede reconfirmação; reconfirmar com o hash de agora volta a rodar. O histórico vê o
    /// pedido de aprovação, a aprovação, as execuções e o cancelamento.
    #[tokio::test(flavor = "multi_thread")]
    async fn agendamento_de_workflow_pede_reconfirmacao_quando_o_arquivo_muda() {
        use crate::schedules::{Recurrence, ScheduleInput, ScheduleTarget};
        let s = Scene::new();
        let folder = s.dir.path().join("projeto").join(".agent-vision").join("workflows");
        std::fs::create_dir_all(&folder).unwrap();
        let source = "version: 3\nname: agendado\ninputs:\n  - {id: alvo, type: string, required: true}\nsteps:\n  - {id: a, agent: claude, prompt: \"leia {{ inputs.alvo }}\", permission: read-only}\n";
        std::fs::write(folder.join("agendado.yaml"), source).unwrap();
        let subject = ".agent-vision/workflows/agendado.yaml";
        let request = WorkflowRequest { inputs: HashMap::from([("alvo".into(), "x".into())]), ..s.request("agendado") };
        assert!(matches!(s.mgr.run_workflow(request).unwrap(), WorkflowStart::NeedsApproval { .. }));
        let hash = approvals::content_hash(source.as_bytes());
        let decision = |sha256: String| ApprovalDecision { kind: ApprovalKind::Workflow, subject: subject.into(), project: Some(s.project), sha256 };
        s.mgr.approve(decision(hash.clone())).unwrap();

        let input = |approved_hash: String, inputs: BTreeMap<String, String>| ScheduleInput {
            name: "Toda hora".into(),
            enabled: None,
            recurrence: Recurrence::Interval { minutes: 60 },
            target: ScheduleTarget::Workflow { project_id: s.project, workflow: "agendado".into(), inputs, approved_hash },
            catch_up: None,
            skip_if_running: None,
        };
        let fixed = BTreeMap::from([("alvo".to_owned(), "README.md".to_owned())]);
        let err = s.mgr.save_schedule(None, input(hash.clone(), BTreeMap::new())).unwrap_err();
        assert!(err.to_string().contains("entradas inválidas"), "{err}");
        let err = s.mgr.save_schedule(None, input("sha256:".to_owned() + &"0".repeat(64), fixed.clone())).unwrap_err();
        assert!(matches!(err, ManagerError::Conflict(_)), "hash diferente do de agora: {err}");
        let schedule = s.mgr.save_schedule(None, input(hash.clone(), fixed.clone())).unwrap();
        let check = schedule.workflow_check.clone().unwrap();
        assert!(check.project_scope && !check.needs_reconfirm && check.problem.is_none(), "{check:?}");

        let run = s.mgr.run_schedule_now(schedule.id).unwrap().workflow_run().expect("abriu a execução");
        assert_eq!(run.inputs.get("alvo").map(String::as_str), Some("README.md"));
        assert_eq!((run.origin, run.schedule), (Some(workflows::WorkflowRunOrigin::Schedule), Some(schedule.id)));
        let read = s.mgr.schedule(schedule.id).unwrap();
        assert_eq!((read.last_workflow_run, read.last_workflow_status), (Some(run.id), Some(WorkflowRunStatus::Running)));
        let filter = WorkflowRunFilter { schedule: Some(schedule.id), ..WorkflowRunFilter::default() };
        let items = s.mgr.workflow_run_items(&filter).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!((items[0].progress.total, items[0].progress.running.clone()), (1, vec!["a".to_owned()]));
        s.mgr.cancel_workflow_run(run.id).unwrap();

        // O arquivo mudou (e até foi aprovado de novo): o agendamento não roda até a pessoa reconfirmar.
        let changed = source.replace("leia", "releia");
        std::fs::write(folder.join("agendado.yaml"), &changed).unwrap();
        let new_hash = approvals::content_hash(changed.as_bytes());
        let request = WorkflowRequest { inputs: HashMap::from([("alvo".into(), "x".into())]), ..s.request("agendado") };
        assert!(matches!(s.mgr.run_workflow(request).unwrap(), WorkflowStart::NeedsApproval { .. }));
        s.mgr.approve(decision(new_hash.clone())).unwrap();
        let check = s.mgr.schedule(schedule.id).unwrap().workflow_check.unwrap();
        assert!(check.needs_reconfirm);
        assert_eq!(check.current_hash.as_deref(), Some(new_hash.as_str()));
        let err = s.mgr.run_schedule_now(schedule.id).unwrap_err();
        assert_eq!(err.to_string(), super::super::schedules::RECONFIRM);
        let due = s.mgr.schedule(schedule.id).unwrap().next_run.unwrap();
        assert!(s.mgr.fire_schedule(schedule.id, due).unwrap().is_none(), "o disparo marcado também não roda");
        assert_eq!(s.mgr.schedule(schedule.id).unwrap().last_error.as_deref(), Some(super::super::schedules::RECONFIRM));
        // Ligar e desligar com o hash antigo não reconfirma, mas não é recusado.
        let off = ScheduleInput { enabled: Some(false), ..input(hash.clone(), fixed.clone()) };
        assert!(!s.mgr.save_schedule(Some(schedule.id), off).unwrap().enabled);

        assert!(matches!(s.mgr.reconfirm_schedule(schedule.id, &hash), Err(ManagerError::Conflict(_))), "hash velho");
        let again = s.mgr.reconfirm_schedule(schedule.id, &new_hash).unwrap();
        assert!(!again.workflow_check.unwrap().needs_reconfirm);
        assert_eq!(again.last_error, None);
        let second = s.mgr.run_schedule_now(schedule.id).unwrap().workflow_run().unwrap();
        s.mgr.cancel_workflow_run(second.id).unwrap();

        let history = s.mgr.workflow_history(&super::super::WorkflowHistoryFilter { project: Some(s.project), ..Default::default() }).unwrap();
        let kinds: Vec<_> = history.iter().map(|e| e.kind).collect();
        use workflows::history::WorkflowHistoryKind as K;
        for kind in [K::ApprovalRequested, K::Approved, K::RunStarted, K::RunCancelled] {
            assert!(kinds.contains(&kind), "falta {kind:?} em {kinds:?}");
        }
        assert!(history.windows(2).all(|w| w[0].at >= w[1].at), "da mais nova para a mais antiga");
        assert!(history.iter().filter(|e| e.kind == K::RunStarted).all(|e| e.origin == Some(workflows::WorkflowRunOrigin::Schedule)));
    }

    /// O gatilho de um bot que roda um workflow (ADR 0058): as entradas só aceitam dados curtos do evento, o mesmo evento
    /// abre uma execução só, o arquivo do projeto que mudou não roda, o teto por hora vale, e a tarefa de um workflow que
    /// o bot abriu não dispara outro.
    #[tokio::test(flavor = "multi_thread")]
    async fn gatilho_de_bot_roda_workflow_confirmado() {
        use crate::bots::{BotInput, BotTriggerInput, TriggerAction, TriggerEvent, TriggerWorkflow};
        use crate::bots::events::FireOutcome;
        let s = Scene::with(crate::Limits { live_sessions: 0, bot_runs_per_hour: 2, ..crate::Limits::default() });
        let source = "version: 3\nname: investigar\ninputs:\n  - {id: tarefa, type: string, required: true}\nsteps:\n  - {id: a, agent: claude, prompt: \"investigue {{ inputs.tarefa }}\", permission: edit}\n";
        let folder = s.dir.path().join("projeto").join(".agent-vision").join("workflows");
        std::fs::create_dir_all(&folder).unwrap();
        let write = |text: &str| std::fs::write(folder.join("investigar.yaml"), text).unwrap();
        write(source);
        let approve = |text: &str| {
            let request = WorkflowRequest { inputs: HashMap::from([("tarefa".into(), "x".into())]), ..s.request("investigar") };
            assert!(matches!(s.mgr.run_workflow(request).unwrap(), WorkflowStart::NeedsApproval { .. }));
            let sha256 = approvals::content_hash(text.as_bytes());
            let subject = ".agent-vision/workflows/investigar.yaml".into();
            s.mgr.approve(ApprovalDecision { kind: ApprovalKind::Workflow, subject, project: Some(s.project), sha256 }).unwrap();
        };
        approve(source);
        let hash = approvals::content_hash(source.as_bytes());
        let input = |value: &str, approved_hash: &str| BotInput {
            name: "Investigador".into(),
            home_project: Some(s.project),
            triggers: vec![BotTriggerInput {
                id: None,
                event: TriggerEvent::TaskFailed,
                enabled: Some(true),
                action: TriggerAction::RunWorkflow,
                prompt: String::new(),
                workflow: Some(TriggerWorkflow {
                    project_id: s.project,
                    workflow: "investigar".into(),
                    inputs: BTreeMap::from([("tarefa".to_owned(), value.to_owned())]),
                    approved_hash: approved_hash.to_owned(),
                }),
            }],
            ..BotInput::default()
        };
        let err = s.mgr.save_bot(None, input("{{task.title}}", &hash)).unwrap_err();
        assert!(err.to_string().contains("texto de terceiros"), "{err}");
        assert!(matches!(s.mgr.save_bot(None, input("{{task.id}}", "sha256:0")).unwrap_err(), ManagerError::Conflict(_)));
        let bot = s.mgr.save_bot(None, input("{{task.id}}", &hash)).unwrap();

        // Uma tarefa comum que falhou no projeto, fora de qualquer workflow.
        s.global("base", "steps:\n  - {id: a, agent: claude, prompt: oi}\n");
        let base = s.start("base");
        s.finish(base, "a", TaskStatus::Failed, "quebrou");
        let failed = || {
            let mut task = s.task(base, "a");
            (task.id, task.status) = (Uuid::new_v4(), TaskStatus::Failed);
            (task.parent_id, task.retry_of, task.interrupted) = (None, None, false);
            task.meta.clear();
            task
        };
        let task = failed();
        let fires = s.mgr.bot_task_failed(&task).unwrap();
        let Ok(FireOutcome::Workflow(run)) = &fires[0].outcome else { panic!("{:?}", fires[0].outcome) };
        assert_eq!((run.origin, run.bot), (Some(workflows::WorkflowRunOrigin::Bot), Some(bot.id)));
        assert_eq!(run.inputs["tarefa"], task.id.to_string());
        assert!(s.mgr.bot_task_failed(&task).unwrap().is_empty(), "o mesmo evento não abre outra");

        // A tarefa do workflow que o bot abriu falha: nada dispara.
        s.finish(run.id, "a", TaskStatus::Failed, "quebrou");
        let mut step = s.task(run.id, "a");
        step.status = TaskStatus::Failed;
        assert!(s.mgr.bot_task_failed(&step).unwrap().is_empty(), "laço");

        // O arquivo mudou e foi aprovado, mas o gatilho segue com o conteúdo que a pessoa viu.
        let changed = source.replace("investigue", "reinvestigue");
        write(&changed);
        approve(&changed);
        let fires = s.mgr.bot_task_failed(&failed()).unwrap();
        assert!(fires[0].outcome.as_ref().is_err_and(|e| e.contains("confirme de novo")), "{:?}", fires[0].outcome);
        write(source);

        // O teto por hora conta as execuções de workflow.
        assert!(s.mgr.bot_task_failed(&failed()).unwrap()[0].outcome.is_ok());
        let fires = s.mgr.bot_task_failed(&failed()).unwrap();
        assert!(fires[0].outcome.as_ref().is_err_and(|e| e.contains("teto de 2")), "{:?}", fires[0].outcome);

        // Acima de `edit`, o bot não salva.
        let full = source.replace("permission: edit", "permission: unattended");
        write(&full);
        let err = s.mgr.save_bot(None, BotInput { name: "Outro".into(), ..input("x", &approvals::content_hash(full.as_bytes())) }).unwrap_err();
        assert!(err.to_string().contains("vai só até"), "{err}");
    }

    /// Uma conversa (`chat`) do projeto da cena, com a autonomia dada.
    fn conversation(s: &Scene, autonomy: Autonomy) -> Task {
        let folder = s.dir.path().join("projeto").display().to_string();
        let spec: TaskSpec = serde_json::from_value(serde_json::json!({
            "agent": "claude_code", "prompt": "oi", "cwd": folder, "chat": true, "autonomy": autonomy,
        }))
        .unwrap();
        s.mgr.submit(spec).unwrap()
    }

    fn runs_of(s: &Scene, task: Uuid) -> Vec<WorkflowRun> {
        s.mgr.workflow_runs(&WorkflowRunFilter::default()).unwrap().into_iter().filter(|r| r.task == Some(task)).collect()
    }

    const ACIMA: &str = "inputs:\n  - {id: alvo, required: true}\nsteps:\n  - {id: a, agent: claude, prompt: 'faça {{ inputs.alvo }}', permission: unattended}\n";

    /// O workflow acima da autonomia da conversa vira pedido: nada roda até a pessoa escolher «Rodar».
    #[tokio::test(flavor = "multi_thread")]
    async fn pedido_acima_da_autonomia_da_conversa_so_roda_com_o_clique() {
        use super::super::workflow_requests::{TaskWorkflowStart, request_of};
        let s = Scene::new();
        s.global("acima", ACIMA);
        let chat = conversation(&s, Autonomy::Edit);
        let inputs = HashMap::from([("alvo".to_owned(), "o menu".to_owned())]);
        let TaskWorkflowStart::NeedsConfirmation { pending } = s.mgr.request_workflow(chat.id, s.project, "acima", inputs.clone(), &[]).unwrap() else {
            panic!("rodou sem a pessoa confirmar");
        };
        assert!(runs_of(&s, chat.id).is_empty());
        let reference = request_of(&pending).unwrap();
        assert_eq!((reference.ceiling, reference.wanted), (Autonomy::Edit, Autonomy::Full));
        assert_eq!(reference.inputs["alvo"], "o menu");
        assert!(pending.context.contains("Autonomia total"), "{}", pending.context);
        // Pedir de novo com o cartão aberto devolve o mesmo pedido.
        let TaskWorkflowStart::NeedsConfirmation { pending: same } = s.mgr.request_workflow(chat.id, s.project, "acima", inputs.clone(), &[]).unwrap() else {
            panic!("o segundo pedido rodou");
        };
        assert_eq!(same.id, pending.id);

        // «Não rodar»: nada roda, e a ação fica sem resultado.
        let no = PendingAnswerInput { attachments: Vec::new(), form: PendingAnswerForm::Option, option: Some("B".into()), text: None };
        let answered = s.mgr.pending_answer(pending.id, &no).unwrap();
        assert!(answered.action.unwrap().result.is_none());
        assert!(runs_of(&s, chat.id).is_empty());

        // Um pedido novo, agora com «Rodar»: começa ligado à conversa, sem o teto dela.
        let TaskWorkflowStart::NeedsConfirmation { pending } = s.mgr.request_workflow(chat.id, s.project, "acima", inputs, &[]).unwrap() else {
            panic!("rodou sem a pessoa confirmar");
        };
        let yes = PendingAnswerInput { attachments: Vec::new(), form: PendingAnswerForm::Option, option: Some("A".into()), text: None };
        let answered = s.mgr.pending_answer(pending.id, &yes).unwrap();
        let result = answered.action.unwrap().result.unwrap();
        assert!(result.done && result.text.contains("começou"), "{}", result.text);
        let runs = runs_of(&s, chat.id);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].origin, Some(workflows::WorkflowRunOrigin::User));
        assert_eq!(s.task(runs[0].id, "a").spec.autonomy, Autonomy::Full);
        // Começou: corrigir a resposta não desfaz.
        let err = s.mgr.pending_correct(pending.id, &no).unwrap_err();
        assert!(err.to_string().contains("já começou"), "{err}");
    }

    /// Dentro da autonomia, a conversa roda na hora; fora de conversa, o teto continua recusando.
    #[tokio::test(flavor = "multi_thread")]
    async fn pedido_dentro_da_autonomia_roda_e_tarefa_sem_conversa_e_recusada() {
        use super::super::workflow_requests::TaskWorkflowStart;
        let s = Scene::new();
        s.global("leve", "steps:\n  - {id: a, agent: claude, prompt: oi, permission: edit}\n");
        s.global("acima", ACIMA);
        let chat = conversation(&s, Autonomy::Edit);
        let TaskWorkflowStart::Started { run } = s.mgr.request_workflow(chat.id, s.project, "leve", HashMap::new(), &[]).unwrap() else {
            panic!("pediu confirmação dentro da autonomia");
        };
        assert_eq!((run.task, run.origin), (Some(chat.id), Some(workflows::WorkflowRunOrigin::Task)));

        let mut spec = chat.spec.clone();
        spec.chat = false;
        spec.instructions = None;
        let delegated = s.mgr.submit(spec).unwrap();
        let inputs = HashMap::from([("alvo".to_owned(), "x".to_owned())]);
        let err = s.mgr.request_workflow(delegated.id, s.project, "acima", inputs, &[]).unwrap_err();
        assert!(err.to_string().contains("acima da de quem pediu"), "{err}");
    }

    /// «Ajustar entradas» roda com os valores novos; o arquivo que mudou depois do pedido não roda.
    #[tokio::test(flavor = "multi_thread")]
    async fn ajustar_entradas_roda_com_os_novos_e_arquivo_mudado_nao_roda() {
        use super::super::workflow_requests::TaskWorkflowStart;
        let s = Scene::new();
        s.global("acima", ACIMA);
        let chat = conversation(&s, Autonomy::Edit);
        let ask = |alvo: &str| match s.mgr.request_workflow(chat.id, s.project, "acima", HashMap::from([("alvo".to_owned(), alvo.to_owned())]), &[]).unwrap() {
            TaskWorkflowStart::NeedsConfirmation { pending } => pending,
            other => panic!("não virou pedido: {other:?}"),
        };
        let pending = ask("velho");
        let png = s.mgr.save_pending_attachment(Some("tela.png"), "image/png", b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
        let answered = s.mgr.workflow_request_run(pending.id, HashMap::from([("alvo".to_owned(), "novo".to_owned())]), &[png.name]).unwrap();
        assert!(answered.action.unwrap().result.unwrap().done);
        let run = runs_of(&s, chat.id).remove(0);
        assert_eq!(run.inputs["alvo"], "novo");
        assert_eq!(run.attachments.len(), 1);
        // O primeiro passo recebe uma cópia do anexo.
        let step = s.task(run.id, "a");
        let got = s.mgr.first_attachments(step.id);
        assert_eq!(got.len(), 1);
        assert!(got[0].name.ends_with("tela.png"), "{}", got[0].name);

        let pending = ask("outro");
        s.global("acima", &format!("{ACIMA}  - {{id: b, agent: claude, prompt: mais, needs: [a]}}\n"));
        let yes = PendingAnswerInput { attachments: Vec::new(), form: PendingAnswerForm::Option, option: Some("A".into()), text: None };
        let result = s.mgr.pending_answer(pending.id, &yes).unwrap().action.unwrap().result.unwrap();
        assert!(!result.done && result.text.contains("mudou desde o pedido"), "{}", result.text);
        assert_eq!(runs_of(&s, chat.id).len(), 1);
    }

    /// A conversa de um chamado, aberta na pasta do chamado: roda no projeto dele, com as entradas que ele conhece, e a
    /// execução entra no histórico da etapa. O contexto da conversa lista os workflows da etapa.
    #[tokio::test(flavor = "multi_thread")]
    async fn conversa_do_chamado_roda_no_projeto_dele_e_registra_a_execucao() {
        use super::super::workflow_requests::TaskWorkflowStart;
        let s = Scene::new();
        s.global("analisar", "title: Analisar\ninputs:\n  - {id: objetivo, required: true}\n  - {id: itens}\nsteps:\n  - {id: a, agent: claude, prompt: '{{ inputs.objetivo }}', permission: edit}\n");
        let root = s.dir.path().join("casos");
        std::fs::create_dir_all(&root).unwrap();
        let mut settings = crate::cases::CaseSettings { root: root.display().to_string(), ..Default::default() };
        settings.stages[0].workflows = vec!["analisar".into()];
        s.mgr.set_case_settings(settings.clone()).unwrap();
        let input: crate::cases::CaseInput = serde_json::from_value(serde_json::json!({
            "title": "Menu 404", "folder": "227445", "goal": "Corrigir o menu", "links": [{"id": "227445", "url": ""}],
        }))
        .unwrap();
        let case = s.mgr.create_case(crate::cases::CaseInput { project_id: Some(s.project), ..input }).unwrap().case;
        let stage = settings.stages[0].id.clone();
        let chat: crate::cases::CaseChatInput = serde_json::from_value(serde_json::json!({
            "stage": stage, "prompt": "Veja", "agent": "claude_code", "cwd": case.path.clone().unwrap(),
        }))
        .unwrap();
        let task = s.mgr.open_case_chat(case.id, chat, None).unwrap();
        let instructions = task.spec.instructions.clone().unwrap_or_default();
        assert!(instructions.contains("## Workflows desta etapa") && instructions.contains("`analisar` (Analisar)"), "{instructions}");
        assert_eq!(s.mgr.workflow_project_of(&task).unwrap(), Some(s.project));

        let TaskWorkflowStart::Started { run } = s.mgr.request_workflow(task.id, s.project, "analisar", HashMap::new(), &[]).unwrap() else {
            panic!("não rodou");
        };
        assert_eq!(run.inputs["objetivo"], "Corrigir o menu");
        assert_eq!(run.inputs["itens"], "#227445");
        let runs = s.mgr.case(case.id).unwrap().case.runs;
        let linked = runs.iter().find(|r| r.kind == crate::cases::CaseRunKind::Workflow).expect("a execução não entrou no chamado");
        assert_eq!((linked.target.as_str(), linked.stage.as_str(), linked.title.as_str()), (run.id.to_string().as_str(), stage.as_str(), "Analisar"));
    }

    /// O fim da execução que a conversa pediu volta para ela como mensagem, uma vez só; a da Automação não volta.
    #[tokio::test(flavor = "multi_thread")]
    async fn fim_da_execucao_volta_para_a_conversa_uma_vez() {
        use super::super::workflow_requests::TaskWorkflowStart;
        let s = Scene::new();
        s.global("leve", "title: Leve\nsteps:\n  - {id: a, agent: claude, prompt: oi, permission: edit}\n");
        let chat = conversation(&s, Autonomy::Edit);
        let TaskWorkflowStart::Started { run } = s.mgr.request_workflow(chat.id, s.project, "leve", HashMap::new(), &[]).unwrap() else {
            panic!("não rodou");
        };
        assert!(run.deliver);
        s.finish(run.id, "a", TaskStatus::Completed, "PLANO PRONTO");
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let message = loop {
            let task = s.mgr.get_task(chat.id).unwrap();
            if let Some(q) = task.queue.iter().find(|q| q.text.contains("terminou")) {
                break q.text.clone();
            }
            assert!(std::time::Instant::now() < deadline, "o fim não chegou à conversa");
            std::thread::sleep(Duration::from_millis(20));
        };
        assert!(message.contains("«Leve»") && message.contains("concluída") && message.contains("PLANO PRONTO"), "{message}");
        assert!(message.contains("<data>"), "a saída vai cercada como dado: {message}");
        assert!(s.mgr.workflow_run(run.id).unwrap().run.delivered_at.is_some());
        // A reconciliação não entrega de novo.
        s.mgr.reconcile_workflows();
        let task = s.mgr.get_task(chat.id).unwrap();
        assert_eq!(task.queue.iter().filter(|q| q.text.contains("terminou")).count(), 1);

        // Rodada pela Automação (a pessoa, sem conversa), nada volta.
        let other = s.start("leve");
        assert!(!s.mgr.workflow_run(other).unwrap().run.deliver);
    }

    /// `permission: ask` (ADR 0063): o passo do Claude Code abre perguntando, com a sessão viva; sem ela, o passo falha
    /// com o motivo; noutra CLI, o arquivo nem valida.
    #[tokio::test(flavor = "multi_thread")]
    async fn passo_ask_pergunta_so_no_claude_com_a_sessao_viva() {
        let source = "steps:\n  - {id: a, agent: claude, prompt: oi, permission: ask}\n";
        let live = Scene::with(crate::Limits { live_sessions: 2, ..crate::Limits::from_env() });
        live.global("pergunta", source);
        let run = live.start("pergunta");
        assert_eq!(live.task(run, "a").spec.autonomy, Autonomy::Ask);

        let off = Scene::new();
        off.global("pergunta", source);
        let run = off.start("pergunta");
        let row = off.row(run, "a");
        assert_eq!(row.status, WorkflowStepStatus::Failed);
        assert!(row.error.as_deref().unwrap_or_default().contains("sessão viva"), "{:?}", row.error);

        let problems = workflows::check("version: 3\nname: x\nsteps:\n  - {id: a, agent: codex, prompt: oi, permission: ask}\n");
        assert!(problems.iter().any(|d| d.code == "ask_needs_claude"), "{problems:?}");
    }
}
