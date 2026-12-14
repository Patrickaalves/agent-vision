//! Os tipos de um workflow, no subconjunto aceito hoje (etapa 4a): `version` 2 ou 3, `name`, `title`,
//! `description`, `inputs`, `limits` e os passos `agent` e `confirm`.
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
    #[serde(flatten)]
    pub kind: StepKind,
}

impl Step {
    pub fn agent(&self) -> Option<&AgentStep> {
        match &self.kind {
            StepKind::Agent(a) => Some(a),
            StepKind::Confirm(_) => None,
        }
    }

    pub fn confirm(&self) -> Option<&ConfirmStep> {
        match &self.kind {
            StepKind::Confirm(c) => Some(c),
            StepKind::Agent(_) => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StepKind {
    /// Uma tarefa numa CLI de agent.
    Agent(AgentStep),
    /// Uma pergunta à pessoa: aprovar, refazer ou rejeitar.
    Confirm(ConfirmStep),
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
