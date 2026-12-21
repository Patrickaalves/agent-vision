//! Persistência dos chamados (`crate::cases`): o JSON inteiro em `data` (ADR 0002). [`Store::update_case`] relê e grava
//! na mesma transação, então duas mudanças seguidas (um passo e a etapa) não se apagam.

use rusqlite::{Connection, OptionalExtension, params};
use uuid::Uuid;

use super::Store;
use crate::cases::Case;

pub(super) fn init(conn: &Connection) -> anyhow::Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, data TEXT NOT NULL);")?;
    Ok(())
}

fn one(conn: &Connection, id: Uuid) -> anyhow::Result<Option<Case>> {
    let data = conn
        .query_row("SELECT data FROM cases WHERE id = ?1", [id.to_string()], |r| r.get::<_, String>(0))
        .optional()?;
    Ok(data.map(|data| serde_json::from_str(&data)).transpose()?)
}

fn all(conn: &Connection) -> anyhow::Result<Vec<Case>> {
    let mut stmt = conn.prepare("SELECT data FROM cases ORDER BY rowid")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

fn write(conn: &Connection, case: &Case) -> anyhow::Result<()> {
    conn.execute(
        "INSERT INTO cases(id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![case.id.to_string(), serde_json::to_string(case)?],
    )?;
    Ok(())
}

impl Store {
    pub(crate) fn cases(&self) -> anyhow::Result<Vec<Case>> {
        all(&self.read())
    }

    pub(crate) fn case(&self, id: Uuid) -> anyhow::Result<Option<Case>> {
        one(&self.read(), id)
    }

    /// Grava um chamado novo se `free` aceitar os que já existem, tudo numa transação: dois pedidos ao mesmo tempo
    /// não cadastram a mesma pasta duas vezes.
    pub(crate) fn insert_case(&self, case: &Case, free: impl FnOnce(&[Case]) -> bool) -> anyhow::Result<bool> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if !free(&all(&tx)?) {
            return Ok(false);
        }
        write(&tx, case)?;
        tx.commit()?;
        Ok(true)
    }

    /// Relê o chamado, aplica `f` e grava. `None`: não existe.
    pub(crate) fn update_case(&self, id: Uuid, f: impl FnOnce(&mut Case)) -> anyhow::Result<Option<Case>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let Some(mut case) = one(&tx, id)? else { return Ok(None) };
        f(&mut case);
        case.id = id;
        case.updated_at = chrono::Utc::now();
        write(&tx, &case)?;
        tx.commit()?;
        Ok(Some(case))
    }

    pub(crate) fn delete_case(&self, id: Uuid) -> anyhow::Result<bool> {
        Ok(self.conn().execute("DELETE FROM cases WHERE id = ?1", [id.to_string()])? > 0)
    }
}
