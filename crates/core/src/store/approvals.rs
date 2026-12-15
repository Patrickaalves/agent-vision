//! Persistência das aprovações por conteúdo (`crate::approvals`): o JSON inteiro em `data` (ADR 0002) e, em colunas,
//! o que a busca usa. Uma linha por conteúdo (`kind`, `repo_key`, `subject`, `sha256`); o pedido pendente é a linha
//! sem `approved_at`. Pedir e aprovar releem e gravam na mesma transação da conexão que grava, então a conferência do
//! hash visto e a gravação não se separam.

use chrono::Utc;
use rusqlite::{Connection, OptionalExtension, params};
use uuid::Uuid;

use super::Store;
use crate::approvals::{Approval, ApprovalKind, ApprovalState};

pub(super) fn init(conn: &Connection) -> anyhow::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS approvals (
             id TEXT PRIMARY KEY,
             kind TEXT NOT NULL,
             repo_key TEXT NOT NULL,
             subject TEXT NOT NULL,
             sha256 TEXT NOT NULL,
             approved_at TEXT,
             revoked_at TEXT,
             data TEXT NOT NULL
         );
         CREATE UNIQUE INDEX IF NOT EXISTS approvals_content ON approvals(kind, repo_key, subject, sha256);",
    )?;
    Ok(())
}

/// O resultado de [`Store::approve_content`].
#[derive(Debug)]
pub(crate) enum ApproveOutcome {
    Approved(Box<Approval>),
    /// O pendente é de outro conteúdo (o hash de agora).
    Changed(String),
    /// Nada pedindo aprovação com esse conteúdo.
    Missing,
}

fn read_rows(conn: &Connection, sql: &str, args: impl rusqlite::Params) -> anyhow::Result<Vec<Approval>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(args, |r| r.get::<_, String>(0))?;
    rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

fn write(conn: &Connection, approval: &Approval) -> anyhow::Result<()> {
    conn.execute(
        "INSERT INTO approvals(id, kind, repo_key, subject, sha256, approved_at, revoked_at, data)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET approved_at = excluded.approved_at, revoked_at = excluded.revoked_at,
             data = excluded.data",
        params![
            approval.id.to_string(),
            approval.kind.as_str(),
            approval.repo_key,
            approval.subject,
            approval.sha256,
            approval.approved_at.map(|t| t.to_rfc3339()),
            approval.revoked_at.map(|t| t.to_rfc3339()),
            serde_json::to_string(approval)?,
        ],
    )?;
    Ok(())
}

/// As linhas do mesmo assunto (todos os hashes).
fn of_subject(conn: &Connection, kind: ApprovalKind, repo_key: &str, subject: &str) -> anyhow::Result<Vec<Approval>> {
    read_rows(
        conn,
        "SELECT data FROM approvals WHERE kind = ?1 AND repo_key = ?2 AND subject = ?3",
        params![kind.as_str(), repo_key, subject],
    )
}

impl Store {
    /// Pendentes e aprovadas (sem as revogadas).
    pub(crate) fn approvals(&self) -> anyhow::Result<Vec<Approval>> {
        read_rows(&self.read(), "SELECT data FROM approvals WHERE revoked_at IS NULL", [])
    }

    /// Todas as de um tipo, também as revogadas (o histórico dos workflows).
    pub(crate) fn approvals_of_kind(&self, kind: ApprovalKind) -> anyhow::Result<Vec<Approval>> {
        read_rows(&self.read(), "SELECT data FROM approvals WHERE kind = ?1", [kind.as_str()])
    }

    pub(crate) fn approval(&self, id: Uuid) -> anyhow::Result<Option<Approval>> {
        let data = self
            .read()
            .query_row("SELECT data FROM approvals WHERE id = ?1", [id.to_string()], |r| r.get::<_, String>(0))
            .optional()?;
        Ok(data.map(|d| serde_json::from_str(&d)).transpose()?)
    }

    /// Se este conteúdo tem aprovação em vigor onde vale.
    pub(crate) fn content_approved(&self, kind: ApprovalKind, repo_key: &str, subject: &str, sha256: &str) -> anyhow::Result<bool> {
        Ok(self.read().query_row(
            "SELECT EXISTS (SELECT 1 FROM approvals WHERE kind = ?1 AND repo_key = ?2 AND subject = ?3 AND sha256 = ?4
                 AND approved_at IS NOT NULL AND revoked_at IS NULL)",
            params![kind.as_str(), repo_key, subject, sha256],
            |r| r.get(0),
        )?)
    }

    /// Deixa o conteúdo pendente, com o resumo novo, e tira os pendentes de outros hashes do mesmo assunto (só vale o
    /// conteúdo de agora). Se ele já tem aprovação em vigor (outro pedido chegou antes), devolve essa.
    pub(crate) fn request_approval(&self, request: Approval) -> anyhow::Result<Approval> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let rows = of_subject(&tx, request.kind, &request.repo_key, &request.subject)?;
        let same = rows.iter().find(|a| a.sha256 == request.sha256);
        if let Some(found) = same.filter(|a| a.state == ApprovalState::Approved) {
            return Ok(found.clone());
        }
        for stale in rows.iter().filter(|a| a.state == ApprovalState::Pending && a.sha256 != request.sha256) {
            tx.execute("DELETE FROM approvals WHERE id = ?1", [stale.id.to_string()])?;
        }
        let pending = Approval {
            id: same.map_or(request.id, |a| a.id),
            state: ApprovalState::Pending,
            approved_at: None,
            revoked_at: None,
            ..request
        };
        write(&tx, &pending)?;
        tx.commit()?;
        Ok(pending)
    }

    /// Aprova o conteúdo `seen` do assunto. O pendente, se houver, precisa ser esse mesmo conteúdo; sem pendente,
    /// vale aprovar de novo um conteúdo já conhecido (aprovado ou revogado).
    pub(crate) fn approve_content(&self, kind: ApprovalKind, repo_key: &str, subject: &str, seen: &str) -> anyhow::Result<ApproveOutcome> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let rows = of_subject(&tx, kind, repo_key, subject)?;
        if let Some(pending) = rows.iter().find(|a| a.state == ApprovalState::Pending)
            && pending.sha256 != seen
        {
            return Ok(ApproveOutcome::Changed(pending.sha256.clone()));
        }
        let Some(found) = rows.into_iter().find(|a| a.sha256 == seen) else {
            return Ok(ApproveOutcome::Missing);
        };
        if found.state == ApprovalState::Approved {
            return Ok(ApproveOutcome::Approved(Box::new(found)));
        }
        let approved = Approval { state: ApprovalState::Approved, approved_at: Some(Utc::now()), revoked_at: None, ..found };
        write(&tx, &approved)?;
        tx.commit()?;
        Ok(ApproveOutcome::Approved(Box::new(approved)))
    }

    /// Revoga a aprovação; um pedido pendente revogado só some da lista. `None`: não existe.
    pub(crate) fn revoke_approval(&self, id: Uuid) -> anyhow::Result<Option<Approval>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let data = tx
            .query_row("SELECT data FROM approvals WHERE id = ?1", [id.to_string()], |r| r.get::<_, String>(0))
            .optional()?;
        let Some(data) = data else { return Ok(None) };
        let found: Approval = serde_json::from_str(&data)?;
        if found.state == ApprovalState::Revoked {
            return Ok(Some(found));
        }
        let revoked = Approval { state: ApprovalState::Revoked, revoked_at: Some(Utc::now()), ..found };
        write(&tx, &revoked)?;
        tx.commit()?;
        Ok(Some(revoked))
    }
}
