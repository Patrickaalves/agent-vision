//! As execuções de um workflow e de cada passo, como ficam no banco (`store/workflows.rs`) e chegam ao app.
//!
//! A saída de um passo é guardada com teto ([`MAX_STEP_OUTPUT_BYTES`]): o texto é cortado numa fronteira de
//! caractere e o JSON que passa do teto não é guardado (`truncated` diz que houve corte). O hash da saída é o do
//! que ficou guardado, então quem retoma confere a saída pelo próprio banco.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// Teto da saída guardada de um passo, no texto e no JSON (cada um).
pub const MAX_STEP_OUTPUT_BYTES: usize = 256 * 1024;

/// O hash (SHA-256, em hexadecimal) de um texto: o do YAML de uma execução, o da saída de um passo.
pub fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Uma execução de workflow.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct WorkflowRun {
    pub id: Uuid,
    /// O `name` do workflow.
    pub workflow: String,
    /// SHA-256 do YAML que rodou: a retomada recusa se o arquivo mudou.
    pub hash: String,
    /// O projeto em cuja pasta a execução roda.
    pub project: Uuid,
    /// As entradas, já com os padrões.
    #[serde(default)]
    pub inputs: BTreeMap<String, String>,
    pub status: WorkflowRunStatus,
    pub started_at: DateTime<Utc>,
    #[serde(default)]
    pub finished_at: Option<DateTime<Utc>>,
    /// Por que falhou, foi cancelada ou parou.
    #[serde(default)]
    pub error: Option<String>,
}

impl WorkflowRun {
    /// Uma execução nova, `running`, do YAML `source`.
    pub fn new(workflow: impl Into<String>, source: &str, project: Uuid, inputs: BTreeMap<String, String>) -> Self {
        WorkflowRun {
            id: Uuid::new_v4(),
            workflow: workflow.into(),
            hash: sha256_hex(source),
            project,
            inputs,
            status: WorkflowRunStatus::Running,
            started_at: Utc::now(),
            finished_at: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum WorkflowRunStatus {
    Running,
    Succeeded,
    Failed,
    Cancelled,
    /// Esperando a resposta de uma pessoa (passo `confirm`); o prazo não corre.
    WaitingHuman,
    /// Parada pelo teto de custo.
    HaltedBudget,
}

impl WorkflowRunStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            WorkflowRunStatus::Running => "running",
            WorkflowRunStatus::Succeeded => "succeeded",
            WorkflowRunStatus::Failed => "failed",
            WorkflowRunStatus::Cancelled => "cancelled",
            WorkflowRunStatus::WaitingHuman => "waiting_human",
            WorkflowRunStatus::HaltedBudget => "halted_budget",
        }
    }

    /// Se a execução acabou (não volta a rodar sozinha; retomar é uma execução nova).
    pub fn is_finished(self) -> bool {
        !matches!(self, WorkflowRunStatus::Running | WorkflowRunStatus::WaitingHuman)
    }
}

/// Um passo dentro de uma execução. A chave é (`run`, `step`): gravar de novo o mesmo passo substitui.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct WorkflowStepRun {
    pub run: Uuid,
    /// O `id` do passo no YAML.
    pub step: String,
    pub status: WorkflowStepStatus,
    /// A tarefa que executa o passo (passo `agent`).
    #[serde(default)]
    pub task: Option<Uuid>,
    /// A saída em texto, com teto.
    #[serde(default)]
    pub output: Option<String>,
    /// A saída lida como JSON (`output.format: json`), se coube no teto.
    #[serde(default)]
    #[ts(type = "unknown")]
    pub output_json: Option<serde_json::Value>,
    /// SHA-256 da saída guardada (texto e JSON).
    #[serde(default)]
    pub output_hash: Option<String>,
    /// A saída passou do teto e foi cortada.
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub started_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub finished_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub error: Option<String>,
    /// Tentativas repetidas pelo `retry` até agora (0: a primeira).
    #[serde(default)]
    pub attempt: u32,
    /// As saídas tipadas (`outputs`), um objeto pelo nome; no laço e no `reduce`, também `result`.
    #[serde(default)]
    #[ts(type = "unknown")]
    pub outputs: Option<serde_json::Value>,
}

impl WorkflowStepRun {
    /// Um passo ainda não começado.
    pub fn pending(run: Uuid, step: impl Into<String>) -> Self {
        WorkflowStepRun {
            run,
            step: step.into(),
            status: WorkflowStepStatus::Pending,
            task: None,
            output: None,
            output_json: None,
            output_hash: None,
            truncated: false,
            started_at: None,
            finished_at: None,
            error: None,
            attempt: 0,
            outputs: None,
        }
    }

    /// Guarda a saída com o teto e o hash do que ficou.
    pub fn set_output(&mut self, text: &str, json: Option<serde_json::Value>) {
        let mut cut = text.len();
        let mut truncated = false;
        if cut > MAX_STEP_OUTPUT_BYTES {
            cut = MAX_STEP_OUTPUT_BYTES;
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            truncated = true;
        }
        let output = text[..cut].to_owned();
        let json = json.filter(|j| {
            let fits = j.to_string().len() <= MAX_STEP_OUTPUT_BYTES;
            truncated |= !fits;
            fits
        });
        // O tamanho do texto vai antes: texto «a» com JSON «b» não colide com texto «ab» sem JSON.
        let mut hasher = Sha256::new();
        hasher.update((output.len() as u64).to_le_bytes());
        hasher.update(output.as_bytes());
        if let Some(json) = &json {
            hasher.update(json.to_string().as_bytes());
        }
        self.output_hash = Some(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect());
        self.output = Some(output);
        self.output_json = json;
        self.truncated = truncated;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum WorkflowStepStatus {
    Pending,
    Running,
    Succeeded,
    Failed,
    /// Não rodou (a execução falhou ou foi retomada e o passo já estava feito).
    Skipped,
    Cancelled,
}

impl WorkflowStepStatus {
    /// Se o passo acabou.
    pub fn is_finished(self) -> bool {
        !matches!(self, WorkflowStepStatus::Pending | WorkflowStepStatus::Running)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saida_grande_e_cortada_e_o_hash_e_do_que_ficou() {
        let mut step = WorkflowStepRun::pending(Uuid::new_v4(), "a");
        step.set_output("ok", Some(serde_json::json!({"x": 1})));
        assert!(!step.truncated);
        let hash = step.output_hash.clone().unwrap();

        let mut other = WorkflowStepRun::pending(Uuid::new_v4(), "b");
        other.set_output("ok", None);
        assert_ne!(other.output_hash.unwrap(), hash, "o JSON entra no hash");

        let big = "é".repeat(MAX_STEP_OUTPUT_BYTES);
        step.set_output(&big, Some(serde_json::Value::String(big.clone())));
        assert!(step.truncated);
        assert!(step.output.as_ref().unwrap().len() <= MAX_STEP_OUTPUT_BYTES);
        assert!(step.output_json.is_none(), "JSON acima do teto não é guardado");
    }
}
