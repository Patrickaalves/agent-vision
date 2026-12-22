//! A biblioteca dos workflows para as telas e as rotas (ADR 0054; a execução fica em `manager/workflows.rs`).
//!
//! - **Estado de aprovação** ([`Manager::workflow_library`], [`Manager::workflow_approval`]): só lê. O workflow
//!   global é confiável; o do projeto segue a política do projeto e a aprovação daquele conteúdo, como o portão de
//!   `run_workflow`, mas sem gravar pedido. [`Manager::request_workflow_approval`] grava o pedido (o mesmo do portão),
//!   para a pessoa aprovar na tela de Aprovações; quem aprova continua sendo só ela.
//! - **Gravar o YAML** ([`Manager::save_workflow`]): pedido do app (rota só do token mestre). Grava mesmo com erros (o
//!   editor salva o que está no meio) e devolve os problemas; conteúdo novo pede aprovação de novo.
//! - **Rascunhos**: o agent só grava rascunho, em `drafts/` dentro da pasta de workflows do lugar
//!   (`<projeto>/.agent-vision/workflows/drafts` ou `<dados>/workflows/drafts`), que a lista e o portão não leem.
//!   [`Manager::adopt_workflow_draft`] passa o rascunho para a pasta de workflows do mesmo lugar e é decisão da pessoa
//!   (rota só do token mestre): o rascunho global adotado vira confiável, e o do projeto passa a pedir aprovação.
//!   Adotar nunca substitui um workflow que já existe.
//! - **Criar e apagar** ([`Manager::create_workflow`], [`Manager::delete_workflow`]): pedido da pessoa pelo app (rotas
//!   só do token mestre). Criar parte de um modelo (`workflows::templates`) ou de um texto (duplicar), nunca substitui
//!   e não aprova nada; apagar um do projeto tira também as aprovações daquele arquivo.
//! - **Nada segue link**: as pastas abrem por `nofollow` (a que falta é criada nome a nome, já dentro da de cima
//!   aberta); o arquivo é escrito num nome temporário criado com `create_new` e trocado por `rename` dentro da
//!   mesma pasta, ou criado direto com `create_new` quando não pode existir.

use std::ffi::OsStr;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::Serialize;
use uuid::Uuid;

use super::workflows::{
    EXTENSIONS, WorkflowFile, WorkflowInfo, WorkflowScope, approval_summary, info_of, invalid, name_mismatch, read_capped,
    valid_name, workflow_stem,
};
use super::{Manager, ManagerError, Result};
use crate::approvals::{self, Approval, ApprovalCheck, ApprovalKind, ApprovalRequest, ApprovalState, Verdict};
use crate::nofollow::{Dir, Kind};
use crate::workflows::{self, Diagnostic};

/// A pasta dos rascunhos, dentro da pasta de workflows.
pub const DRAFTS_DIR: &str = "drafts";

/// O estado de aprovação de um workflow, como a lista mostra.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowApprovalState {
    /// Pode rodar: global, aprovado ou com a política `always`.
    Approved,
    /// Há um pedido na tela de Aprovações esperando a pessoa.
    Pending,
    /// Precisa de aprovação e ainda não há pedido (nasce ao rodar ou pelo botão).
    NeedsApproval,
    /// A política do projeto (`never`) recusa.
    Refused,
}

/// A aprovação de um workflow: o estado e o pedido (ou a aprovação) na tela de Aprovações.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkflowApproval {
    pub state: WorkflowApprovalState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<Uuid>,
    /// O hash do conteúdo de agora (`sha256:<64 hex>`).
    pub hash: String,
}

/// Um workflow na biblioteca: o da lista com a aprovação.
#[derive(Debug, Clone, Serialize)]
pub struct WorkflowEntry {
    #[serde(flatten)]
    pub info: WorkflowInfo,
    pub approval: WorkflowApproval,
    /// De qual projeto é o arquivo; ausente no global.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<Uuid>,
}

/// Um rascunho: o que a lista mostra e se já há workflow com o mesmo nome no destino (adotar recusa).
#[derive(Debug, Clone, Serialize)]
pub struct WorkflowDraft {
    #[serde(flatten)]
    pub info: WorkflowInfo,
    pub exists: bool,
    /// De qual projeto é o rascunho; ausente no global.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<Uuid>,
}

/// Todos os problemas de um texto, com o do nome do arquivo quando ele é conhecido.
pub fn check_workflow(name: Option<&str>, source: &str) -> Vec<Diagnostic> {
    match workflows::parse(source) {
        Ok(w) => {
            let mut out = workflows::validate(&w);
            out.extend(name.and_then(|name| name_mismatch(&w, name)));
            out
        }
        Err(diagnostics) => diagnostics,
    }
}

fn io(e: std::io::Error) -> ManagerError {
    anyhow::Error::from(e).into()
}

/// Abre `parts` a partir de `root`, sem seguir link; com `create`, cria o que falta, um nome por vez.
fn open_path(root: &Path, parts: &[&str], create: bool) -> Result<Option<Dir>> {
    let mut path = PathBuf::from(root);
    let mut dir = match Dir::open(root) {
        Ok(dir) => dir,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && create => {
            std::fs::create_dir_all(root).map_err(io)?;
            Dir::open(root).map_err(io)?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(invalid(format!("não deu para abrir a pasta de workflows: {e}"))),
    };
    for part in parts {
        path.push(part);
        dir = match dir.open_dir(OsStr::new(part)) {
            Ok(next) => next,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && create => {
                // A de cima está aberta (e presa no Windows): o nome novo nasce dentro dela.
                match std::fs::create_dir(&path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(e) => return Err(io(e)),
                }
                dir.open_dir(OsStr::new(part)).map_err(|e| invalid(format!("não deu para abrir a pasta de workflows: {e}")))?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(invalid(format!("não deu para abrir a pasta de workflows: {e}"))),
        };
    }
    Ok(Some(dir))
}

/// O arquivo `name` (com uma das extensões) da pasta, se existe: o nome com a extensão e o conteúdo.
fn read_named(dir: &Dir, name: &str) -> Result<Option<(String, String)>> {
    for ext in EXTENSIONS {
        let file_name = format!("{name}.{ext}");
        match dir.open_regular(OsStr::new(&file_name)) {
            Ok(Some(file)) => return Ok(Some((file_name, read_capped(file, name)?))),
            Ok(None) => return Err(invalid(format!("{file_name} não é um arquivo comum"))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(io(e)),
        }
    }
    Ok(None)
}

/// Se a pasta tem algo com o nome `name` (qualquer extensão), seja o que for.
fn exists_named(dir: &Dir, name: &str) -> Result<bool> {
    for ext in EXTENSIONS {
        match dir.kind(OsStr::new(&format!("{name}.{ext}"))) {
            Ok(_) => return Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(io(e)),
        }
    }
    Ok(false)
}

/// Escreve `source` em `file_name`, por um temporário trocado no fim (substitui o que havia).
fn write_replace(dir: &Dir, file_name: &str, source: &str) -> Result<()> {
    let temp = format!(".av-save-{}", Uuid::new_v4());
    let temp = OsStr::new(&temp);
    let result = (|| -> std::io::Result<()> {
        let mut file = dir.create_new(temp)?;
        file.write_all(source.as_bytes())?;
        file.sync_all()?;
        drop(file);
        dir.rename(temp, OsStr::new(file_name))
    })();
    if result.is_err() {
        let _ = dir.remove_file(temp);
    }
    result.map_err(io)
}

/// Confere o nome e o texto que vão para o disco.
fn check_source(name: &str, source: &str) -> Result<()> {
    if !valid_name(name) {
        return Err(invalid(format!("nome de workflow inválido: {name} (minúsculas, dígitos e hífen, até 64)")));
    }
    if source.len() > workflows::MAX_FILE_BYTES {
        return Err(invalid(format!("o workflow passa de {} KiB", workflows::MAX_FILE_BYTES / 1024)));
    }
    if source.contains('\0') {
        return Err(invalid("o workflow não pode ter o caractere nulo"));
    }
    Ok(())
}

impl Manager {
    /// A pasta de workflows do lugar (`drafts`: a dos rascunhos dentro dela); `None` se ela não existe e `create` é
    /// falso.
    fn library_dir(&self, project: Option<Uuid>, scope: WorkflowScope, drafts: bool, create: bool) -> Result<Option<Dir>> {
        let mut parts: Vec<&str> = Vec::new();
        let root = match scope {
            WorkflowScope::Global => self.workflows_dir(),
            WorkflowScope::Project => {
                let id = project.ok_or_else(|| invalid("informe o projeto do workflow"))?;
                parts.extend(super::workflows::PROJECT_WORKFLOWS);
                PathBuf::from(self.project(id)?.path)
            }
        };
        if drafts {
            parts.push(DRAFTS_DIR);
        }
        open_path(&root, &parts, create)
    }

    /// O caminho que a aprovação guarda para o arquivo `file_name` do lugar.
    fn subject_of(scope: WorkflowScope, file_name: &str) -> String {
        match scope {
            WorkflowScope::Global => file_name.to_owned(),
            WorkflowScope::Project => {
                let [a, b] = super::workflows::PROJECT_WORKFLOWS;
                format!("{a}/{b}/{file_name}")
            }
        }
    }

    /// Os workflows que o projeto alcança (como [`Manager::workflows`]) com o estado de aprovação de cada um.
    pub fn workflow_library(&self, project: Option<Uuid>) -> Result<Vec<WorkflowEntry>> {
        let files = self.workflow_files(project)?;
        let approvals = if files.iter().any(|f| f.scope == WorkflowScope::Project) { self.approvals()? } else { Vec::new() };
        files
            .into_iter()
            .map(|file| {
                let approval = self.approval_of(project, &file, &approvals)?;
                let project = project.filter(|_| file.scope == WorkflowScope::Project);
                Ok(WorkflowEntry { info: info_of(file.name.clone(), file.scope, &file.source), approval, project })
            })
            .collect()
    }

    /// Os workflows de todo lugar, para a lista única (ADR 0062): os globais uma vez e os de cada projeto. A pasta de um
    /// projeto que não abre fica de fora, sem esconder o resto.
    pub fn workflow_library_all(&self) -> Result<Vec<WorkflowEntry>> {
        let mut out = self.workflow_library(None)?;
        for project in self.projects()? {
            match self.workflow_library(Some(project.id)) {
                Ok(entries) => out.extend(entries.into_iter().filter(|e| e.project.is_some())),
                Err(e) => tracing::warn!(project = %project.name, "workflows do projeto fora da lista: {e}"),
            }
        }
        Ok(out)
    }

    /// Os rascunhos de todo lugar, como [`Manager::workflow_library_all`].
    pub fn workflow_drafts_all(&self) -> Result<Vec<WorkflowDraft>> {
        let mut out = self.workflow_drafts(None)?;
        for project in self.projects()? {
            match self.workflow_drafts(Some(project.id)) {
                Ok(drafts) => out.extend(drafts.into_iter().filter(|d| d.project.is_some())),
                Err(e) => tracing::warn!(project = %project.name, "rascunhos do projeto fora da lista: {e}"),
            }
        }
        Ok(out)
    }

    /// O arquivo do workflow `name`: o que o projeto alcança ([`Manager::workflow_file`]) ou, sem projeto, o global.
    pub fn workflow_source(&self, project: Option<Uuid>, name: &str) -> Result<WorkflowFile> {
        match project {
            Some(project) => self.workflow_file(project, name),
            None => self.global_file(name)?.ok_or_else(|| invalid(format!("workflow não encontrado: {name}"))),
        }
    }

    /// O estado de aprovação do arquivo, sem gravar nada.
    pub fn workflow_approval(&self, project: Option<Uuid>, file: &WorkflowFile) -> Result<WorkflowApproval> {
        let approvals = if file.scope == WorkflowScope::Project { self.approvals()? } else { Vec::new() };
        self.approval_of(project, file, &approvals)
    }

    fn approval_of(&self, project: Option<Uuid>, file: &WorkflowFile, approvals: &[Approval]) -> Result<WorkflowApproval> {
        let hash = approvals::content_hash(file.source.as_bytes());
        let project = match (file.scope, project) {
            (WorkflowScope::Global, _) => None,
            (WorkflowScope::Project, Some(id)) => Some(self.project(id)?),
            (WorkflowScope::Project, None) => return Err(invalid("informe o projeto do workflow")),
        };
        let Some(project) = project else {
            return Ok(WorkflowApproval { state: WorkflowApprovalState::Approved, approval: None, hash });
        };
        let policy = self.approval_policy(project.id)?;
        let (_, repo_key) = crate::store::off_runtime(|| approvals::repo_key(Path::new(&project.path)));
        let subject = approvals::normalize_subject(&file.subject).map_err(ManagerError::Invalid)?;
        let of_content = |state: ApprovalState| {
            approvals.iter().find(|a| {
                a.kind == ApprovalKind::Workflow
                    && a.state == state
                    && a.repo_key == repo_key
                    && a.subject == subject
                    && a.sha256 == hash
            })
        };
        let approved = of_content(ApprovalState::Approved);
        let pending = of_content(ApprovalState::Pending);
        let state = match approvals::decide(ApprovalKind::Workflow, false, policy, approved.is_some()) {
            Verdict::Approved => WorkflowApprovalState::Approved,
            Verdict::Refused => WorkflowApprovalState::Refused,
            Verdict::NeedsApproval if pending.is_some() => WorkflowApprovalState::Pending,
            Verdict::NeedsApproval => WorkflowApprovalState::NeedsApproval,
        };
        Ok(WorkflowApproval { state, approval: approved.or(pending).map(|a| a.id), hash })
    }

    /// Grava o pedido de aprovação do workflow `name` do projeto (o mesmo do portão), para a pessoa aprovar na tela.
    /// O workflow com erros não é pedido: conserte antes.
    pub fn request_workflow_approval(&self, project: Uuid, name: &str) -> Result<WorkflowApproval> {
        let file = self.workflow_file(project, name)?;
        let hash = approvals::content_hash(file.source.as_bytes());
        if file.scope == WorkflowScope::Global {
            return Ok(WorkflowApproval { state: WorkflowApprovalState::Approved, approval: None, hash });
        }
        let (workflow, _) = workflows::load(&file.source)
            .map_err(|_| invalid(format!("o workflow {name} tem erros; conserte antes de pedir a aprovação")))?;
        if let Some(d) = name_mismatch(&workflow, name) {
            return Err(invalid(d.message));
        }
        let summary = approval_summary(&workflow, &self.presets()?, &self.model_levels()?);
        let request =
            ApprovalRequest { kind: ApprovalKind::Workflow, subject: file.subject, project: Some(project), sha256: hash.clone(), summary };
        let (state, approval) = match self.approval_check(request)? {
            ApprovalCheck::Approved => (WorkflowApprovalState::Approved, None),
            ApprovalCheck::NeedsApproval { id } => (WorkflowApprovalState::Pending, Some(id)),
            ApprovalCheck::Refused { .. } => (WorkflowApprovalState::Refused, None),
        };
        Ok(WorkflowApproval { state, approval, hash })
    }

    /// Grava o YAML do workflow `name` no lugar `scope` (o arquivo `.yml` que já existe continua `.yml`). Grava mesmo
    /// com erros; quem chama mostra [`check_workflow`].
    pub fn save_workflow(&self, project: Option<Uuid>, scope: WorkflowScope, name: &str, source: &str) -> Result<WorkflowFile> {
        check_source(name, source)?;
        let dir = self.library_dir(project, scope, false, true)?.ok_or_else(|| invalid("pasta de workflows indisponível"))?;
        let existing = EXTENSIONS.iter().map(|ext| format!("{name}.{ext}")).find(|f| dir.kind(OsStr::new(f)).is_ok());
        let file_name = existing.unwrap_or_else(|| format!("{name}.{}", EXTENSIONS[0]));
        if let Ok(kind) = dir.kind(OsStr::new(&file_name))
            && kind != Kind::File
        {
            return Err(invalid(format!("{file_name} não é um arquivo comum")));
        }
        write_replace(&dir, &file_name, source)?;
        tracing::info!(workflow = %name, ?scope, "workflow gravado pelo app");
        Ok(WorkflowFile { name: name.to_owned(), scope, subject: Self::subject_of(scope, &file_name), source: source.to_owned() })
    }

    /// Os rascunhos que o projeto alcança (os dele e os globais), em ordem de nome e de lugar.
    pub fn workflow_drafts(&self, project: Option<Uuid>) -> Result<Vec<WorkflowDraft>> {
        let mut scopes = vec![WorkflowScope::Global];
        if project.is_some() {
            scopes.insert(0, WorkflowScope::Project);
        }
        let mut out = Vec::new();
        for scope in scopes {
            let Some(dir) = self.library_dir(project, scope, true, false)? else { continue };
            let mut names: Vec<String> = dir
                .entries()
                .map_err(io)?
                .filter_map(|e| e.ok())
                .filter(|(_, kind)| *kind == Kind::File)
                .filter_map(|(name, _)| workflow_stem(&name))
                .collect();
            names.sort();
            names.dedup();
            let target = self.library_dir(project, scope, false, false)?;
            for name in names {
                let source = match read_named(&dir, &name) {
                    Ok(Some((_, source))) => source,
                    Ok(None) => continue,
                    Err(e) => {
                        tracing::warn!(draft = %name, "rascunho ilegível: {e}");
                        continue;
                    }
                };
                let exists = match &target {
                    Some(target) => exists_named(target, &name)?,
                    None => false,
                };
                let project = project.filter(|_| scope == WorkflowScope::Project);
                out.push(WorkflowDraft { info: info_of(name, scope, &source), exists, project });
            }
        }
        Ok(out)
    }

    /// Adota o rascunho `name` do lugar `scope`: ele passa para a pasta de workflows do mesmo lugar e sai dos
    /// rascunhos. Decisão da pessoa (veja o `//!`); recusa (`conflict`) se já existe workflow com esse nome ali.
    pub fn adopt_workflow_draft(&self, project: Option<Uuid>, scope: WorkflowScope, name: &str) -> Result<WorkflowFile> {
        if !valid_name(name) {
            return Err(invalid(format!("nome de workflow inválido: {name}")));
        }
        let drafts = self.library_dir(project, scope, true, false)?;
        let found = match &drafts {
            Some(dir) => read_named(dir, name)?,
            None => None,
        };
        let (draft_name, source) = found.ok_or_else(|| invalid(format!("rascunho não encontrado: {name}")))?;
        let drafts = drafts.expect("o rascunho foi lido desta pasta");
        let target = self.library_dir(project, scope, false, true)?.ok_or_else(|| invalid("pasta de workflows indisponível"))?;
        if exists_named(&target, name)? {
            return Err(ManagerError::Conflict(format!("já existe um workflow {name}; renomeie o rascunho ou apague o workflow antes")));
        }
        let file_name = create_named(&target, name, &source)?;
        drafts.remove_file(OsStr::new(&draft_name)).map_err(io)?;
        tracing::info!(workflow = %name, ?scope, "rascunho de workflow adotado");
        Ok(WorkflowFile { name: name.to_owned(), scope, subject: Self::subject_of(scope, &file_name), source })
    }

    /// Cria o workflow `name` no lugar `scope` com `source` (o `name` de dentro vira o do arquivo). Pedido da pessoa
    /// (rota só do token mestre); **nunca substitui** um workflow que já existe ali (`conflict`). Criar não aprova: o do
    /// projeto pede aprovação antes de rodar, como qualquer conteúdo novo.
    pub fn create_workflow(&self, project: Option<Uuid>, scope: WorkflowScope, name: &str, source: &str) -> Result<WorkflowFile> {
        let source = workflows::templates::with_name(source, name);
        check_source(name, &source)?;
        let target = self.library_dir(project, scope, false, true)?.ok_or_else(|| invalid("pasta de workflows indisponível"))?;
        if exists_named(&target, name)? {
            return Err(ManagerError::Conflict(format!("já existe um workflow {name}; escolha outro nome")));
        }
        let file_name = create_named(&target, name, &source)?;
        tracing::info!(workflow = %name, ?scope, "workflow criado pelo app");
        Ok(WorkflowFile { name: name.to_owned(), scope, subject: Self::subject_of(scope, &file_name), source })
    }

    /// Apaga o workflow `name` do lugar `scope` (o arquivo com qualquer das extensões). Pedido da pessoa (rota só do
    /// token mestre). No projeto, as aprovações e os pedidos daquele arquivo também saem: um arquivo novo com o mesmo
    /// nome pede aprovação de novo, mesmo com o mesmo texto.
    pub fn delete_workflow(&self, project: Option<Uuid>, scope: WorkflowScope, name: &str) -> Result<()> {
        if !valid_name(name) {
            return Err(invalid(format!("nome de workflow inválido: {name}")));
        }
        let dir = self.library_dir(project, scope, false, false)?;
        let found = match &dir {
            Some(dir) => EXTENSIONS.iter().map(|ext| format!("{name}.{ext}")).find(|f| dir.kind(OsStr::new(f)).is_ok()),
            None => None,
        };
        let (Some(dir), Some(file_name)) = (dir, found) else {
            return Err(invalid(format!("workflow não encontrado: {name}")));
        };
        if dir.kind(OsStr::new(&file_name)).map_err(io)? != Kind::File {
            return Err(invalid(format!("{file_name} não é um arquivo comum")));
        }
        dir.remove_file(OsStr::new(&file_name)).map_err(io)?;
        tracing::info!(workflow = %name, ?scope, "workflow apagado pelo app");
        if let (WorkflowScope::Project, Some(id)) = (scope, project) {
            let path = self.project(id)?.path;
            let (_, repo_key) = crate::store::off_runtime(|| approvals::repo_key(Path::new(&path)));
            let subject = approvals::normalize_subject(&Self::subject_of(scope, &file_name)).map_err(ManagerError::Invalid)?;
            for approval in self.approvals()? {
                if approval.kind == ApprovalKind::Workflow && approval.repo_key == repo_key && approval.subject == subject {
                    self.revoke_approval(approval.id)?;
                }
            }
        }
        Ok(())
    }
}

/// Cria `<name>.yaml` com `source` por `create_new`: se outro arquivo aparecer no meio, falha em vez de substituir.
/// Devolve o nome do arquivo.
fn create_named(target: &Dir, name: &str, source: &str) -> Result<String> {
    let file_name = format!("{name}.{}", EXTENSIONS[0]);
    let written = (|| -> std::io::Result<()> {
        let mut file = target.create_new(OsStr::new(&file_name))?;
        file.write_all(source.as_bytes())?;
        file.sync_all()
    })();
    match written {
        Ok(()) => Ok(file_name),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(ManagerError::Conflict(format!("já existe um workflow {name}"))),
        Err(e) => {
            let _ = target.remove_file(OsStr::new(&file_name));
            Err(io(e))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const YAML: &str = "version: 3\nname: revisar\nsteps:\n  - id: ler\n    agent: claude\n    prompt: leia\n";

    fn manager() -> (Manager, Uuid, tempfile::TempDir, tempfile::TempDir) {
        let project = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let manager = Manager::new(crate::Store::in_memory().unwrap()).unwrap();
        manager.set_workflows_dir(data.path().join("workflows"));
        let id = manager.add_project(&project.path().to_string_lossy(), Some("p".into())).unwrap().id;
        (manager, id, project, data)
    }

    #[test]
    fn gravar_cria_a_pasta_e_o_estado_segue_a_aprovacao() {
        let (m, p, dir, _data) = manager();
        let file = m.save_workflow(Some(p), WorkflowScope::Project, "revisar", YAML).unwrap();
        assert_eq!(file.subject, ".agent-vision/workflows/revisar.yaml");
        assert!(dir.path().join(".agent-vision/workflows/revisar.yaml").is_file());
        let state = |m: &Manager| m.workflow_library(Some(p)).unwrap()[0].approval.state;
        assert_eq!(state(&m), WorkflowApprovalState::NeedsApproval, "a lista não grava pedido");
        assert!(m.approvals().unwrap().is_empty());
        let asked = m.request_workflow_approval(p, "revisar").unwrap();
        assert_eq!(asked.state, WorkflowApprovalState::Pending);
        assert_eq!(m.workflow_library(Some(p)).unwrap()[0].approval.approval, asked.approval);
        let approval = m.approval(asked.approval.unwrap()).unwrap();
        m.approve(approvals::ApprovalDecision { kind: approval.kind, subject: approval.subject, project: Some(p), sha256: approval.sha256 })
            .unwrap();
        assert_eq!(state(&m), WorkflowApprovalState::Approved);
        // Mudou um byte: pede de novo.
        m.save_workflow(Some(p), WorkflowScope::Project, "revisar", &format!("{YAML}# nota\n")).unwrap();
        assert_eq!(state(&m), WorkflowApprovalState::NeedsApproval);
        // O global é confiável.
        m.save_workflow(None, WorkflowScope::Global, "outro", &YAML.replace("revisar", "outro")).unwrap();
        let global = m.workflow_library(None).unwrap();
        assert_eq!((global.len(), global[0].approval.state), (1, WorkflowApprovalState::Approved));
        // A lista de todo lugar traz o global uma vez e diz de que projeto é cada um dos outros.
        let all: Vec<_> = m.workflow_library_all().unwrap().into_iter().map(|e| (e.info.name, e.project)).collect();
        assert_eq!(all, [("outro".to_owned(), None), ("revisar".to_owned(), Some(p))]);
        assert!(m.save_workflow(None, WorkflowScope::Global, "../fora", YAML).is_err());
    }

    #[test]
    fn adotar_rascunho_move_e_nao_substitui() {
        let (m, p, dir, _data) = manager();
        let drafts = dir.path().join(".agent-vision/workflows/drafts");
        std::fs::create_dir_all(&drafts).unwrap();
        std::fs::write(drafts.join("revisar.yaml"), YAML).unwrap();
        let list = m.workflow_drafts(Some(p)).unwrap();
        assert_eq!((list.len(), list[0].info.name.as_str(), list[0].exists), (1, "revisar", false));
        assert_eq!(m.workflow_drafts_all().unwrap()[0].project, Some(p));
        assert!(m.workflows(Some(p)).unwrap().is_empty(), "rascunho não é workflow");
        let adopted = m.adopt_workflow_draft(Some(p), WorkflowScope::Project, "revisar").unwrap();
        assert_eq!(adopted.scope, WorkflowScope::Project);
        assert!(!drafts.join("revisar.yaml").exists());
        assert_eq!(m.workflows(Some(p)).unwrap().len(), 1);
        std::fs::write(drafts.join("revisar.yml"), YAML).unwrap();
        assert!(m.workflow_drafts(Some(p)).unwrap()[0].exists);
        let err = m.adopt_workflow_draft(Some(p), WorkflowScope::Project, "revisar").unwrap_err();
        assert!(matches!(err, ManagerError::Conflict(_)), "{err}");
        assert!(drafts.join("revisar.yml").exists(), "a recusa mantém o rascunho");
        assert!(m.adopt_workflow_draft(Some(p), WorkflowScope::Project, "nenhum").is_err());
    }

    #[test]
    fn criar_nunca_substitui_e_nao_aprova() {
        let (m, p, dir, data) = manager();
        let source = workflows::templates::template_source(workflows::templates::BLANK_TEMPLATE, "x").unwrap();
        let file = m.create_workflow(Some(p), WorkflowScope::Project, "novo", &source).unwrap();
        assert_eq!(file.subject, ".agent-vision/workflows/novo.yaml");
        assert!(file.source.contains("name: novo"), "o nome de dentro é o do arquivo");
        assert!(check_workflow(Some("novo"), &file.source).iter().all(|d| !d.is_error()));
        assert_eq!(m.workflow_library(Some(p)).unwrap()[0].approval.state, WorkflowApprovalState::NeedsApproval);
        assert!(m.approvals().unwrap().is_empty(), "criar não grava pedido nem aprovação");

        // O mesmo nome, com outra extensão ou não: conflito, e o arquivo fica como estava.
        let err = m.create_workflow(Some(p), WorkflowScope::Project, "novo", YAML).unwrap_err();
        assert!(matches!(err, ManagerError::Conflict(_)), "{err}");
        std::fs::write(dir.path().join(".agent-vision/workflows/outro.yml"), YAML).unwrap();
        assert!(matches!(m.create_workflow(Some(p), WorkflowScope::Project, "outro", YAML), Err(ManagerError::Conflict(_))));
        assert_eq!(std::fs::read_to_string(dir.path().join(".agent-vision/workflows/novo.yaml")).unwrap(), file.source);

        // O global vai para a pasta de dados; nome inválido é recusado.
        m.create_workflow(None, WorkflowScope::Global, "geral", YAML).unwrap();
        assert!(data.path().join("workflows/geral.yaml").is_file());
        assert!(m.create_workflow(None, WorkflowScope::Global, "../fora", YAML).is_err());
        assert!(m.create_workflow(None, WorkflowScope::Project, "sem-projeto", YAML).is_err());
    }

    #[test]
    fn apagar_tira_o_arquivo_e_a_aprovacao() {
        let (m, p, dir, _data) = manager();
        m.save_workflow(Some(p), WorkflowScope::Project, "revisar", YAML).unwrap();
        let asked = m.request_workflow_approval(p, "revisar").unwrap();
        let approval = m.approval(asked.approval.unwrap()).unwrap();
        m.approve(approvals::ApprovalDecision { kind: approval.kind, subject: approval.subject, project: Some(p), sha256: approval.sha256 })
            .unwrap();
        m.delete_workflow(Some(p), WorkflowScope::Project, "revisar").unwrap();
        assert!(!dir.path().join(".agent-vision/workflows/revisar.yaml").exists());
        assert!(m.approvals().unwrap().is_empty(), "a aprovação saiu junto");
        // Recriado com o mesmo texto, pede aprovação de novo.
        m.save_workflow(Some(p), WorkflowScope::Project, "revisar", YAML).unwrap();
        assert_eq!(m.workflow_library(Some(p)).unwrap()[0].approval.state, WorkflowApprovalState::NeedsApproval);
        assert!(m.delete_workflow(Some(p), WorkflowScope::Project, "nenhum").is_err());
        assert!(m.delete_workflow(Some(p), WorkflowScope::Project, "../x").is_err());
    }

    #[test]
    fn conferir_texto_aponta_a_linha_e_o_nome() {
        let problems = check_workflow(Some("outro"), YAML);
        assert!(problems.iter().any(|d| d.code == "name_mismatch"), "{problems:?}");
        let problems = check_workflow(None, "version: 3\nname: x\nstepz: []\n");
        assert!(problems.iter().any(|d| d.is_error() && d.line == 3), "{problems:?}");
    }
}
