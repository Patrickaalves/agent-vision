//! Aprovação por conteúdo no `Manager` (tipos e regras em `crate::approvals`, gravação em `store/approvals.rs`).
//!
//! - **Portão** ([`Manager::approval_check`]): quem vai executar ou instalar algo de fora (o motor de workflows, a
//!   loja) pergunta antes, com o hash do conteúdo de agora. Sem aprovação, o pedido fica pendente na tela, com o
//!   resumo, e a resposta é `needs_approval`; nada é executado aqui.
//! - **Decisões do usuário** ([`Manager::approve`], [`Manager::revoke_approval`],
//!   [`Manager::set_approval_policy`]) chegam só pelas rotas do token mestre. Aprovar confere o hash visto contra o
//!   pendente na mesma transação: se mudou, é [`ManagerError::Conflict`].
//! - **Política** em `settings`, chave `approval_policy:<projeto>`; sem nada salvo, `ask`.

use uuid::Uuid;

use super::{Manager, ManagerError, Result};
use crate::approvals::{
    self, Approval, ApprovalCheck, ApprovalDecision, ApprovalKind, ApprovalPolicy, ApprovalRequest, ApprovalScope, ApprovalState,
    Verdict,
};
use crate::store::approvals::ApproveOutcome;

fn policy_key(project: Uuid) -> String {
    format!("approval_policy:{project}")
}

/// Onde vale o que vem de `project` (`None`: global).
struct Place {
    scope: ApprovalScope,
    repo_key: String,
    policy: ApprovalPolicy,
}

impl Manager {
    /// A política de aprovação do projeto; `ask` se nunca foi mudada.
    pub fn approval_policy(&self, project: Uuid) -> Result<ApprovalPolicy> {
        self.project(project)?;
        self.load_setting(&policy_key(project))
    }

    /// Troca a política de aprovação do projeto.
    pub fn set_approval_policy(&self, project: Uuid, policy: ApprovalPolicy) -> Result<ApprovalPolicy> {
        self.project(project)?;
        self.save_setting(&policy_key(project), &policy)?;
        Ok(policy)
    }

    /// Pendentes e aprovadas (sem as revogadas), as mais recentes primeiro.
    pub fn approvals(&self) -> Result<Vec<Approval>> {
        let mut list = crate::store::off_runtime(|| self.inner.store.approvals())?;
        list.sort_by_key(|a| std::cmp::Reverse(a.approved_at.unwrap_or(a.requested_at)));
        Ok(list)
    }

    /// Uma aprovação (ou pedido), também revogada.
    pub fn approval(&self, id: Uuid) -> Result<Approval> {
        crate::store::off_runtime(|| self.inner.store.approval(id))?.ok_or(ManagerError::ApprovalNotFound(id))
    }

    /// O portão: o conteúdo pode agir? Sem aprovação (política `ask`), grava o pedido pendente com o resumo.
    pub fn approval_check(&self, request: ApprovalRequest) -> Result<ApprovalCheck> {
        let subject = approvals::normalize_subject(&request.subject).map_err(ManagerError::Invalid)?;
        check_hash(&request.sha256)?;
        let place = self.place(request.project)?;
        let global_workflow = request.project.is_none();
        let approved = crate::store::off_runtime(|| {
            self.inner.store.content_approved(request.kind, &place.repo_key, &subject, &request.sha256)
        })?;
        match approvals::decide(request.kind, global_workflow, place.policy, approved) {
            Verdict::Approved => Ok(ApprovalCheck::Approved),
            Verdict::Refused => Ok(ApprovalCheck::Refused { reason: refused(request.kind) }),
            Verdict::NeedsApproval => {
                let pending = Approval {
                    id: Uuid::new_v4(),
                    kind: request.kind,
                    subject,
                    scope: place.scope,
                    repo_key: place.repo_key,
                    project: request.project,
                    sha256: request.sha256,
                    summary: request.summary.normalized(),
                    state: ApprovalState::Pending,
                    requested_at: chrono::Utc::now(),
                    approved_at: None,
                    revoked_at: None,
                };
                let saved = crate::store::off_runtime(|| self.inner.store.request_approval(pending))?;
                Ok(match saved.state {
                    ApprovalState::Approved => ApprovalCheck::Approved,
                    _ => ApprovalCheck::NeedsApproval { id: saved.id },
                })
            }
        }
    }

    /// Aprova o conteúdo que o usuário viu. Decisão humana: só pela rota do token mestre.
    pub fn approve(&self, decision: ApprovalDecision) -> Result<Approval> {
        let subject = approvals::normalize_subject(&decision.subject).map_err(ManagerError::Invalid)?;
        check_hash(&decision.sha256)?;
        let place = self.place(decision.project)?;
        let outcome = crate::store::off_runtime(|| {
            self.inner.store.approve_content(decision.kind, &place.repo_key, &subject, &decision.sha256)
        })?;
        match outcome {
            ApproveOutcome::Approved(approval) => Ok(*approval),
            ApproveOutcome::Changed(now) => Err(ManagerError::Conflict(format!(
                "o conteúdo mudou desde que foi mostrado (agora {}); confira de novo antes de aprovar",
                short(&now)
            ))),
            ApproveOutcome::Missing => Err(ManagerError::Invalid(format!("nada pedindo aprovação para {subject} com esse conteúdo"))),
        }
    }

    /// Revoga a aprovação (ou descarta o pedido): o mesmo conteúdo volta a pedir aprovação.
    pub fn revoke_approval(&self, id: Uuid) -> Result<Approval> {
        crate::store::off_runtime(|| self.inner.store.revoke_approval(id))?.ok_or(ManagerError::ApprovalNotFound(id))
    }

    fn place(&self, project: Option<Uuid>) -> Result<Place> {
        let Some(id) = project else {
            return Ok(Place { scope: ApprovalScope::Global, repo_key: String::new(), policy: ApprovalPolicy::default() });
        };
        let path = self.project(id)?.path;
        let policy = self.load_setting(&policy_key(id))?;
        let (scope, repo_key) = crate::store::off_runtime(|| approvals::repo_key(std::path::Path::new(&path)));
        Ok(Place { scope, repo_key, policy })
    }
}

fn check_hash(hash: &str) -> Result<()> {
    if approvals::valid_hash(hash) {
        Ok(())
    } else {
        Err(ManagerError::Invalid("hash inválido: use sha256:<64 hex>".into()))
    }
}

fn refused(kind: ApprovalKind) -> String {
    let what = match kind {
        ApprovalKind::Workflow => "workflows",
        ApprovalKind::App => "apps",
        ApprovalKind::Source => "fontes",
    };
    format!("a política do projeto recusa {what} de fora (aprovação: nunca)")
}

/// O começo do hash, para a mensagem.
fn short(hash: &str) -> String {
    hash.chars().take("sha256:".len() + 12).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::approvals::{ApprovalSummary, content_hash};

    fn manager() -> Manager {
        Manager::new(crate::Store::in_memory().unwrap()).unwrap()
    }

    fn request(project: Option<Uuid>, content: &[u8]) -> ApprovalRequest {
        ApprovalRequest {
            kind: ApprovalKind::Workflow,
            subject: ".agent-vision/workflows/revisar.yaml".into(),
            project,
            sha256: content_hash(content),
            summary: ApprovalSummary { title: "Revisar".into(), ..Default::default() },
        }
    }

    fn decision(project: Option<Uuid>, content: &[u8]) -> ApprovalDecision {
        ApprovalDecision {
            kind: ApprovalKind::Workflow,
            subject: ".agent-vision/workflows/revisar.yaml".into(),
            project,
            sha256: content_hash(content),
        }
    }

    fn project(m: &Manager) -> (tempfile::TempDir, Uuid) {
        let tmp = tempfile::tempdir().unwrap();
        let id = m.add_project(&tmp.path().to_string_lossy(), Some("p".into())).unwrap().id;
        (tmp, id)
    }

    #[test]
    fn aprovar_e_conferir() {
        let m = manager();
        let (_tmp, p) = project(&m);
        let ApprovalCheck::NeedsApproval { id } = m.approval_check(request(Some(p), b"v1")).unwrap() else { panic!() };
        let pending = m.approval(id).unwrap();
        assert_eq!(pending.state, ApprovalState::Pending);
        assert_eq!(pending.summary.title, "Revisar");
        assert_eq!(m.approvals().unwrap().len(), 1);
        let approved = m.approve(decision(Some(p), b"v1")).unwrap();
        assert_eq!((approved.id, approved.state), (id, ApprovalState::Approved));
        assert_eq!(m.approval_check(request(Some(p), b"v1")).unwrap(), ApprovalCheck::Approved);
        // CRLF não pede aprovação de novo.
        let crlf = ApprovalRequest { sha256: content_hash(b"a\r\nb"), ..request(Some(p), b"") };
        let lf = ApprovalDecision { sha256: content_hash(b"a\nb"), ..decision(Some(p), b"") };
        assert!(matches!(m.approval_check(crlf.clone()).unwrap(), ApprovalCheck::NeedsApproval { .. }));
        m.approve(lf).unwrap();
        assert_eq!(m.approval_check(crlf).unwrap(), ApprovalCheck::Approved);
    }

    #[test]
    fn um_byte_diferente_pede_aprovacao_de_novo() {
        let m = manager();
        let (_tmp, p) = project(&m);
        m.approval_check(request(Some(p), b"v1")).unwrap();
        m.approve(decision(Some(p), b"v1")).unwrap();
        let ApprovalCheck::NeedsApproval { id } = m.approval_check(request(Some(p), b"v2")).unwrap() else { panic!() };
        assert_eq!(m.approval(id).unwrap().sha256, content_hash(b"v2"));
        // Um pendente de outro conteúdo é substituído pelo de agora.
        m.approval_check(request(Some(p), b"v3")).unwrap();
        let pending: Vec<_> = m.approvals().unwrap().into_iter().filter(|a| a.state == ApprovalState::Pending).collect();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].sha256, content_hash(b"v3"));
    }

    #[test]
    fn hash_diferente_do_visto_da_conflito() {
        let m = manager();
        let (_tmp, p) = project(&m);
        m.approval_check(request(Some(p), b"v1")).unwrap();
        m.approval_check(request(Some(p), b"v2")).unwrap();
        let err = m.approve(decision(Some(p), b"v1")).unwrap_err();
        assert!(matches!(err, ManagerError::Conflict(_)), "{err}");
        assert!(matches!(m.approve(decision(Some(p), b"nunca visto")), Err(ManagerError::Conflict(_))));
        m.approve(decision(Some(p), b"v2")).unwrap();
        // Sem pendente, conteúdo desconhecido não tem o que aprovar.
        assert!(matches!(m.approve(decision(Some(p), b"outro")), Err(ManagerError::Invalid(_))));
        assert!(matches!(m.approve(ApprovalDecision { sha256: "sha256:x".into(), ..decision(Some(p), b"") }), Err(ManagerError::Invalid(_))));
    }

    #[test]
    fn revogar_invalida() {
        let m = manager();
        let (_tmp, p) = project(&m);
        m.approval_check(request(Some(p), b"v1")).unwrap();
        let approved = m.approve(decision(Some(p), b"v1")).unwrap();
        let revoked = m.revoke_approval(approved.id).unwrap();
        assert_eq!(revoked.state, ApprovalState::Revoked);
        assert!(revoked.revoked_at.is_some());
        assert!(m.approvals().unwrap().is_empty(), "revogada sai da lista");
        assert!(matches!(m.approval_check(request(Some(p), b"v1")).unwrap(), ApprovalCheck::NeedsApproval { .. }));
        assert!(matches!(m.revoke_approval(Uuid::new_v4()), Err(ManagerError::ApprovalNotFound(_))));
    }

    #[test]
    fn politica_never_recusa_e_always_aprova() {
        let m = manager();
        let (_tmp, p) = project(&m);
        assert_eq!(m.approval_policy(p).unwrap(), ApprovalPolicy::Ask);
        m.approval_check(request(Some(p), b"v1")).unwrap();
        m.approve(decision(Some(p), b"v1")).unwrap();
        m.set_approval_policy(p, ApprovalPolicy::Never).unwrap();
        assert!(matches!(m.approval_check(request(Some(p), b"v1")).unwrap(), ApprovalCheck::Refused { .. }), "never vale até para o aprovado");
        m.set_approval_policy(p, ApprovalPolicy::Always).unwrap();
        assert_eq!(m.approval_check(request(Some(p), b"qualquer")).unwrap(), ApprovalCheck::Approved);
        assert_eq!(m.approval_policy(p).unwrap(), ApprovalPolicy::Always);
        assert!(matches!(m.set_approval_policy(Uuid::new_v4(), ApprovalPolicy::Ask), Err(ManagerError::ProjectNotFound(_))));
    }

    #[test]
    fn workflow_da_pasta_global_e_confiavel() {
        let m = manager();
        assert_eq!(m.approval_check(request(None, b"v1")).unwrap(), ApprovalCheck::Approved);
        let app = ApprovalRequest { kind: ApprovalKind::App, subject: "loja/app".into(), ..request(None, b"v1") };
        let ApprovalCheck::NeedsApproval { id } = m.approval_check(app).unwrap() else { panic!("app global pede aprovação") };
        assert_eq!(m.approval(id).unwrap().scope, ApprovalScope::Global);
    }

    #[test]
    fn aprovacao_na_pasta_principal_vale_na_worktree() {
        let m = manager();
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("principal");
        std::fs::create_dir_all(&main).unwrap();
        let repo = git2::Repository::init(&main).unwrap();
        std::fs::write(main.join("a.txt"), "a").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("a.txt")).unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "c", &tree, &[]).unwrap();
        let wt = tmp.path().join("wt");
        repo.worktree("wt", &wt, None).unwrap();
        let p_main = m.add_project(&main.to_string_lossy(), Some("principal".into())).unwrap().id;
        let p_wt = m.add_project(&wt.to_string_lossy(), Some("wt".into())).unwrap().id;

        m.approval_check(request(Some(p_main), b"v1")).unwrap();
        let approved = m.approve(decision(Some(p_main), b"v1")).unwrap();
        assert_eq!(approved.scope, ApprovalScope::Repo);
        assert_eq!(m.approval_check(request(Some(p_wt), b"v1")).unwrap(), ApprovalCheck::Approved);
    }
}
