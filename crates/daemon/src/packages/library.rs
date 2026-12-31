//! O que a loja entrega e vira algo do usuário: servidor MCP, skill, preset e workflow (ADR 0101). As regras, com o que acontece com o que a
//! pessoa mudou, estão em `av_core::manager` (`manager/packages.rs`). Aqui ficam o registro em disco e o processo dos servidores.
//!
//! - **O plano vem antes** ([`Packages::plan`]): baixa e confere o pacote, e diz o que muda aqui, sem mudar nada.
//! - **Uma instalação que falha no meio se desfaz.** Numa atualização, o que já foi trocado fica registrado, e tentar de novo continua dali.
//! - **Quem apagou tudo o que o pacote criou não o tem mais instalado.**

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use av_core::manager::Delivery;
use av_core::packages::catalog::CatalogPackage;
use av_core::packages::library::{self, Texts};
use av_core::packages::{self, Class, InstalledPackage, ItemKind, PackageInstall, PackageItem, PackagePlan, RevokedAction};
use av_core::{Manager, ManagerError};
use chrono::Utc;

use super::{Files, Packages, Result, StoreError, blocking, discard, save_package};
use crate::connections::Connections;

/// Quem guarda o que a loja cria.
#[derive(Clone)]
pub(crate) struct Library {
    pub manager: Manager,
    pub connections: Arc<Connections>,
}

impl From<ManagerError> for StoreError {
    fn from(e: ManagerError) -> Self {
        match e {
            ManagerError::Conflict(_) | ManagerError::Invalid(_) => Self::Conflict(e.to_string()),
            _ => Self::Disk(e.to_string()),
        }
    }
}

/// Se o que o pacote traz fica com o [`Library`].
pub(super) fn owns(items: &[PackageItem]) -> bool {
    matches!(packages::class_of(items), Some(Class::Guide | Class::Connection))
}

/// Os textos de cada item, conferidos.
pub(super) fn texts(items: &[PackageItem], files: &Files) -> std::result::Result<BTreeMap<String, Texts>, String> {
    items.iter().map(|item| Ok((item.id.clone(), library::texts(item, files).map_err(|why| format!("{}: {why}", item.id))?))).collect()
}

/// As conexões que o pacote traz, pelo nome que têm aqui.
fn connection_names(manager: &Manager, package: &InstalledPackage) -> Vec<String> {
    if !package.items.iter().any(|item| matches!(item.kind, ItemKind::Connection { .. })) {
        return Vec::new();
    }
    let prefix = format!("{}/", package.id);
    let all = manager.connections().unwrap_or_default();
    all.into_iter().filter(|c| c.package.as_ref().is_some_and(|from| from.starts_with(&prefix))).map(|c| c.name).collect()
}

impl Library {
    /// Tira da lista o pacote de que não sobrou nada e diz o que a pessoa mudou nos outros.
    pub(super) fn on_disk(&self, records: Vec<InstalledPackage>) -> Result<Vec<InstalledPackage>> {
        let mut out = Vec::new();
        for record in records {
            if !owns(&record.items) {
                out.push(record);
                continue;
            }
            let state = self.manager.package_state(&record)?;
            if state.present {
                out.push(InstalledPackage { edited: state.edited, ..record });
            }
        }
        Ok(out)
    }

    /// O processo do servidor e o que se sabia dele eram da definição anterior.
    async fn forget(&self, names: &[String]) {
        for name in names {
            self.connections.forget(name).await;
        }
    }
}

impl Packages {
    fn library(&self) -> Result<&Library> {
        self.library.as_ref().ok_or_else(|| StoreError::Disk("sem a biblioteca do usuário".into()))
    }

    async fn have(&self, id: &str) -> Result<Option<InstalledPackage>> {
        Ok(self.installed().await?.into_iter().find(|package| package.id == id))
    }

    pub(crate) async fn plan(&self, wanted: &PackageInstall) -> Result<PackagePlan> {
        let package = self.wanted(&wanted.package()).await?;
        if !owns(&package.items) {
            return Err(StoreError::Conflict("só servidor MCP, skill, preset e workflow têm o que mostrar antes".into()));
        }
        let manager = self.library()?.manager.clone();
        let texts = self.receive(&package).await?.texts;
        let (old, wanted) = (self.have(&package.id).await?, wanted.clone());
        blocking(move || {
            let record = InstalledPackage::new(&package, Utc::now());
            let next = Delivery { package: &record, texts: &texts, language: wanted.language, replace: &wanted.replace };
            Ok(PackagePlan { items: manager.plan_package(old.as_ref(), &next)?, id: record.id, version: record.version })
        })
        .await
    }

    pub(super) async fn install_library(&self, dir: &Path, package: &CatalogPackage, wanted: &PackageInstall, texts: BTreeMap<String, Texts>) -> Result<InstalledPackage> {
        let library = self.library()?.clone();
        let (manager, dir) = (library.manager.clone(), dir.to_owned());
        let (old, wanted, fresh) = (self.have(&package.id).await?, wanted.clone(), InstalledPackage::new(package, Utc::now()));
        let (record, names) = blocking(move || {
            let mut placed = old.as_ref().map(|old| old.placed.clone()).unwrap_or_default();
            let next = Delivery { package: &fresh, texts: &texts, language: wanted.language, replace: &wanted.replace };
            let done = manager.place_package(old.as_ref(), &next, &mut placed).map_err(StoreError::from);
            let undo = |placed| {
                let made = InstalledPackage { placed, ..fresh.clone() };
                if let Err(e) = manager.remove_package(&made) {
                    tracing::warn!(package = made.id, "loja: sobrou parte de uma instalação que falhou: {e}");
                }
            };
            match (done, old) {
                (Ok(()), old) => {
                    let record = InstalledPackage { placed: placed.clone(), ..fresh.clone() };
                    if let Err(e) = save_package(&dir, &record, &Files::new()) {
                        // Sem o registro, a loja não saberia que foi ela.
                        if old.is_none() {
                            undo(placed);
                        }
                        return Err(e);
                    }
                    let names = connection_names(&manager, &record);
                    Ok((record, names))
                }
                (Err(e), None) => {
                    undo(placed);
                    Err(e)
                }
                (Err(e), Some(old)) => {
                    save_package(&dir, &InstalledPackage { placed, ..old }, &Files::new())?;
                    Err(e)
                }
            }
        })
        .await?;
        library.forget(&names).await;
        Ok(record)
    }

    pub(super) async fn remove_library(&self, dir: &Path, package: InstalledPackage) -> Result<()> {
        let library = self.library()?.clone();
        let (manager, dir) = (library.manager.clone(), dir.to_owned());
        let names = blocking(move || {
            let names = connection_names(&manager, &package);
            manager.remove_package(&package)?;
            discard(&dir, &package.id)?;
            Ok(names)
        })
        .await?;
        library.forget(&names).await;
        Ok(())
    }

    /// Bloqueia o que a loja tirou do ar, e libera o que ela pôs de volta.
    pub(super) async fn block_revoked(&self, installed: &[InstalledPackage]) {
        let Some(library) = self.library.clone() else { return };
        for package in installed.iter().filter(|package| owns(&package.items)).cloned() {
            let manager = library.manager.clone();
            let changed = blocking(move || {
                let reason = package.revoked.as_ref().filter(|found| found.action == RevokedAction::Disable).map(|found| found.reason.pt.as_str());
                Ok(manager.block_package(&package, reason)?)
            })
            .await;
            match changed {
                Ok(names) => library.forget(&names).await,
                Err(e) => tracing::warn!("loja: não deu para bloquear o que ela tirou do ar: {e}"),
            }
        }
    }
}

#[cfg(test)]
mod tests;
