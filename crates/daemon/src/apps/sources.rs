//! As fontes de apps cadastradas (ADR 0043): em `settings`, chave [`SOURCES_KEY`], a lista de
//! [`av_core::apps::AppSource`]. As regras do que é uma fonte válida ficam no core (`validate_source`).
//!
//! - **Fonte nova entra como `community`**; só [`set_trust`] muda o nível, e nunca para `official`, que é do
//!   catálogo embutido no build ([`super::catalog`]). Cadastrar, remover e confiar são do token mestre
//!   (`routes/apps.rs`).
//! - **A fonte `official` está sempre presente** ([`all`], [`get`]) e não é guardada: não se remove nem muda de nível.
//! - **Autenticação pelo nome no cofre**: a fonte guarda o cabeçalho, o esquema e o nome do segredo; o valor é
//!   pedido ao cofre a cada busca, pela porta [`SecretResolver`], e só vive em [`SourceSecret`], que não aparece em
//!   `Debug` nem em mensagem de erro.

use std::sync::Mutex;

use av_core::apps::{self, AppSource, SourceInput, TrustLevel};
use av_core::{Manager, ManagerError};

/// Chave da tabela `settings` com as fontes.
pub(crate) const SOURCES_KEY: &str = "app_sources";

/// Uma gravação de cada vez: ler, mudar e gravar a lista não pode se misturar com outro pedido.
static WRITE: Mutex<()> = Mutex::new(());

type Result<T> = std::result::Result<T, ManagerError>;

/// As fontes cadastradas, na ordem em que entraram.
pub(crate) fn list(manager: &Manager) -> Result<Vec<AppSource>> {
    manager.load_setting(SOURCES_KEY)
}

/// Todas as fontes que a loja mostra: a oficial (embutida) primeiro e as cadastradas, na ordem em que entraram.
pub(crate) fn all(manager: &Manager) -> Result<Vec<AppSource>> {
    Ok(std::iter::once(super::catalog::source()).chain(list(manager)?).collect())
}

fn refuse_official(name: &str) -> Result<()> {
    if name == apps::OFFICIAL_SOURCE {
        return Err(ManagerError::Invalid("a fonte official é o catálogo embutido: não sai nem muda de nível".into()));
    }
    Ok(())
}

/// A fonte pelo apelido.
pub(crate) fn get(manager: &Manager, name: &str) -> Result<AppSource> {
    if name == apps::OFFICIAL_SOURCE {
        return Ok(super::catalog::source());
    }
    list(manager)?
        .into_iter()
        .find(|s| s.name == name)
        .ok_or_else(|| ManagerError::StoreNotFound(format!("fonte {name}")))
}

/// Cadastra a fonte, sempre como `community`.
pub(crate) fn add(manager: &Manager, input: SourceInput) -> Result<AppSource> {
    let source = apps::validate_source(input, chrono::Utc::now()).map_err(ManagerError::Invalid)?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = list(manager)?;
    if all.iter().any(|s| s.name == source.name) {
        return Err(ManagerError::Conflict(format!("já existe uma fonte chamada {}", source.name)));
    }
    if all.len() >= apps::MAX_SOURCES {
        return Err(ManagerError::Invalid(format!("o daemon guarda até {} fontes", apps::MAX_SOURCES)));
    }
    all.push(source.clone());
    manager.save_setting(SOURCES_KEY, &all)?;
    Ok(source)
}

/// Tira a fonte da lista. Os apps já instalados dela ficam (a remoção deles é outro pedido).
pub(crate) fn remove(manager: &Manager, name: &str) -> Result<()> {
    refuse_official(name)?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = list(manager)?;
    let before = all.len();
    all.retain(|s| s.name != name);
    if all.len() == before {
        return Err(ManagerError::StoreNotFound(format!("fonte {name}")));
    }
    manager.save_setting(SOURCES_KEY, &all)
}

/// Muda o nível da fonte entre `community` e `trusted`. `official` é só do catálogo embutido.
pub(crate) fn set_trust(manager: &Manager, name: &str, trust: TrustLevel) -> Result<AppSource> {
    refuse_official(name)?;
    if trust == TrustLevel::Official {
        return Err(ManagerError::Invalid("o nível official é só do catálogo embutido".into()));
    }
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = list(manager)?;
    let source = all
        .iter_mut()
        .find(|s| s.name == name)
        .ok_or_else(|| ManagerError::StoreNotFound(format!("fonte {name}")))?;
    source.trust = trust;
    let source = source.clone();
    manager.save_setting(SOURCES_KEY, &all)?;
    Ok(source)
}

/// O valor de um segredo do cofre. Sem `Display`, sem `Clone` e com um `Debug` que não mostra nada: o valor só sai
/// por [`SourceSecret::expose`], na hora de montar o cabeçalho.
pub(crate) struct SourceSecret(String);

impl SourceSecret {
    // PENDENTE: cofre — quem cria o valor é o resolvedor do cofre; até lá, só os testes.
    #[cfg_attr(not(test), allow(dead_code, reason = "o resolvedor do cofre ainda não está na base"))]
    pub(crate) fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub(crate) fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for SourceSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SourceSecret(<oculto>)")
    }
}

/// A porta para o cofre: o valor do segredo pelo nome. O erro nunca leva o valor.
pub(crate) trait SecretResolver: Send + Sync {
    fn resolve(&self, name: &str) -> std::result::Result<SourceSecret, String>;
}

/// O cofre ainda não está nesta base: fonte com autenticação falha com a explicação, e as sem autenticação
/// funcionam.
// PENDENTE: cofre — com a frente do cofre (av-cofre#CO-1) na base, implementar `SecretResolver` sobre
// `crate::vault::Vault::get(name)` (o nome já segue `valid_vault_name`; `Ok(None)` vira «o segredo não está
// definido») e passar esse resolvedor ao `Fetcher` no lugar de `NoVault`, onde as rotas (LO-4) o criam.
pub(crate) struct NoVault;

impl SecretResolver for NoVault {
    fn resolve(&self, name: &str) -> std::result::Result<SourceSecret, String> {
        Err(format!("a fonte pede o segredo {name} do cofre, e o cofre ainda não está disponível nesta versão"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use av_core::apps::SourceAuth;

    fn manager() -> Manager {
        Manager::new(av_core::Store::in_memory().unwrap()).unwrap()
    }

    fn input(name: &str) -> SourceInput {
        SourceInput { name: name.into(), location: "https://lojas.empresa/plataforma/".into(), auth: None }
    }

    #[test]
    fn apps_fonte_nova_entra_como_community_e_so_o_nivel_muda() {
        let m = manager();
        let added = add(&m, input("plataforma")).unwrap();
        assert_eq!(added.trust, TrustLevel::Community);
        assert!(matches!(add(&m, input("plataforma")), Err(ManagerError::Conflict(_))));
        assert_eq!(set_trust(&m, "plataforma", TrustLevel::Trusted).unwrap().trust, TrustLevel::Trusted);
        assert!(set_trust(&m, "plataforma", TrustLevel::Official).is_err(), "official é só do embutido");
        assert_eq!(get(&m, "plataforma").unwrap().trust, TrustLevel::Trusted);
        remove(&m, "plataforma").unwrap();
        assert!(matches!(get(&m, "plataforma"), Err(ManagerError::StoreNotFound(_))));
        assert!(list(&m).unwrap().is_empty());
    }

    #[test]
    fn apps_fonte_oficial_sempre_presente_e_fixa() {
        let m = manager();
        add(&m, input("plataforma")).unwrap();
        let names: Vec<String> = all(&m).unwrap().into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["official", "plataforma"], "a oficial vem primeiro");
        assert_eq!(get(&m, "official").unwrap().trust, TrustLevel::Official);
        assert!(matches!(remove(&m, "official"), Err(ManagerError::Invalid(_))));
        assert!(matches!(set_trust(&m, "official", TrustLevel::Community), Err(ManagerError::Invalid(_))));
        assert!(add(&m, input("official")).is_err(), "ninguém cadastra outra official");
        assert_eq!(list(&m).unwrap().len(), 1, "a oficial não é guardada");
    }

    #[test]
    fn apps_fonte_guarda_so_o_nome_do_segredo() {
        let m = manager();
        let auth = SourceAuth { header: "PRIVATE-TOKEN".into(), scheme: None, vault: "gitlab-empresa".into() };
        add(&m, SourceInput { auth: Some(auth), ..input("dados") }).unwrap();
        let saved: serde_json::Value = m.load_setting(SOURCES_KEY).unwrap();
        assert_eq!(saved[0]["auth"]["vault"], "gitlab-empresa");
        let secret = SourceSecret::new("valor-secreto");
        assert!(!format!("{secret:?}").contains("valor-secreto"));
        assert!(NoVault.resolve("gitlab-empresa").unwrap_err().contains("cofre"));
    }
}
