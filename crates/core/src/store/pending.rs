//! Persistência das pendências (`crate::pending`): o JSON inteiro em `data` (ADR 0002) e, ao lado, só as colunas
//! que filtram ou ordenam (`project_id`, `task_id`, `state`, `kind`, `dedupe_key`, `group_key`, `group_order`,
//! `created_at`, `closed_at`). O `seq` é a chave da tabela (o «#12») e vem da coluna na leitura.
//!
//! - **O banco guarda só aberta, respondida ou cancelada.** Vencida é calculada na leitura ([`Pending::settle`]);
//!   gravar uma vencida grava aberta.
//! - **Uma chave aberta por projeto:** o índice único `(project_id, dedupe_key)` vale enquanto a pendência está
//!   aberta ou vencida; criar com a chave de uma aberta devolve a existente ([`Inserted::Existing`]). Fora de
//!   projetos, `project_id` é texto vazio, para o índice valer também ali.
//! - Os limites contra enchente são conferidos na mesma transação da gravação ([`Store::insert_pending`]), e quem
//!   muda uma pendência relê e grava numa transação só ([`Store::update_pending`]).

use chrono::{DateTime, Duration, Utc};
use rusqlite::types::Value;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params, params_from_iter};
use uuid::Uuid;

use super::Store;
use crate::pending::{DEFAULT_LIST, MAX_CREATED_PER_HOUR, MAX_LIST, MAX_OPEN_PER_TASK, Pending, PendingFilter, PendingState};

pub(super) fn init(conn: &Connection) -> anyhow::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS pending (
             seq INTEGER PRIMARY KEY AUTOINCREMENT,
             id TEXT NOT NULL UNIQUE,
             project_id TEXT NOT NULL DEFAULT '',
             task_id TEXT NOT NULL,
             kind TEXT NOT NULL,
             state TEXT NOT NULL,
             dedupe_key TEXT NOT NULL DEFAULT '',
             group_key TEXT NOT NULL DEFAULT '',
             group_order INTEGER NOT NULL DEFAULT 0,
             created_at TEXT NOT NULL,
             closed_at TEXT,
             data TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS pending_state ON pending(state, project_id, seq);
         CREATE INDEX IF NOT EXISTS pending_task ON pending(task_id, state);
         CREATE INDEX IF NOT EXISTS pending_created ON pending(project_id, created_at);
         CREATE INDEX IF NOT EXISTS pending_group ON pending(group_key, group_order, seq) WHERE group_key <> '';
         CREATE UNIQUE INDEX IF NOT EXISTS pending_dedupe ON pending(project_id, dedupe_key)
             WHERE dedupe_key <> '' AND state IN ('open', 'expired');",
    )?;
    Ok(())
}

/// Hora num formato que ordena como texto.
fn time(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(chrono::SecondsFormat::Micros, true)
}

fn project_key(project: Option<Uuid>) -> String {
    project.map(|p| p.to_string()).unwrap_or_default()
}

/// O estado como o banco guarda: vencida é aberta.
fn stored_state(state: PendingState) -> &'static str {
    match state {
        PendingState::Expired => PendingState::Open.as_str(),
        other => other.as_str(),
    }
}

/// Recusa da criação por limite; a frase diz o que fazer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PendingRefused {
    TooManyOpen,
    TooManyPerHour { retry_at: DateTime<Utc> },
}

impl std::fmt::Display for PendingRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PendingRefused::TooManyOpen => write!(
                f,
                "esta tarefa já tem {MAX_OPEN_PER_TASK} pendências abertas: cancele uma com `pending_cancel` antes de criar outra"
            ),
            PendingRefused::TooManyPerHour { retry_at } => write!(
                f,
                "o projeto já criou {MAX_CREATED_PER_HOUR} pendências na última hora: tente de novo depois de {} (UTC)",
                retry_at.format("%H:%M")
            ),
        }
    }
}

/// O que a criação fez.
#[derive(Debug, Clone)]
pub(crate) enum Inserted {
    New(Pending),
    /// Já havia uma aberta (ou vencida) com a mesma chave no projeto: nada foi gravado.
    Existing(Pending),
}

fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(i64, String)> {
    Ok((row.get(0)?, row.get(1)?))
}

fn decode((seq, data): (i64, String), now: DateTime<Utc>) -> anyhow::Result<Pending> {
    let mut pending: Pending = serde_json::from_str(&data)?;
    pending.seq = seq;
    Ok(pending.settle(now))
}

fn one(conn: &Connection, id: Uuid, now: DateTime<Utc>) -> anyhow::Result<Option<Pending>> {
    conn.query_row("SELECT seq, data FROM pending WHERE id = ?1", [id.to_string()], read_row)
        .optional()?
        .map(|row| decode(row, now))
        .transpose()
}

/// Grava as colunas e o JSON de uma pendência que já existe.
fn write(conn: &Connection, pending: &Pending) -> anyhow::Result<()> {
    let state = stored_state(pending.state);
    let open = pending.state == PendingState::Expired;
    let stored = Pending { state: if open { PendingState::Open } else { pending.state }, seq: 0, ..pending.clone() };
    conn.execute(
        "UPDATE pending SET state = ?2, group_key = ?3, group_order = ?4, closed_at = ?5, data = ?6 WHERE id = ?1",
        params![
            pending.id.to_string(),
            state,
            pending.group.as_ref().map(|g| g.key.as_str()).unwrap_or_default(),
            pending.group.as_ref().map_or(0, |g| g.order),
            pending.closed_at().map(time),
            serde_json::to_string(&stored)?,
        ],
    )?;
    Ok(())
}

/// Ordem da lista: vencidas primeiro, depois as abertas da mais antiga para a mais nova, e por fim as fechadas
/// da mais nova para a mais antiga.
fn sort(list: &mut [Pending]) {
    list.sort_by_key(|p| match p.state {
        PendingState::Expired => (0, p.seq),
        PendingState::Open => (1, p.seq),
        _ => (2, -p.seq),
    });
}

impl Store {
    /// Grava uma pendência nova, conferindo na mesma transação a chave de deduplicação e os limites. O `seq` vem
    /// da gravação.
    pub(crate) fn insert_pending(&self, pending: &Pending, now: DateTime<Utc>) -> anyhow::Result<Result<Inserted, PendingRefused>> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let project = project_key(pending.project_id);
        if let Some(key) = pending.dedupe_key.as_deref() {
            let existing = tx
                .query_row(
                    "SELECT seq, data FROM pending WHERE project_id = ?1 AND dedupe_key = ?2 AND state IN ('open', 'expired')",
                    params![project, key],
                    read_row,
                )
                .optional()?;
            if let Some(row) = existing {
                return Ok(Ok(Inserted::Existing(decode(row, now)?)));
            }
        }
        let open: i64 = tx.query_row(
            "SELECT COUNT(*) FROM pending WHERE task_id = ?1 AND state IN ('open', 'expired')",
            [pending.task_id.to_string()],
            |r| r.get(0),
        )?;
        if open as usize >= MAX_OPEN_PER_TASK {
            return Ok(Err(PendingRefused::TooManyOpen));
        }
        let hour_ago = now - Duration::hours(1);
        let recent: Vec<String> = tx
            .prepare("SELECT created_at FROM pending WHERE project_id = ?1 AND created_at > ?2 ORDER BY created_at")?
            .query_map(params![project, time(hour_ago)], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        if recent.len() >= MAX_CREATED_PER_HOUR {
            // Volta a caber quando a mais antiga da janela sair dela.
            let oldest = DateTime::parse_from_rfc3339(&recent[recent.len() - MAX_CREATED_PER_HOUR])
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or(now);
            return Ok(Err(PendingRefused::TooManyPerHour { retry_at: oldest + Duration::hours(1) }));
        }
        let stored = Pending { seq: 0, state: PendingState::Open, ..pending.clone() };
        tx.execute(
            "INSERT INTO pending(id, project_id, task_id, kind, state, dedupe_key, group_key, group_order, created_at, data)
             VALUES (?1, ?2, ?3, ?4, 'open', ?5, ?6, ?7, ?8, ?9)",
            params![
                pending.id.to_string(),
                project,
                pending.task_id.to_string(),
                pending.kind.as_str(),
                pending.dedupe_key.as_deref().unwrap_or_default(),
                pending.group.as_ref().map(|g| g.key.as_str()).unwrap_or_default(),
                pending.group.as_ref().map_or(0, |g| g.order),
                time(pending.created_at),
                serde_json::to_string(&stored)?,
            ],
        )?;
        let seq = tx.last_insert_rowid();
        tx.commit()?;
        Ok(Ok(Inserted::New(Pending { seq, ..pending.clone() })))
    }

    pub(crate) fn pending(&self, id: Uuid, now: DateTime<Utc>) -> anyhow::Result<Option<Pending>> {
        one(&self.read(), id, now)
    }

    /// A pendência pelo número (`#12`).
    pub(crate) fn pending_by_seq(&self, seq: i64, now: DateTime<Utc>) -> anyhow::Result<Option<Pending>> {
        self.read()
            .query_row("SELECT seq, data FROM pending WHERE seq = ?1", [seq], read_row)
            .optional()?
            .map(|row| decode(row, now))
            .transpose()
    }

    /// As confirmações de workflow (a chave `workflow:<execução>:<passo>:<rodada>` que o motor põe), das mais novas,
    /// de um projeto ou de todos: o histórico dos workflows.
    pub(crate) fn workflow_pending(&self, project: Option<Uuid>, limit: usize, now: DateTime<Utc>) -> anyhow::Result<Vec<Pending>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT seq, data FROM pending WHERE dedupe_key LIKE 'workflow:%' AND (?1 IS NULL OR project_id = ?1)
             ORDER BY seq DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![project.map(|p| p.to_string()), limit as i64], read_row)?;
        rows.map(|row| decode(row?, now)).collect()
    }

    /// A lista com os filtros, vencidas primeiro ([`sort`]). Aberta e vencida saem da mesma coluna e se separam
    /// depois do cálculo.
    pub(crate) fn list_pending(&self, filter: &PendingFilter, now: DateTime<Utc>) -> anyhow::Result<Vec<Pending>> {
        let mut sql = String::from("SELECT seq, data FROM pending WHERE 1 = 1");
        let mut args: Vec<Value> = Vec::new();
        if let Some(state) = filter.state {
            args.push(stored_state(state).to_owned().into());
            sql.push_str(&format!(" AND state = ?{}", args.len()));
        }
        if let Some(kind) = filter.kind {
            args.push(kind.as_str().to_owned().into());
            sql.push_str(&format!(" AND kind = ?{}", args.len()));
        }
        if let Some(project) = filter.project {
            args.push(project.to_string().into());
            sql.push_str(&format!(" AND project_id = ?{}", args.len()));
        }
        if let Some(task) = filter.task {
            args.push(task.to_string().into());
            sql.push_str(&format!(" AND task_id = ?{}", args.len()));
        }
        if let Some(group) = filter.group.as_deref() {
            args.push(group.to_owned().into());
            sql.push_str(&format!(" AND group_key = ?{}", args.len()));
        }
        // As abertas inteiras (o limite por tarefa e por hora as mantém poucas); as fechadas, as mais novas.
        let limit = filter.limit.unwrap_or(DEFAULT_LIST).clamp(1, MAX_LIST);
        sql.push_str(&format!(" ORDER BY state <> 'open', seq DESC LIMIT {limit}"));
        let conn = self.read();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args), read_row)?;
        let mut list = Vec::new();
        for row in rows {
            let pending = decode(row?, now)?;
            if filter.state.is_none_or(|state| state == pending.state) {
                list.push(pending);
            }
        }
        sort(&mut list);
        Ok(list)
    }

    /// As pendências de um grupo, em todos os estados, na ordem da série: `group.order` e depois o número.
    pub(crate) fn pending_series(&self, key: &str, project: Option<Uuid>, now: DateTime<Utc>) -> anyhow::Result<Vec<Pending>> {
        let conn = self.read();
        let (sql, args): (&str, Vec<Value>) = match project {
            Some(project) => (
                "SELECT seq, data FROM pending WHERE group_key = ?1 AND project_id = ?2 ORDER BY group_order, seq LIMIT 500",
                vec![key.to_owned().into(), project.to_string().into()],
            ),
            None => ("SELECT seq, data FROM pending WHERE group_key = ?1 ORDER BY group_order, seq LIMIT 500", vec![key.to_owned().into()]),
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params_from_iter(args), read_row)?;
        rows.map(|row| decode(row?, now)).collect()
    }

    /// O título já gravado do grupo no projeto (o da primeira pendência dele).
    pub(crate) fn pending_group_title(&self, key: &str, project: Option<Uuid>) -> anyhow::Result<Option<String>> {
        let data: Option<String> = self
            .read()
            .query_row(
                "SELECT data FROM pending WHERE group_key = ?1 AND project_id = ?2 ORDER BY seq LIMIT 1",
                params![key, project_key(project)],
                |r| r.get(0),
            )
            .optional()?;
        Ok(data.and_then(|d| serde_json::from_str::<Pending>(&d).ok()).and_then(|p| p.group).map(|g| g.title))
    }

    /// Relê a pendência, aplica `f` e grava numa transação. `f` decide se grava (`Ok`) ou recusa (`Err`, nada é
    /// gravado). `None`: não existe.
    pub(crate) fn update_pending<T, E>(
        &self,
        id: Uuid,
        now: DateTime<Utc>,
        f: impl FnOnce(&mut Pending) -> Result<T, E>,
    ) -> anyhow::Result<Option<Result<(Pending, T), E>>> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(mut pending) = one(&tx, id, now)? else {
            return Ok(None);
        };
        let value = match f(&mut pending) {
            Ok(value) => value,
            Err(e) => return Ok(Some(Err(e))),
        };
        pending.id = id;
        write(&tx, &pending)?;
        tx.commit()?;
        Ok(Some(Ok((pending.settle(now), value))))
    }

    /// Apaga as fechadas antes de `before` e devolve os ids, para o `Manager` apagar as cópias das imagens.
    pub(crate) fn prune_pending(&self, before: DateTime<Utc>) -> anyhow::Result<Vec<Uuid>> {
        let conn = self.conn();
        let ids: Vec<String> = conn
            .prepare("DELETE FROM pending WHERE state IN ('answered', 'cancelled') AND closed_at < ?1 RETURNING id")?
            .query_map([time(before)], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(ids.iter().filter_map(|id| id.parse().ok()).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pending::{PendingAnswer, PendingAnswerForm, PendingGroupInput, PendingInput, PendingKind, build};

    fn input(title: &str) -> PendingInput {
        PendingInput { title: title.into(), context: "contexto".into(), ..Default::default() }
    }

    fn create(store: &Store, input: &PendingInput, task: Uuid, project: Option<Uuid>, now: DateTime<Utc>) -> Result<Inserted, PendingRefused> {
        let pending = build(input, task, project, now).unwrap();
        store.insert_pending(&pending, now).unwrap()
    }

    fn new(store: &Store, input: &PendingInput, task: Uuid, project: Option<Uuid>) -> Pending {
        match create(store, input, task, project, Utc::now()).unwrap() {
            Inserted::New(p) => p,
            Inserted::Existing(p) => panic!("já existia: #{}", p.seq),
        }
    }

    fn answer(store: &Store, id: Uuid) {
        store
            .update_pending(id, Utc::now(), |p| {
                p.state = PendingState::Answered;
                p.answer = Some(PendingAnswer { attachments: Vec::new(),
                    form: PendingAnswerForm::Other,
                    option: None,
                    text: Some("ok".into()),
                    by: "app".into(),
                    at: Utc::now(),
                });
                Ok::<_, ()>(())
            })
            .unwrap()
            .unwrap()
            .unwrap();
    }

    #[test]
    fn mesma_chave_aberta_devolve_a_existente_e_fechada_cria_outra() {
        let store = Store::in_memory().unwrap();
        let (task, project) = (Uuid::new_v4(), Some(Uuid::new_v4()));
        let keyed = PendingInput { dedupe_key: Some("banco".into()), ..input("Qual banco?") };
        let first = new(&store, &keyed, task, project);
        assert_eq!(first.seq, 1);
        match create(&store, &keyed, task, project, Utc::now()).unwrap() {
            Inserted::Existing(p) => assert_eq!(p.id, first.id),
            Inserted::New(_) => panic!("devia devolver a existente"),
        }
        // Outro projeto, outra chave.
        new(&store, &keyed, task, Some(Uuid::new_v4()));
        answer(&store, first.id);
        let second = new(&store, &keyed, task, project);
        assert_ne!(second.id, first.id);
        assert_eq!(store.pending_by_seq(second.seq, Utc::now()).unwrap().unwrap().id, second.id);
    }

    #[test]
    fn limites_recusam_com_o_motivo() {
        let store = Store::in_memory().unwrap();
        let task = Uuid::new_v4();
        for i in 0..MAX_OPEN_PER_TASK {
            new(&store, &input(&format!("p{i}")), task, None);
        }
        let refused = create(&store, &input("mais uma"), task, None, Utc::now()).unwrap_err();
        assert_eq!(refused, PendingRefused::TooManyOpen);
        assert!(refused.to_string().contains("pending_cancel"));

        // Por hora no projeto, somando tarefas diferentes.
        let project = Some(Uuid::new_v4());
        for i in 0..MAX_CREATED_PER_HOUR {
            new(&store, &input(&format!("h{i}")), Uuid::new_v4(), project);
        }
        let refused = create(&store, &input("demais"), Uuid::new_v4(), project, Utc::now()).unwrap_err();
        assert!(matches!(refused, PendingRefused::TooManyPerHour { .. }));
        assert!(refused.to_string().contains("tente de novo depois de"));
        // Uma hora depois, cabe de novo.
        assert!(create(&store, &input("depois"), Uuid::new_v4(), project, Utc::now() + Duration::minutes(61)).is_ok());
    }

    #[test]
    fn serie_ordenada_pela_ordem_e_depois_pelo_numero() {
        let store = Store::in_memory().unwrap();
        let (task, project) = (Uuid::new_v4(), Some(Uuid::new_v4()));
        let grouped = |title: &str, order| PendingInput {
            group: Some(PendingGroupInput { key: "cache".into(), title: Some("Cache".into()), order: Some(order) }),
            ..input(title)
        };
        let c = new(&store, &grouped("c", 3), task, project);
        let a = new(&store, &grouped("a", 1), task, project);
        let b1 = new(&store, &grouped("b1", 2), task, project);
        let b2 = new(&store, &grouped("b2", 2), task, project);
        new(&store, &input("solta"), task, project);
        answer(&store, a.id);
        let series = store.pending_series("cache", project, Utc::now()).unwrap();
        let ids: Vec<Uuid> = series.iter().map(|p| p.id).collect();
        assert_eq!(ids, [a.id, b1.id, b2.id, c.id]);
        // Responder uma não muda as outras.
        assert_eq!(series.iter().filter(|p| p.state == PendingState::Open).count(), 3);
        assert_eq!(store.pending_group_title("cache", project).unwrap().as_deref(), Some("Cache"));
        let filtered = store.list_pending(&PendingFilter { group: Some("cache".into()), ..Default::default() }, Utc::now()).unwrap();
        assert_eq!(filtered.len(), 4);
    }

    #[test]
    fn vencida_e_calculada_na_leitura_e_filtrada_a_parte() {
        let store = Store::in_memory().unwrap();
        let task = Uuid::new_v4();
        let old = new(&store, &input("velha"), task, None);
        let fresh = new(&store, &input("nova"), task, None);
        let later = Utc::now() + Duration::days(crate::pending::STALE_DAYS) + Duration::minutes(1);
        // Só a velha fica parada: a nova recebeu uma mudança depois.
        store.update_pending(fresh.id, later, |p| {
            p.updated_at = later;
            Ok::<_, ()>(())
        }).unwrap().unwrap().unwrap();
        assert_eq!(store.pending(old.id, later).unwrap().unwrap().state, PendingState::Expired);
        let expired = store.list_pending(&PendingFilter { state: Some(PendingState::Expired), ..Default::default() }, later).unwrap();
        assert_eq!(expired.iter().map(|p| p.id).collect::<Vec<_>>(), [old.id]);
        let open = store.list_pending(&PendingFilter { state: Some(PendingState::Open), ..Default::default() }, later).unwrap();
        assert_eq!(open.iter().map(|p| p.id).collect::<Vec<_>>(), [fresh.id]);
        // Vencidas primeiro na lista sem filtro; o banco continua com «open».
        let all = store.list_pending(&PendingFilter::default(), later).unwrap();
        assert_eq!(all[0].id, old.id);
        let stored: String = store.read().query_row("SELECT state FROM pending WHERE id = ?1", [old.id.to_string()], |r| r.get(0)).unwrap();
        assert_eq!(stored, "open");
        // Gravar uma vencida grava aberta, e o índice da chave continua valendo.
        let (written, ()) = store.update_pending(old.id, later, |_| Ok::<_, ()>(())).unwrap().unwrap().unwrap();
        assert_eq!(written.state, PendingState::Expired);
    }

    #[test]
    fn fechadas_antigas_saem_na_limpeza() {
        let store = Store::in_memory().unwrap();
        let task = Uuid::new_v4();
        let closed = new(&store, &input("fechada"), task, None);
        let open = new(&store, &input("aberta"), task, None);
        answer(&store, closed.id);
        assert!(store.prune_pending(Utc::now() - Duration::days(1)).unwrap().is_empty());
        assert_eq!(store.prune_pending(Utc::now() + Duration::minutes(1)).unwrap(), [closed.id]);
        assert!(store.pending(closed.id, Utc::now()).unwrap().is_none());
        assert!(store.pending(open.id, Utc::now()).unwrap().is_some());
    }

    #[test]
    fn banco_antigo_sem_a_tabela_abre_e_ganha_a_tabela() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE tasks (id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL);",
        )
        .unwrap();
        let store = Store::init(conn).unwrap();
        let p = new(&store, &PendingInput { kind: PendingKind::Design, ..input("tela") }, Uuid::new_v4(), None);
        assert_eq!(store.pending(p.id, Utc::now()).unwrap().unwrap().kind, PendingKind::Design);
    }
}
