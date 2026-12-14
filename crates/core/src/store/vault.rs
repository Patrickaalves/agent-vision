//! Os nomes do cofre (`vault_names`): só o nome e a data em que foi definido. **O valor nunca passa por aqui**:
//! ele fica no chaveiro do sistema (`av-daemon`, `vault.rs`), e nenhum tipo ou consulta deste módulo o conhece.
//! A tabela existe para listar o que o cofre guarda (o chaveiro não lista só os nossos) e para o app mostrar
//! quais nomes faltam.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, params};

use super::{Store, utc};

/// Um segredo do cofre, sem o valor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultName {
    pub name: String,
    /// Quando o nome entrou no cofre (trocar o valor não muda).
    pub created_at: DateTime<Utc>,
}

pub(super) fn init(conn: &Connection) -> anyhow::Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS vault_names (name TEXT PRIMARY KEY, created_at TEXT NOT NULL);")?;
    Ok(())
}

impl Store {
    /// Registra o nome. Já existindo, não muda nada (a data é a da primeira vez).
    pub fn vault_add(&self, name: &str) -> anyhow::Result<()> {
        self.conn().execute(
            "INSERT INTO vault_names (name, created_at) VALUES (?1, ?2) ON CONFLICT(name) DO NOTHING",
            params![name, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    /// Tira o nome. Devolve se ele estava registrado.
    pub fn vault_remove(&self, name: &str) -> anyhow::Result<bool> {
        Ok(self.conn().execute("DELETE FROM vault_names WHERE name = ?1", [name])? > 0)
    }

    /// Os nomes registrados, em ordem alfabética.
    pub fn vault_names(&self) -> anyhow::Result<Vec<VaultName>> {
        let conn = self.read();
        let mut stmt = conn.prepare("SELECT name, created_at FROM vault_names ORDER BY name")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        rows.map(|row| {
            let (name, created_at) = row?;
            Ok(VaultName { name, created_at: utc(Some(created_at)).unwrap_or_default() })
        })
        .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nomes_sem_repetir_e_na_ordem() {
        let store = Store::in_memory().unwrap();
        assert!(store.vault_names().unwrap().is_empty());
        store.vault_add("jira").unwrap();
        store.vault_add("a/b/c").unwrap();
        let first = store.vault_names().unwrap();
        assert_eq!(first.iter().map(|n| n.name.as_str()).collect::<Vec<_>>(), ["a/b/c", "jira"]);
        // Definir de novo (trocar o valor) não duplica nem muda a data.
        store.vault_add("jira").unwrap();
        assert_eq!(store.vault_names().unwrap(), first);
        assert!(store.vault_remove("jira").unwrap());
        assert!(!store.vault_remove("jira").unwrap());
        assert_eq!(store.vault_names().unwrap().len(), 1);
    }

    #[test]
    fn banco_antigo_sem_a_tabela_continua_abrindo() {
        let conn = Connection::open_in_memory().unwrap();
        init(&conn).unwrap();
        init(&conn).unwrap();
        let columns: Vec<String> = conn
            .prepare("SELECT name FROM pragma_table_info('vault_names') ORDER BY cid")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(columns, ["name", "created_at"], "só o nome e a data: nunca uma coluna de valor");
    }
}
