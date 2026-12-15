//! Os apps instalados pela loja no `Manager` (tipos em `crate::apps::installed`, gravação em `store/apps.rs`). Quem
//! instala e remove é o daemon (`apps/install.rs`), que cria os objetos pelas operações de sempre do `Manager` e
//! registra aqui o que criou.

use uuid::Uuid;

use super::{Manager, ManagerError, Result};
use crate::apps::installed::InstalledApp;

impl Manager {
    /// Os apps instalados, os mais recentes primeiro.
    pub fn installed_apps(&self) -> Result<Vec<InstalledApp>> {
        Ok(crate::store::off_runtime(|| self.inner.store.installed_apps())?)
    }

    pub fn installed_app(&self, id: Uuid) -> Result<InstalledApp> {
        crate::store::off_runtime(|| self.inner.store.installed_app(id))?
            .ok_or_else(|| ManagerError::StoreNotFound(format!("app instalado {id}")))
    }

    /// O app instalado de uma fonte, se houver.
    pub fn installed_app_by_name(&self, source: &str, app: &str) -> Result<Option<InstalledApp>> {
        Ok(self.installed_apps()?.into_iter().find(|a| a.source == source && a.app == app))
    }

    /// Grava o registro da instalação. Conflito se o mesmo app da mesma fonte já está instalado.
    pub fn save_installed_app(&self, app: &InstalledApp) -> Result<()> {
        if crate::store::off_runtime(|| self.inner.store.save_installed_app(app))? {
            Ok(())
        } else {
            Err(ManagerError::Conflict(format!("{}/{} já está instalado", app.source, app.app)))
        }
    }

    /// Tira o registro (o que o app criou é tratado por quem remove).
    pub fn delete_installed_app(&self, id: Uuid) -> Result<()> {
        if crate::store::off_runtime(|| self.inner.store.delete_installed_app(id))? {
            Ok(())
        } else {
            Err(ManagerError::StoreNotFound(format!("app instalado {id}")))
        }
    }
}
