//! Os tipos de um workflow, no subconjunto aceito hoje: `version` 2 ou 3, `name`, `title`, `description`, `inputs`,
//! `limits`, os gatilhos de entrada `on: dify`, os passos `agent`, `confirm`, `reduce` e `dify` (ADR 0044) e o
//! controle de fluxo da etapa 4b, comum a todo passo (`when`, `retry`, `on_error` com `defaults`, `outputs` tipadas e
//! `for_each`).
//!
//! O passo `dify` e o gatilho `on: dify` só são **descritos** aqui: o core não tem rede. Quem chama o Dify é o daemon
//! (`crates/daemon/src/dify/`), pela porta [`crate::manager::WorkflowSteps`], e quem ouve os gatilhos também
//! (`crates/daemon/src/dify/hooks.rs`), que usa [`DifyTrigger::map`] para montar as entradas.
//!
//! Os valores já vêm com os padrões aplicados pelo parser (`permission` só leitura, `output.format` texto,
//! `on_reject` falha). Durações ficam em segundos. A posição de cada valor no arquivo fica em [`Workflow::pos`],
//! pelo caminho do campo (`steps[1].prompt`), para a validação e as telas apontarem a linha.

use std::collections::HashMap;

use serde::Serialize;

use crate::model::{AgentKind, Autonomy};

/// Versões do formato aceitas.
pub const VERSIONS: [u32; 2] = [2, 3];
/// Passos ao mesmo tempo quando `limits.max_parallel` não diz.
pub const DEFAULT_MAX_PARALLEL: usize = 2;
/// O maior `limits.max_parallel` aceito.
pub const MAX_PARALLEL: usize = 4;
/// O maior `max_items` de um `for_each`.
pub const MAX_FOR_EACH_ITEMS: u32 = 200;
/// O maior `retry.max`.
pub const MAX_RETRY_ATTEMPTS: u32 = 10;
/// O maior `retry.factor`.
pub const MAX_RETRY_FACTOR: f64 = 10.0;
/// A maior espera entre tentativas, em segundos (`retry.wait` e `retry.max_wait`).
pub const MAX_RETRY_WAIT_SECS: u64 = 600;
/// A soma das esperas de um passo, em segundos.
pub const MAX_RETRY_TOTAL_SECS: u64 = 1800;
/// Caracteres de uma condição (`when`, `where`).
pub const MAX_CONDITION_CHARS: usize = 500;
/// Saídas tipadas de um passo.
pub const MAX_OUTPUTS: usize = 32;
/// O prazo de um passo `dify` sem `timeout`, em segundos.
pub const DEFAULT_DIFY_TIMEOUT_SECS: u64 = 120;
/// O maior `timeout` de um passo `dify`, em segundos.
pub const MAX_DIFY_TIMEOUT_SECS: u64 = 3600;
/// Entradas de um passo `dify`.
pub const MAX_DIFY_INPUTS: usize = 50;
/// O maior id de app do Dify (o mesmo teto da configuração do daemon).
pub const MAX_DIFY_APP_ID: usize = 60;
/// Gatilhos de entrada num workflow.
pub const MAX_TRIGGERS: usize = 8;
/// A maior espera (`wait`) de um gatilho, em segundos.
pub const MAX_TRIGGER_WAIT_SECS: u64 = 300;
/// O maior texto que um campo do evento vira numa entrada, em bytes.
pub const MAX_EVENT_VALUE_BYTES: usize = 64 * 1024;

/// Posição no arquivo, a partir de 1. Linha 0 = desconhecida.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
pub struct Pos {
    pub line: u32,
    pub col: u32,
}

impl Pos {
    pub const NONE: Pos = Pos { line: 0, col: 0 };
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Workflow {
    pub version: u32,
    /// Nome do arquivo, sem a extensão: minúsculas, dígitos e hífen.
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub inputs: Vec<Input>,
    pub limits: Limits,
    /// Os gatilhos de entrada (`on: dify`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub triggers: Vec<DifyTrigger>,
    pub steps: Vec<Step>,
    /// Onde está cada valor, pelo caminho do campo.
    #[serde(skip)]
    pub(crate) positions: HashMap<String, Pos>,
}

impl Workflow {
    /// A posição do campo `path` (`steps[1].prompt`); sem ela, a do campo mais próximo acima (`steps[1]`).
    pub fn pos(&self, path: &str) -> Pos {
        let mut path = path;
        loop {
            if let Some(pos) = self.positions.get(path) {
                return *pos;
            }
            match path.rfind(['.', '[']) {
                Some(cut) => path = &path[..cut],
                None => return Pos::NONE,
            }
        }
    }

    /// O índice do passo `id` (o primeiro, se houver repetido).
    pub fn step_index(&self, id: &str) -> Option<usize> {
        self.steps.iter().position(|s| s.id == id)
    }

    pub fn step(&self, id: &str) -> Option<&Step> {
        self.steps.iter().find(|s| s.id == id)
    }

    pub fn input(&self, id: &str) -> Option<&Input> {
        self.inputs.iter().find(|i| i.id == id)
    }

    pub fn trigger(&self, id: &str) -> Option<&DifyTrigger> {
        self.triggers.iter().find(|t| t.id == id)
    }

    /// O maior teto de autonomia que os passos de agent pedem.
    pub fn max_permission(&self) -> Permission {
        self.steps.iter().filter_map(Step::agent).map(|a| a.permission).max().unwrap_or_default()
    }
}

/// Um gatilho de entrada `on: dify` (ADR 0044): o Dify chama `POST /hooks/v1/<id>` no listener do daemon com um
/// evento JSON, que vira as `inputs` pelo mapa.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct DifyTrigger {
    /// O id do gatilho, que vai na URL: minúsculas, dígitos e hífen, até 64.
    pub id: String,
    /// O mapa: a entrada do workflow e a referência ao evento (`{{ event.<caminho> }}`), na ordem do arquivo.
    pub inputs: Vec<(String, String)>,
    /// Quanto o disparo espera a execução terminar antes de responder, em segundos. Sem ele, responde logo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait_secs: Option<u64>,
    /// O teto de autonomia: um passo acima dele faz o disparo ser recusado.
    pub max_permission: Permission,
}

impl DifyTrigger {
    /// O caminho no evento de uma referência `{{ event.a.b }}` (`["a", "b"]`), ou o motivo da recusa. Cada pedaço tem
    /// só letras, dígitos, `_` e `-` (um número anda numa lista).
    pub fn event_path(expr: &str) -> Result<Vec<String>, String> {
        let inner = expr
            .trim()
            .strip_prefix("{{")
            .and_then(|rest| rest.strip_suffix("}}"))
            .map(str::trim)
            .ok_or_else(|| format!("escreva uma referência só, como `{{{{ event.campo }}}}` (veio `{}`)", expr.trim()))?;
        let path = inner.strip_prefix("event.").ok_or_else(|| format!("`{inner}` não começa com `event.`"))?;
        let segs: Vec<String> = path.split('.').map(str::to_owned).collect();
        let valid = |s: &String| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if segs.len() > 16 || !segs.iter().all(valid) {
            return Err(format!("`{inner}` não é um caminho simples do evento (letras, dígitos, `_` e `-`, separados por `.`)"));
        }
        Ok(segs)
    }

    /// As entradas da execução a partir do evento (dado de fora, não confiável): só as entradas declaradas que não
    /// são caminho; texto entra como está, número e booleano como texto, lista e objeto em JSON; `null`, campo que
    /// falta ou valor acima de [`MAX_EVENT_VALUE_BYTES`] é recusado com o motivo.
    pub fn map(&self, workflow: &Workflow, event: &serde_json::Value) -> Result<HashMap<String, String>, String> {
        let mut out = HashMap::new();
        for (target, expr) in &self.inputs {
            let input = workflow.input(target).ok_or_else(|| format!("a entrada `{target}` não existe no workflow"))?;
            if input.kind == InputKind::Path {
                return Err(format!("a entrada `{target}` é um caminho e não vem de evento"));
            }
            let path = Self::event_path(expr)?;
            let value = super::interp::walk(event, &path).map_err(|_| format!("o evento não tem `event.{}`", path.join(".")))?;
            let text = match value {
                serde_json::Value::Null => return Err(format!("`event.{}` é nulo", path.join("."))),
                serde_json::Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            if text.len() > MAX_EVENT_VALUE_BYTES {
                return Err(format!("`event.{}` passa de {} KiB", path.join("."), MAX_EVENT_VALUE_BYTES / 1024));
            }
            out.insert(target.clone(), text);
        }
        Ok(out)
    }
}

/// Um campo do formulário de execução.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Input {
    pub id: String,
    /// A pergunta mostrada no formulário.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(rename = "type")]
    pub kind: InputKind,
    pub required: bool,
    /// Padrão como texto (`true`/`false` num `bool`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
    /// As opções de um `choice`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InputKind {
    /// Uma linha de texto.
    #[default]
    String,
    /// Texto de várias linhas.
    Text,
    /// Um caminho de arquivo ou pasta.
    Path,
    /// Uma das `choices`.
    Choice,
    Bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Limits {
    /// Prazo da execução inteira, em segundos (o tempo esperando uma pessoa não conta).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_duration_secs: Option<u64>,
    /// Passos que rodam ao mesmo tempo, de 1 a [`MAX_PARALLEL`]; fora disso a validação recusa.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_parallel: Option<i64>,
}

impl Limits {
    /// Quantos passos rodam juntos: o escrito, dentro do intervalo, ou [`DEFAULT_MAX_PARALLEL`].
    pub fn parallel(&self) -> usize {
        match self.max_parallel {
            Some(n) => n.clamp(1, MAX_PARALLEL as i64) as usize,
            None => DEFAULT_MAX_PARALLEL,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Step {
    /// Identificador usado em `needs` e nas referências `{{ steps.<id>... }}`.
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// De quem o passo depende. `None` em todos os passos: cada um depende do anterior. Com `needs` em algum, o
    /// workflow é um grafo, e o passo sem `needs` não depende de ninguém.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needs: Option<Vec<String>>,
    /// A condição para rodar, avaliada quando o passo fica pronto; falsa, o passo fica `skipped`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry: Option<Retry>,
    pub on_error: OnError,
    /// As saídas fixas de `on_error: default`, pelo nome.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub defaults: Option<serde_json::Map<String, serde_json::Value>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub outputs: Vec<OutputDecl>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub for_each: Option<ForEach>,
    #[serde(flatten)]
    pub kind: StepKind,
}

impl Default for Step {
    fn default() -> Self {
        Step {
            id: String::new(),
            name: None,
            needs: None,
            when: None,
            retry: None,
            on_error: OnError::Fail,
            defaults: None,
            outputs: Vec::new(),
            for_each: None,
            kind: StepKind::Agent(AgentStep::default()),
        }
    }
}

/// `retry: { max, wait, factor, max_wait, on }`: até `max` novas tentativas, com espera `wait * factor^(n-1)`,
/// limitada a `max_wait`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Retry {
    pub max: u32,
    pub wait_secs: u64,
    pub factor: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_wait_secs: Option<u64>,
    /// As causas que repetem; vazio = `transient` e `timeout`.
    pub on: Vec<RetryCause>,
}

impl Retry {
    /// A espera antes da tentativa `n` (a partir de 1), em segundos, sem variação aleatória.
    pub fn wait(&self, n: u32) -> u64 {
        let ceiling = self.max_wait_secs.unwrap_or(MAX_RETRY_WAIT_SECS).min(MAX_RETRY_WAIT_SECS) as f64;
        let wait = self.wait_secs as f64 * self.factor.max(1.0).powi(n.saturating_sub(1) as i32);
        if wait.is_finite() { wait.min(ceiling) as u64 } else { ceiling as u64 }
    }

    /// A soma das esperas das `max` tentativas.
    pub fn total(&self) -> u64 {
        (1..=self.max).map(|n| self.wait(n)).sum()
    }

    /// Se a causa repete.
    pub fn covers(&self, cause: RetryCause) -> bool {
        if self.on.is_empty() { true } else { self.on.contains(&cause) }
    }
}

/// O que faz um passo tentar de novo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RetryCause {
    /// Limite de uso, sobrecarga ou rede do provedor.
    Transient,
    /// O passo passou do `timeout`.
    Timeout,
}

/// O que a execução faz quando o passo falha.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OnError {
    /// A execução falha (o padrão).
    #[default]
    Fail,
    /// O passo fica `failed` e a execução segue; quem depende dele é pulado, salvo um `when` que fala dele.
    Continue,
    /// O passo fica `failed` e entrega as saídas fixas de `defaults`.
    Default,
}

/// Uma saída tipada (`outputs: { nome: { type, of, from, schema } }`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OutputDecl {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: ValueType,
    /// O tipo dos itens de uma `list`; sem ele, texto.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub of: Option<ValueType>,
    /// O caminho no JSON da resposta (passo com `format: json`); sem ele, o próprio nome.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<serde_json::Value>,
}

/// O tipo de um valor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ValueType {
    Text,
    Number,
    Bool,
    Json,
    List,
}

impl ValueType {
    pub fn as_str(self) -> &'static str {
        match self {
            ValueType::Text => "text",
            ValueType::Number => "number",
            ValueType::Bool => "bool",
            ValueType::Json => "json",
            ValueType::List => "list",
        }
    }
}

/// O laço: o passo roda uma vez por item da lista `from`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ForEach {
    /// A referência à lista, como `{{ steps.x.outputs.y }}`.
    pub from: String,
    /// Obrigatório, até [`MAX_FOR_EACH_ITEMS`]; a lista maior falha antes de abrir qualquer tarefa.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_items: Option<i64>,
    /// Itens ao mesmo tempo (padrão 1, até [`MAX_PARALLEL`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parallel: Option<i64>,
    pub on_item_error: ItemError,
}

impl ForEach {
    pub fn workers(&self) -> usize {
        self.parallel.unwrap_or(1).clamp(1, MAX_PARALLEL as i64) as usize
    }
}

/// O que o laço faz quando um item falha.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemError {
    /// O passo falha (o padrão).
    #[default]
    Fail,
    /// O item vira `null` na lista e o passo segue.
    Continue,
    /// O item sai da lista e o passo segue.
    Drop,
}

impl Step {
    pub fn agent(&self) -> Option<&AgentStep> {
        match &self.kind {
            StepKind::Agent(a) => Some(a),
            _ => None,
        }
    }

    pub fn confirm(&self) -> Option<&ConfirmStep> {
        match &self.kind {
            StepKind::Confirm(c) => Some(c),
            _ => None,
        }
    }

    pub fn reduce(&self) -> Option<&ReduceStep> {
        match &self.kind {
            StepKind::Reduce(r) => Some(r),
            _ => None,
        }
    }

    pub fn dify(&self) -> Option<&DifyStep> {
        match &self.kind {
            StepKind::Dify(d) => Some(d),
            _ => None,
        }
    }

    /// Se o passo tem saída que outro pode citar (agent e reduce; a confirmação não tem).
    pub fn has_output(&self) -> bool {
        !matches!(self.kind, StepKind::Confirm(_))
    }

    /// Os nomes que `steps.<id>.outputs.<nome>` alcança: os declarados e, no laço e no redutor, `result`.
    pub fn output_names(&self) -> Vec<&str> {
        let mut names: Vec<&str> = self.outputs.iter().map(|o| o.name.as_str()).collect();
        if (self.for_each.is_some() || self.reduce().is_some()) && !names.contains(&"result") {
            names.push("result");
        }
        names
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StepKind {
    /// Uma tarefa numa CLI de agent.
    Agent(AgentStep),
    /// Uma pergunta à pessoa: aprovar, refazer ou rejeitar.
    Confirm(ConfirmStep),
    /// Junta saídas de outros passos sem modelo.
    Reduce(ReduceStep),
    /// Roda um app do Dify (no daemon, que tem rede).
    Dify(DifyStep),
}

/// O passo `type: dify`: roda o app publicado `app` pela Service API, com as `inputs`, e entrega as saídas do app em
/// `outputs` (`from: outputs.<campo>`). A saída guardada é o JSON `{ "outputs": {...}, "app_version": ... }`.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct DifyStep {
    /// O id do app no Dify.
    pub app: String,
    /// A versão publicada exigida (o id do workflow publicado do app): outra versão falha o passo. Sem ela, o passo só
    /// avisa quando o app foi republicado desde a última execução.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_version: Option<String>,
    /// As entradas do app, pelo nome da variável no Dify. Um texto é montado com as referências `{{ ... }}`; uma
    /// referência sozinha (`"{{ steps.x.outputs.y }}"`) entra com o tipo do valor; número e booleano entram como estão.
    pub inputs: Vec<(String, serde_json::Value)>,
    /// O prazo da chamada, em segundos; sem ele, [`DEFAULT_DIFY_TIMEOUT_SECS`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_secs: Option<u64>,
}

impl DifyStep {
    /// O prazo da chamada, dentro do teto.
    pub fn timeout(&self) -> u64 {
        self.timeout_secs.unwrap_or(DEFAULT_DIFY_TIMEOUT_SECS).clamp(1, MAX_DIFY_TIMEOUT_SECS)
    }
}

/// O caminho de uma saída do passo `dify` no JSON guardado: o `from` escrito (`outputs.<campo>`) ou, sem ele,
/// `outputs.<nome>`.
pub fn dify_output_path(decl: &OutputDecl) -> String {
    decl.from.clone().unwrap_or_else(|| format!("outputs.{}", decl.name))
}

/// Id de app do Dify: `[A-Za-z0-9_-]`, de 1 a [`MAX_DIFY_APP_ID`].
pub fn valid_dify_app(app: &str) -> bool {
    (1..=MAX_DIFY_APP_ID).contains(&app.len()) && app.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// O passo `type: reduce`.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ReduceStep {
    pub op: ReduceOp,
    /// As referências (`{{ steps.x.outputs.y }}`), uma por item; uma só, que dá uma lista, vale pelos itens dela.
    pub from: Vec<String>,
    /// O separador do `concat` (padrão: quebra de linha).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub separator: Option<String>,
    /// O caminho do `pick`, como `a.b`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// O texto do `template`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    /// A condição do `filter`, sobre cada `item`.
    #[serde(rename = "where", skip_serializing_if = "Option::is_none")]
    pub filter: Option<String>,
}

/// As operações do `reduce`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReduceOp {
    /// Os itens como texto, unidos pelo separador.
    #[default]
    Concat,
    /// Os objetos mesclados em ordem (o último vence).
    Merge,
    /// A lista dos itens.
    Collect,
    /// Quantos itens.
    Count,
    /// O valor no caminho `path` de cada item (ou do único valor).
    Pick,
    /// O texto `template` montado com as referências.
    Template,
    /// Os itens em que a condição `where` é verdadeira.
    Filter,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct AgentStep {
    /// A CLI. Sem ela, vale a do `preset`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentKind>,
    /// Nome do preset de onde vêm agent, modelo, instruções e teto de custo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// O teto de autonomia do passo.
    pub permission: Permission,
    /// O pedido, com as referências `{{ ... }}`.
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_secs: Option<u64>,
    /// Roda numa worktree própria.
    pub worktree: bool,
    pub output: Output,
}

/// O teto de autonomia de um passo. A tarefa nunca recebe mais que isso.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Permission {
    #[default]
    ReadOnly,
    Edit,
    /// Sem ninguém para aprovar nada: `full`.
    Unattended,
}

impl Permission {
    /// Como o arquivo escreve.
    pub fn as_str(self) -> &'static str {
        match self {
            Permission::ReadOnly => "read-only",
            Permission::Edit => "edit",
            Permission::Unattended => "unattended",
        }
    }

    pub fn autonomy(self) -> Autonomy {
        match self {
            Permission::ReadOnly => Autonomy::ReadOnly,
            Permission::Edit => Autonomy::Edit,
            Permission::Unattended => Autonomy::Full,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Output {
    pub format: OutputFormat,
    /// JSON Schema que a saída `json` precisa cumprir.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<serde_json::Value>,
    /// Teto de caracteres da saída guardada.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_chars: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputFormat {
    #[default]
    Text,
    Json,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ConfirmStep {
    /// A pergunta, com as referências `{{ ... }}`.
    pub message: String,
    /// O passo cuja saída a pessoa revisa.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reviews: Option<String>,
    pub on_reject: OnReject,
}

/// O que acontece quando a pessoa rejeita.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OnReject {
    /// A execução falha.
    #[default]
    Fail,
}
