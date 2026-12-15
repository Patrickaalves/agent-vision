//! Persistência dos apps instalados pela loja (`crate::apps::installed::InstalledApp`): o JSON inteiro em `data`
//! (ADR 0002) e, em colunas, a fonte e o app, únicos juntos (um app instalado uma vez só).

use rusqlite::{Connection, OptionalExtension, params};
use uuid::Uuid;

use super::Store;
use crate::apps::installed::InstalledApp;

pub(super) fn init(conn: &Connection) -> anyhow::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS installed_apps (
             id           TEXT PRIMARY KEY,
             source       TEXT NOT NULL,
             app          TEXT NOT NULL,
             installed_at TEXT NOT NULL,
             data         TEXT NOT NULL
         );
         CREATE UNIQUE INDEX IF NOT EXISTS installed_apps_app ON installed_apps(source, app);",
    )?;
    Ok(())
}

impl Store {
    /// Os apps instalados, os mais recentes primeiro.
    pub fn installed_apps(&self) -> anyhow::Result<Vec<InstalledApp>> {
        let conn = self.read();
        let mut stmt = conn.prepare("SELECT data FROM installed_apps ORDER BY installed_at DESC")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    pub fn installed_app(&self, id: Uuid) -> anyhow::Result<Option<InstalledApp>> {
        let data = self
            .read()
            .query_row("SELECT data FROM installed_apps WHERE id = ?1", [id.to_string()], |r| r.get::<_, String>(0))
            .optional()?;
        Ok(data.map(|data| serde_json::from_str(&data)).transpose()?)
    }

    /// Grava o registro. `false` (e nada gravado) se o mesmo app da mesma fonte já está instalado com outro id.
    pub fn save_installed_app(&self, app: &InstalledApp) -> anyhow::Result<bool> {
        let conn = self.conn();
        let taken: Option<String> = conn
            .query_row(
                "SELECT id FROM installed_apps WHERE source = ?1 AND app = ?2",
                params![app.source, app.app],
                |r| r.get(0),
            )
            .optional()?;
        if taken.is_some_and(|id| id != app.id.to_string()) {
            return Ok(false);
        }
        conn.execute(
            "INSERT INTO installed_apps(id, source, app, installed_at, data) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET source = excluded.source, app = excluded.app,
                 installed_at = excluded.installed_at, data = excluded.data",
            params![app.id.to_string(), app.source, app.app, app.installed_at.to_rfc3339(), serde_json::to_string(app)?],
        )?;
        Ok(true)
    }

    /// Apaga o registro; `false` se não existia.
    pub fn delete_installed_app(&self, id: Uuid) -> anyhow::Result<bool> {
        Ok(self.conn().execute("DELETE FROM installed_apps WHERE id = ?1", [id.to_string()])? > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apps::TrustLevel;
    use crate::apps::installed::{CreatedItem, CreatedKind, InstalledFile};

    fn installed(source: &str, app: &str) -> InstalledApp {
        InstalledApp {
            id: Uuid::new_v4(),
            source: source.into(),
            app: app.into(),
            version: "1.0.0".into(),
            name: "Exemplo".into(),
            manifest_sha256: "a".repeat(64),
            trust: TrustLevel::Community,
            project: None,
            required_by: None,
            plan_hash: "sha256:x".into(),
            installed_at: chrono::Utc::now(),
            created: vec![CreatedItem {
                kind: CreatedKind::Skill,
                item: "skill/exemplo".into(),
                target: "exemplo".into(),
                label: "exemplo".into(),
                sha256: "b".repeat(64),
                approval: None,
            }],
            files: vec![InstalledFile { path: "apps/exemplo/SKILL.md".into(), sha256: "c".repeat(64) }],
            approval: None,
            secrets: Vec::new(),
            config: Default::default(),
            hosts: Vec::new(),
        }
    }

    #[test]
    fn apps_registro_grava_le_e_apaga() {
        let store = Store::in_memory().unwrap();
        let app = installed("loja", "exemplo");
        assert!(store.save_installed_app(&app).unwrap());
        assert_eq!(store.installed_app(app.id).unwrap().as_ref(), Some(&app));
        assert!(!store.save_installed_app(&installed("loja", "exemplo")).unwrap(), "o mesmo app, outra linha");
        assert!(store.save_installed_app(&installed("outra", "exemplo")).unwrap(), "outra fonte pode");
        assert_eq!(store.installed_apps().unwrap().len(), 2);
        assert!(store.delete_installed_app(app.id).unwrap());
        assert!(!store.delete_installed_app(app.id).unwrap());
        assert_eq!(store.installed_app(app.id).unwrap(), None);
    }
}
