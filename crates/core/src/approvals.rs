//! Aprovação por conteúdo: nada que um arquivo de fora traga (workflow, app, fonte de loja) age antes de o usuário
//! aprovar **aquele conteúdo exato**. Generaliza o resumo SHA-256 dos plugins (ADR 0011). Os tipos e as regras puras
//! ficam aqui; a gravação em `store/approvals.rs` e as operações em `manager/approvals.rs`.
//!
//! # Regras
//!
//! - **O conteúdo é o hash** ([`content_hash`]): SHA-256 dos bytes com o fim de linha normalizado para `\n` (`\r\n` e
//!   `\r` sozinho viram `\n`), então o mesmo arquivo salvo no Windows e no Linux tem o mesmo hash. Qualquer outro byte
//!   muda o hash e pede aprovação de novo. Não é assinatura: diz se é o que o usuário viu, não quem fez.
//! - **Onde vale** ([`repo_key`]): pela pasta comum do repositório (`git2`), a aprovação dada na pasta principal vale
//!   em todas as worktrees dele, na mesma subpasta. Fora de git, vale só para a pasta. Sem projeto, é global.
//! - **Política por projeto** ([`ApprovalPolicy`], em `settings`): `ask` (padrão) pede aprovação, `never` recusa
//!   sempre (mesmo o que já foi aprovado) e `always` aprova sem perguntar. A decisão é [`decide`].
//! - **Workflow da pasta global de dados é confiável:** quem escreve ali é o próprio usuário.
//! - **Aprovar exige o hash que o usuário viu**: se o conteúdo pendente mudou entre a tela e o clique, é conflito.
//!   Aprovar é decisão humana, só pela rota do token mestre; MCP e token de tarefa nunca aprovam.
//! - **O resumo é o que foi mostrado** ([`ApprovalSummary`]): passos, CLIs, autonomia máxima, escritas e segredos
//!   pedidos pelo nome (nunca o valor). Vem de conteúdo não confiável, então é limitado em [`ApprovalSummary::normalized`].

use std::path::Path;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::model::Autonomy;

/// Caracteres do `subject` (caminho relativo ou id).
pub const MAX_SUBJECT: usize = 500;
/// Itens de cada lista do resumo.
pub const MAX_SUMMARY_ITEMS: usize = 200;
/// Caracteres de cada texto do resumo.
pub const MAX_SUMMARY_TEXT: usize = 300;

/// O que pede aprovação.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum ApprovalKind {
    Workflow,
    App,
    /// Fonte de loja (de onde vêm os apps).
    Source,
}

impl ApprovalKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ApprovalKind::Workflow => "workflow",
            ApprovalKind::App => "app",
            ApprovalKind::Source => "source",
        }
    }
}

/// A política de aprovação de um projeto.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum ApprovalPolicy {
    /// Pede aprovação de cada conteúdo novo.
    #[default]
    Ask,
    /// Recusa tudo que pediria aprovação, mesmo o que já foi aprovado.
    Never,
    /// Aprova sem perguntar.
    Always,
}

/// Onde a aprovação vale ([`repo_key`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum ApprovalScope {
    /// Na pasta do repositório principal e nas worktrees dele.
    Repo,
    /// Só na pasta (fora de git).
    Folder,
    /// Sem projeto (app ou fonte instalados para todos).
    Global,
}

/// O estado de uma aprovação.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum ApprovalState {
    /// Pedida e ainda sem decisão.
    Pending,
    Approved,
    Revoked,
}

/// Um passo como foi mostrado na aprovação.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ApprovalStep {
    pub name: String,
    /// A CLI do passo (`claude`, `codex`...), quando ele roda em uma.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli: Option<String>,
    /// O teto de autonomia que o passo declara.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub autonomy: Option<Autonomy>,
}

/// O que o usuário viu ao aprovar. `clis` e `max_autonomy` saem dos passos ([`ApprovalSummary::normalized`]).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ApprovalSummary {
    /// Nome para mostrar (o título do workflow ou do app).
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub steps: Vec<ApprovalStep>,
    #[serde(default)]
    pub clis: Vec<String>,
    /// A maior autonomia entre os passos (`ask` conta como `full`, como no teto por projeto).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_autonomy: Option<Autonomy>,
    /// Escritas declaradas (pastas, arquivos, destinos).
    #[serde(default)]
    pub writes: Vec<String>,
    /// Segredos pedidos, só pelo nome.
    #[serde(default)]
    pub secrets: Vec<String>,
}

impl ApprovalSummary {
    /// O resumo limpo: textos sem controles e cortados, listas sem repetidos e limitadas, e `clis`/`max_autonomy`
    /// recalculados a partir dos passos (o que veio neles é ignorado).
    pub fn normalized(self) -> Self {
        let steps: Vec<ApprovalStep> = self
            .steps
            .into_iter()
            .take(MAX_SUMMARY_ITEMS)
            .map(|step| ApprovalStep {
                name: clean(&step.name),
                cli: step.cli.as_deref().map(clean).filter(|c| !c.is_empty()),
                autonomy: step.autonomy,
            })
            .collect();
        let clis = unique(steps.iter().filter_map(|s| s.cli.clone()));
        let max_autonomy = steps.iter().filter_map(|s| s.autonomy).max_by_key(|a| a.reach());
        Self {
            title: clean(&self.title),
            steps,
            clis,
            max_autonomy,
            writes: unique(self.writes.iter().map(|w| clean(w))),
            secrets: unique(self.secrets.iter().map(|s| clean(s))),
        }
    }
}

/// Texto do resumo numa linha, sem controles e cortado em [`MAX_SUMMARY_TEXT`] caracteres.
fn clean(text: &str) -> String {
    text.trim().chars().filter(|c| !c.is_control()).take(MAX_SUMMARY_TEXT).collect()
}

/// Sem vazios nem repetidos, na ordem em que vieram, até [`MAX_SUMMARY_ITEMS`].
fn unique(items: impl Iterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in items {
        if !item.is_empty() && !out.contains(&item) {
            out.push(item);
            if out.len() == MAX_SUMMARY_ITEMS {
                break;
            }
        }
    }
    out
}

/// Uma aprovação (ou um pedido dela), como fica gravada e como a API devolve.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct Approval {
    pub id: Uuid,
    pub kind: ApprovalKind,
    /// Caminho relativo (com `/`) ou id.
    pub subject: String,
    pub scope: ApprovalScope,
    /// A pasta onde vale ([`repo_key`]); vazia no escopo global.
    pub repo_key: String,
    /// O projeto de onde veio o pedido; `None` no escopo global.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<Uuid>,
    /// `sha256:<64 hex>` ([`content_hash`]).
    pub sha256: String,
    pub summary: ApprovalSummary,
    pub state: ApprovalState,
    pub requested_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoked_at: Option<DateTime<Utc>>,
}

/// O pedido do portão: quem vai executar ou instalar pergunta antes ([`crate::Manager::approval_check`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovalRequest {
    pub kind: ApprovalKind,
    pub subject: String,
    /// `None`: da pasta global de dados (workflow) ou instalado para todos (app, fonte).
    #[serde(default)]
    pub project: Option<Uuid>,
    /// O hash do conteúdo de agora ([`content_hash`]).
    pub sha256: String,
    /// O que o usuário vai ver se precisar aprovar.
    #[serde(default)]
    pub summary: ApprovalSummary,
}

/// A decisão do usuário: o conteúdo que ele viu ([`crate::Manager::approve`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovalDecision {
    pub kind: ApprovalKind,
    pub subject: String,
    #[serde(default)]
    pub project: Option<Uuid>,
    /// O hash mostrado na tela.
    pub sha256: String,
}

/// A resposta do portão.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ApprovalCheck {
    /// Pode executar ou instalar.
    Approved,
    /// Ficou pendente na tela de aprovações, com este id.
    NeedsApproval { id: Uuid },
    /// A política do projeto recusa.
    Refused { reason: String },
}

/// O veredito sem banco, a partir do que se sabe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Approved,
    NeedsApproval,
    Refused,
}

/// A regra do portão. `global_workflow`: workflow da pasta global de dados (confiável). `approved`: este hash tem
/// aprovação em vigor onde vale.
pub fn decide(kind: ApprovalKind, global_workflow: bool, policy: ApprovalPolicy, approved: bool) -> Verdict {
    if kind == ApprovalKind::Workflow && global_workflow {
        return Verdict::Approved;
    }
    match policy {
        ApprovalPolicy::Never => Verdict::Refused,
        ApprovalPolicy::Always => Verdict::Approved,
        ApprovalPolicy::Ask if approved => Verdict::Approved,
        ApprovalPolicy::Ask => Verdict::NeedsApproval,
    }
}

/// O hash do conteúdo, como `sha256:<64 hex>`, com `\r\n` e `\r` sozinho contando como `\n`.
pub fn content_hash(content: &[u8]) -> String {
    let mut hasher = Sha256::new();
    let mut rest = content;
    while let Some(at) = rest.iter().position(|&b| b == b'\r') {
        hasher.update(&rest[..at]);
        hasher.update(b"\n");
        rest = &rest[at + 1..];
        if rest.first() == Some(&b'\n') {
            rest = &rest[1..];
        }
    }
    hasher.update(rest);
    let hex: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    format!("sha256:{hex}")
}

/// Confere o formato `sha256:<64 hex minúsculos>`.
pub fn valid_hash(hash: &str) -> bool {
    hash.strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

/// O `subject` limpo: sem espaços nas pontas, `\` vira `/`, até [`MAX_SUBJECT`] caracteres e sem controles.
pub fn normalize_subject(subject: &str) -> Result<String, String> {
    let subject = subject.trim().replace('\\', "/");
    if subject.is_empty() {
        return Err("informe o que está sendo aprovado".into());
    }
    if subject.chars().count() > MAX_SUBJECT || subject.chars().any(char::is_control) {
        return Err(format!("nome inválido: até {MAX_SUBJECT} caracteres, sem controles"));
    }
    Ok(subject)
}

/// Onde a aprovação de algo de `dir` vale. Dentro de git, a mesma subpasta no repositório principal (a pasta comum,
/// também a partir de uma worktree); fora de git, a própria pasta. O caminho sai canônico ([`crate::paths`]).
pub fn repo_key(dir: &Path) -> (ApprovalScope, String) {
    let folder = crate::paths::canonicalize(dir).unwrap_or_else(|_| dir.to_owned());
    if let Some(key) = main_folder(&folder) {
        return (ApprovalScope::Repo, key);
    }
    (ApprovalScope::Folder, folder.to_string_lossy().into_owned())
}

/// A mesma pasta no repositório principal, ou `None` fora de git (ou num repositório sem pasta de trabalho).
fn main_folder(folder: &Path) -> Option<String> {
    let repo = git2::Repository::discover(folder).ok()?;
    let workdir = crate::paths::canonicalize(repo.workdir()?).ok()?;
    let inside = folder.strip_prefix(&workdir).ok()?;
    // `commondir` é o `.git` do principal, também numa worktree (lá o `path` é `.git/worktrees/<nome>`).
    let common = crate::paths::canonicalize(repo.commondir()).ok()?;
    let main = if common.file_name().is_some_and(|n| n == ".git") { common.parent()?.to_owned() } else { common };
    let key = if inside.as_os_str().is_empty() { main } else { main.join(inside) };
    Some(key.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crlf_e_lf_dao_o_mesmo_hash() {
        let lf = content_hash(b"name: x\nsteps:\n  - a\n");
        assert_eq!(content_hash(b"name: x\r\nsteps:\r\n  - a\r\n"), lf);
        assert_eq!(content_hash(b"name: x\rsteps:\r  - a\r"), lf);
        assert!(valid_hash(&lf), "{lf}");
        // Um byte diferente muda o hash.
        assert_ne!(content_hash(b"name: y\nsteps:\n  - a\n"), lf);
        assert_ne!(content_hash(b"name: x\n\nsteps:\n  - a\n"), lf);
    }

    #[test]
    fn formato_do_hash() {
        assert!(!valid_hash("sha256:ABC"));
        assert!(!valid_hash(&format!("md5:{}", "a".repeat(64))));
        assert!(!valid_hash(&format!("sha256:{}", "A".repeat(64))));
        assert!(valid_hash(&format!("sha256:{}", "0a".repeat(32))));
    }

    #[test]
    fn politica_e_pasta_global() {
        use ApprovalKind::*;
        use ApprovalPolicy::*;
        assert_eq!(decide(Workflow, true, Never, false), Verdict::Approved, "pasta global é confiável");
        assert_eq!(decide(App, true, Ask, false), Verdict::NeedsApproval, "só workflow da pasta global");
        assert_eq!(decide(Workflow, false, Never, true), Verdict::Refused);
        assert_eq!(decide(Source, false, Always, false), Verdict::Approved);
        assert_eq!(decide(Workflow, false, Ask, true), Verdict::Approved);
        assert_eq!(decide(Workflow, false, Ask, false), Verdict::NeedsApproval);
    }

    #[test]
    fn resumo_limpo_com_clis_e_autonomia_dos_passos() {
        let summary = ApprovalSummary {
            title: "  Revisar\n PR ".into(),
            steps: vec![
                ApprovalStep { name: "ler".into(), cli: Some("claude".into()), autonomy: Some(Autonomy::ReadOnly) },
                ApprovalStep { name: "editar".into(), cli: Some("codex".into()), autonomy: Some(Autonomy::Ask) },
                ApprovalStep { name: "fim".into(), cli: Some("claude".into()), autonomy: Some(Autonomy::Edit) },
            ],
            clis: vec!["inventada".into()],
            max_autonomy: Some(Autonomy::ReadOnly),
            writes: vec!["src/".into(), "src/".into(), " ".into()],
            secrets: vec!["GITHUB_TOKEN".into()],
        }
        .normalized();
        assert_eq!(summary.title, "Revisar PR");
        assert_eq!(summary.clis, ["claude", "codex"]);
        assert_eq!(summary.max_autonomy, Some(Autonomy::Ask), "ask conta como full");
        assert_eq!(summary.writes, ["src/"]);
        assert_eq!(summary.secrets, ["GITHUB_TOKEN"]);
    }

    #[test]
    fn subject_normalizado() {
        assert_eq!(normalize_subject(" .agent-vision\\workflows\\a.yaml ").unwrap(), ".agent-vision/workflows/a.yaml");
        assert!(normalize_subject("  ").is_err());
        assert!(normalize_subject("a\nb").is_err());
        assert!(normalize_subject(&"a".repeat(MAX_SUBJECT + 1)).is_err());
    }

    #[test]
    fn pasta_fora_de_git_vale_so_nela() {
        let tmp = tempfile::tempdir().unwrap();
        let (scope, key) = repo_key(tmp.path());
        assert_eq!(scope, ApprovalScope::Folder);
        assert!(crate::paths::same(&key, &crate::paths::canonicalize(tmp.path()).unwrap().to_string_lossy()));
    }

    #[test]
    fn worktree_aponta_para_a_pasta_principal() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("principal");
        std::fs::create_dir_all(main.join("sub")).unwrap();
        let repo = git2::Repository::init(&main).unwrap();
        std::fs::write(main.join("sub/a.txt"), "a").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("sub/a.txt")).unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "c", &tree, &[]).unwrap();
        let wt = tmp.path().join("wt");
        repo.worktree("wt", &wt, None).unwrap();

        let (scope, root) = repo_key(&main);
        assert_eq!(scope, ApprovalScope::Repo);
        assert_eq!(repo_key(&wt), (ApprovalScope::Repo, root.clone()));
        let (_, sub) = repo_key(&wt.join("sub"));
        assert_eq!(repo_key(&main.join("sub")).1, sub);
        assert_ne!(sub, root);
    }
}
