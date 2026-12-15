//! Cofre de segredos: o valor fica no chaveiro do sistema (Credential Manager no Windows, Secret Service no
//! Linux), sob o serviço [`SERVICE`]; o banco guarda só o nome (`vault_names`, `av_core::store`).
//!
//! Regras:
//!
//! - **O valor nunca vai para log, banco, argv, evento, mensagem de erro ou `Debug`.** Ele só existe como
//!   [`Secret`], cujo `Debug` não mostra nada, e só sai do cofre para quem vai usá-lo (`credentials.rs`, que o
//!   guarda em memória por pouco tempo). Nenhuma listagem ([`Vault::list_names`]) devolve valor.
//! - **Nome válido** ([`av_core::connections::valid_vault_name`]): `^[A-Za-z][A-Za-z0-9_-]{0,63}$` ou escopado,
//!   `<fonte>/<app>/<nome>`. Todo método confere o nome antes de falar com o chaveiro.
//! - **Sem chaveiro** (servidor sem Secret Service, WSL): [`Vault::get`] cai na variável `AV_VAULT_<NOME>` do
//!   ambiente do daemon (nome em maiúsculas, `/` e `-` viram `_`, ver [`env_var`]) e [`Vault::set`] devolve um
//!   erro que diz isso e qual variável definir. **Nunca um arquivo.** Com chaveiro, a variável é ignorada.
//! - O chaveiro é uma interface de bloqueio (D-Bus no Linux): quem chama de código assíncrono usa
//!   `spawn_blocking`. O acesso fica atrás de [`SecretStore`] para os testes usarem um chaveiro falso: **nenhum
//!   teste fala com o chaveiro de verdade**.
//! - **Onde cada nome é usado** sai de [`uses`], que varre as conexões, a ligação com o Dify (e os gatilhos dele), as
//!   fontes da loja de apps (a autenticação), os apps instalados (os segredos que pedem) e os workflows (passos
//!   `http` e `command`); recurso novo que aceita um segredo do cofre acrescenta ali a própria varredura. O panorama
//!   ([`Vault::overview`]) junta os nomes registrados e
//!   os citados e diz quais faltam; as rotas ficam em `routes/vault.rs`, só do token mestre.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

use av_core::connections::{Credential, CredentialSource, valid_vault_name};
use av_core::store::{VaultEvent, VaultName};
use av_core::{Manager, ManagerError};
use chrono::{DateTime, Utc};
use serde::Serialize;

/// O serviço sob o qual os segredos ficam no chaveiro; o nome do segredo é o usuário da entrada.
pub(crate) const SERVICE: &str = "agent-vision";
/// Começo da variável de ambiente que substitui o chaveiro quando ele não existe.
const ENV_PREFIX: &str = "AV_VAULT_";

/// Como o cofre lê uma variável do ambiente (os testes não mexem no ambiente do processo).
pub(crate) type EnvLookup = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// O valor de um segredo. Sem `Display`, sem `Clone` e com um `Debug` que não mostra nada: o valor só sai por
/// [`Secret::expose`], e quem o chama assume a guarda.
pub(crate) struct Secret(String);

impl Secret {
    pub(crate) fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub(crate) fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(<oculto>)")
    }
}

/// Por que uma operação do cofre falhou. Nenhuma mensagem leva um valor.
#[derive(Debug, thiserror::Error)]
pub(crate) enum VaultError {
    #[error("nome de segredo inválido: {0:?} (letras, números, _ e -, começando por letra, até 64 caracteres; ou <fonte>/<app>/<nome>)")]
    InvalidName(String),
    #[error("o valor do segredo está vazio")]
    EmptyValue,
    #[error("o segredo {0} não está definido")]
    Missing(String),
    /// Não há chaveiro neste sistema (ou ele está inacessível).
    #[error("o chaveiro do sistema não está disponível ({0})")]
    NoKeyring(String),
    #[error("o chaveiro recusou a operação: {0}")]
    Keyring(String),
    #[error("não deu para ler ou gravar os nomes do cofre: {0}")]
    Names(String),
}

/// O chaveiro: um valor por nome. Quem implementa devolve [`VaultError::NoKeyring`] quando o sistema não tem um.
pub(crate) trait SecretStore: Send + Sync {
    /// Grava (ou troca) o valor do segredo `name`.
    fn set(&self, name: &str, value: &str) -> Result<(), VaultError>;
    /// O valor, ou `None` se o nome não foi definido.
    fn get(&self, name: &str) -> Result<Option<Secret>, VaultError>;
    /// Apaga o segredo; um nome que não existe não é erro.
    fn delete(&self, name: &str) -> Result<(), VaultError>;
    /// Se o sistema tem o chaveiro. Sem ele, gravar falha e os valores vêm das variáveis.
    fn available(&self) -> bool {
        true
    }
}

/// O chaveiro do sistema, pelo crate `keyring`. A conexão com ele é aberta no primeiro uso, não na subida.
#[cfg_attr(test, allow(dead_code, reason = "os testes usam o chaveiro falso"))]
pub(crate) struct KeyringStore;

#[cfg_attr(test, allow(dead_code, reason = "os testes usam o chaveiro falso"))]
impl KeyringStore {
    fn entry(name: &str) -> Result<keyring::Entry, VaultError> {
        keyring::Entry::new(SERVICE, name).map_err(backend_error)
    }
}

impl SecretStore for KeyringStore {
    fn set(&self, name: &str, value: &str) -> Result<(), VaultError> {
        Self::entry(name)?.set_password(value).map_err(backend_error)
    }

    fn get(&self, name: &str) -> Result<Option<Secret>, VaultError> {
        match Self::entry(name)?.get_password() {
            Ok(value) => Ok(Some(Secret::new(value))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(backend_error(error)),
        }
    }

    fn delete(&self, name: &str) -> Result<(), VaultError> {
        match Self::entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(backend_error(error)),
        }
    }

    fn available(&self) -> bool {
        keyring::Entry::store_status().is_ok()
    }
}

/// O erro do `keyring` em um nosso. **Só as variantes de plataforma levam o motivo**: as de leitura malformada
/// (`BadEncoding`, `BadDataFormat`) carregam os bytes do segredo, e nada delas vai para a mensagem.
fn backend_error(error: keyring::Error) -> VaultError {
    use keyring::Error;
    match error {
        Error::NoDefaultStore => VaultError::NoKeyring("o sistema não tem um chaveiro padrão".into()),
        Error::NoStorageAccess(why) | Error::PlatformFailure(why) => VaultError::NoKeyring(why.to_string()),
        Error::TooLong(attr, max) => VaultError::Keyring(format!("{attr} passa do limite de {max} caracteres do chaveiro")),
        Error::BadEncoding(_) | Error::BadDataFormat(..) => VaultError::Keyring("o valor guardado não é um texto válido".into()),
        _ => VaultError::Keyring("operação não aceita pelo chaveiro".into()),
    }
}

/// Onde ficam os nomes (a tabela `vault_names`): nunca o valor.
pub(crate) trait Names: Send + Sync {
    fn add(&self, name: &str) -> anyhow::Result<()>;
    fn remove(&self, name: &str) -> anyhow::Result<()>;
    fn list(&self) -> anyhow::Result<Vec<VaultName>>;
    /// O histórico do nome (ação e hora), do mais novo ao mais antigo.
    fn history(&self, name: &str) -> anyhow::Result<Vec<VaultEvent>>;
}

impl Names for av_core::Manager {
    fn history(&self, name: &str) -> anyhow::Result<Vec<VaultEvent>> {
        Ok(self.vault_history(name)?)
    }

    fn add(&self, name: &str) -> anyhow::Result<()> {
        Ok(self.vault_add(name)?)
    }

    fn remove(&self, name: &str) -> anyhow::Result<()> {
        Ok(self.vault_remove(name).map(|_| ())?)
    }

    fn list(&self) -> anyhow::Result<Vec<VaultName>> {
        Ok(self.vault_names()?)
    }
}

/// O cofre: o chaveiro, o ambiente para quando ele não existe e, para quem grava e lista, o registro dos nomes.
pub(crate) struct Vault {
    secrets: Arc<dyn SecretStore>,
    env: EnvLookup,
    names: Option<Arc<dyn Names>>,
}

impl fmt::Debug for Vault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Vault").field("service", &SERVICE).finish_non_exhaustive()
    }
}

impl Vault {
    pub(crate) fn new(secrets: Arc<dyn SecretStore>, env: EnvLookup) -> Self {
        Self { secrets, env, names: None }
    }

    /// O cofre do sistema (o chaveiro nativo). Não abre nada até o primeiro uso. Nos testes, um chaveiro falso
    /// vazio, para nenhum teste (o das rotas, o das conexões) falar com o chaveiro de verdade.
    pub(crate) fn system(env: EnvLookup) -> Self {
        #[cfg(not(test))]
        let secrets: Arc<dyn SecretStore> = Arc::new(KeyringStore);
        #[cfg(test)]
        let secrets: Arc<dyn SecretStore> = Arc::new(fake::FakeSecrets::default());
        Self::new(secrets, env)
    }

    /// Com o registro dos nomes: [`Vault::set`] e [`Vault::delete`] o mantêm e [`Vault::list_names`] o lê.
    pub(crate) fn with_names(mut self, names: Arc<dyn Names>) -> Self {
        self.names = Some(names);
        self
    }

    /// O valor do segredo. Sem chaveiro, vem da variável [`env_var`]; com chaveiro e sem o nome, é
    /// [`VaultError::Missing`].
    pub(crate) fn get(&self, name: &str) -> Result<Secret, VaultError> {
        check_name(name)?;
        match self.secrets.get(name) {
            Ok(Some(secret)) => Ok(secret),
            Ok(None) => Err(VaultError::Missing(name.to_owned())),
            Err(VaultError::NoKeyring(reason)) => {
                (self.env)(&env_var(name)).filter(|v| !v.trim().is_empty()).map(Secret::new).ok_or_else(|| no_keyring(name, &reason))
            }
            Err(error) => Err(error),
        }
    }

    /// Define ou troca o valor e registra o nome. Sem chaveiro, o erro diz qual variável definir.
    pub(crate) fn set(&self, name: &str, value: &str) -> Result<(), VaultError> {
        check_name(name)?;
        if value.trim().is_empty() {
            return Err(VaultError::EmptyValue);
        }
        self.secrets.set(name, value).map_err(|error| match error {
            VaultError::NoKeyring(reason) => no_keyring(name, &reason),
            other => other,
        })?;
        if let Some(names) = &self.names {
            names.add(name).map_err(|e| VaultError::Names(format!("{e:#}")))?;
        }
        Ok(())
    }

    /// Apaga o valor e tira o nome do registro. Um nome que não existe não é erro.
    pub(crate) fn delete(&self, name: &str) -> Result<(), VaultError> {
        check_name(name)?;
        self.secrets.delete(name).map_err(|error| match error {
            VaultError::NoKeyring(reason) => {
                VaultError::NoKeyring(format!("{reason}; sem chaveiro não há valor guardado, tire {} do ambiente do daemon", env_var(name)))
            }
            other => other,
        })?;
        if let Some(names) = &self.names {
            names.remove(name).map_err(|e| VaultError::Names(format!("{e:#}")))?;
        }
        Ok(())
    }

    /// Se o segredo tem valor (no chaveiro, ou, sem ele, na variável). Só pergunta: o valor é descartado.
    pub(crate) fn exists(&self, name: &str) -> Result<bool, VaultError> {
        match self.get(name) {
            Ok(_) => Ok(true),
            Err(VaultError::Missing(_) | VaultError::NoKeyring(_)) => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// Os nomes registrados, sem valor (o tipo nem tem onde levá-lo).
    pub(crate) fn list_names(&self) -> Result<Vec<VaultName>, VaultError> {
        match &self.names {
            Some(names) => names.list().map_err(|e| VaultError::Names(format!("{e:#}"))),
            None => Ok(Vec::new()),
        }
    }

    /// O histórico de um nome: só a ação e a hora, nunca o valor. Um nome que nunca teve registro devolve a lista vazia.
    pub(crate) fn history(&self, name: &str) -> Result<Vec<VaultEvent>, VaultError> {
        check_name(name)?;
        match &self.names {
            Some(names) => names.history(name).map_err(|e| VaultError::Names(format!("{e:#}"))),
            None => Ok(Vec::new()),
        }
    }

    /// Se há chaveiro neste sistema.
    pub(crate) fn has_keyring(&self) -> bool {
        self.secrets.available()
    }

    /// O panorama do cofre (`GET /api/vault`): os nomes registrados e os citados em `uses`, cada um com os usos
    /// e se tem valor, e os citados que faltam. Pergunta ao chaveiro por nome, mas nunca guarda um valor.
    pub(crate) fn overview(&self, uses: &Uses) -> Result<VaultOverview, VaultError> {
        let mut names: BTreeMap<String, Option<VaultName>> =
            self.list_names()?.into_iter().map(|n| (n.name.clone(), Some(n))).collect();
        for name in uses.keys() {
            names.entry(name.clone()).or_insert(None);
        }
        let secrets: Vec<VaultEntry> = names.into_iter().map(|(name, registered)| self.describe(name, registered, uses)).collect();
        let missing = secrets.iter().filter(|e| !e.defined && !e.used_by.is_empty()).map(|e| e.name.clone()).collect();
        Ok(VaultOverview { keyring: self.has_keyring(), secrets, missing })
    }

    /// A entrada de um nome, como no panorama.
    pub(crate) fn entry(&self, name: &str, uses: &Uses) -> Result<VaultEntry, VaultError> {
        check_name(name)?;
        let registered = self.list_names()?.into_iter().find(|n| n.name == name);
        Ok(self.describe(name.to_owned(), registered, uses))
    }

    /// Um erro do chaveiro ao perguntar por um nome conta como "sem valor": a lista não cai por um nome.
    fn describe(&self, name: String, registered: Option<VaultName>, uses: &Uses) -> VaultEntry {
        VaultEntry {
            defined: self.exists(&name).unwrap_or(false),
            used_by: uses.get(&name).cloned().unwrap_or_default(),
            env_var: env_var(&name),
            name,
            created_at: registered.as_ref().map(|n| n.created_at),
            changed_at: registered.and_then(|n| n.changed_at),
        }
    }
}

/// Quem cita um nome do cofre.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct VaultUse {
    /// O tipo de quem cita ([`USE_CONNECTION`]...).
    pub(crate) kind: &'static str,
    pub(crate) name: String,
}

/// Uma conexão cuja credencial é o segredo.
pub(crate) const USE_CONNECTION: &str = "connection";
/// Uma fonte da loja de apps que se autentica com o segredo (`name` é o apelido da fonte).
pub(crate) const USE_APP_SOURCE: &str = "app_source";
/// Um app instalado da loja que pede o segredo (`name` é `<fonte>/<app>`).
pub(crate) const USE_APP: &str = "app";

/// A ligação com o Dify (`crate::dify`): a chave de um app (`app:<id>`), o login do console (`console`) ou o token de
/// um gatilho de entrada (`gatilho:<id>`).
pub(crate) const USE_DIFY: &str = "dify";

/// Um workflow com passo `http` ou `command` que cita o segredo (`projeto/nome`, ou só o nome no global).
pub(crate) const USE_WORKFLOW: &str = "workflow";

/// Os usos de cada nome citado.
pub(crate) type Uses = BTreeMap<String, Vec<VaultUse>>;

/// Um nome do cofre, sem o valor.
#[derive(Debug, Serialize)]
pub(crate) struct VaultEntry {
    pub(crate) name: String,
    /// Quando o nome foi registrado; `None` para um nome só citado.
    pub(crate) created_at: Option<DateTime<Utc>>,
    /// A última troca de valor; `None` se nunca foi trocado (ou é só citado).
    pub(crate) changed_at: Option<DateTime<Utc>>,
    /// Se há valor (no chaveiro ou, sem ele, na variável).
    pub(crate) defined: bool,
    pub(crate) used_by: Vec<VaultUse>,
    /// A variável que faz as vezes do chaveiro (só o nome dela).
    pub(crate) env_var: String,
}

/// O panorama do cofre.
#[derive(Debug, Serialize)]
pub(crate) struct VaultOverview {
    /// Se há chaveiro; sem ele, definir pelo app não funciona.
    pub(crate) keyring: bool,
    pub(crate) secrets: Vec<VaultEntry>,
    /// Os nomes citados sem valor.
    pub(crate) missing: Vec<String>,
}

/// Onde cada nome do cofre é citado: as conexões, a ligação com o Dify e os gatilhos dele, as fontes da loja, os
/// apps instalados e os workflows (passos `http` e `command`). Recurso novo que aceita um segredo do cofre
/// acrescenta aqui a própria varredura, com o seu `kind`.
pub(crate) fn uses(manager: &Manager) -> Result<Uses, ManagerError> {
    let mut uses = Uses::new();
    for connection in manager.connections()? {
        if let Some(Credential { source: CredentialSource::Vault { name }, .. }) = connection.credential {
            uses.entry(name).or_default().push(VaultUse { kind: USE_CONNECTION, name: connection.name });
        }
    }
    for source in crate::apps::sources::list(manager)? {
        if let Some(auth) = source.auth {
            uses.entry(auth.vault).or_default().push(VaultUse { kind: USE_APP_SOURCE, name: source.name });
        }
    }
    for app in manager.installed_apps()? {
        for secret in app.secrets {
            uses.entry(secret).or_default().push(VaultUse { kind: USE_APP, name: format!("{}/{}", app.source, app.app) });
        }
    }
    for (name, user) in crate::dify::Dify::load(manager)?.vault_names() {
        uses.entry(name).or_default().push(VaultUse { kind: USE_DIFY, name: user });
    }
    for hook in crate::dify::hooks::Registry::load(manager)?.triggers {
        uses.entry(hook.secret).or_default().push(VaultUse { kind: USE_DIFY, name: format!("gatilho:{}", hook.id) });
    }
    for (secret, workflows) in manager.workflow_secret_uses()? {
        let entry = uses.entry(secret).or_default();
        entry.extend(workflows.into_iter().map(|name| VaultUse { kind: USE_WORKFLOW, name }));
    }
    Ok(uses)
}

fn check_name(name: &str) -> Result<(), VaultError> {
    if valid_vault_name(name) { Ok(()) } else { Err(VaultError::InvalidName(name.to_owned())) }
}

/// O erro de quem não tem chaveiro, com a variável que o substitui.
fn no_keyring(name: &str, reason: &str) -> VaultError {
    VaultError::NoKeyring(format!("{reason}; defina a variável {} no ambiente do daemon", env_var(name)))
}

/// A variável que faz as vezes do chaveiro: `AV_VAULT_` mais o nome em maiúsculas, com `/` e `-` trocados por `_`.
pub(crate) fn env_var(name: &str) -> String {
    let mut var = String::from(ENV_PREFIX);
    var.extend(name.chars().map(|c| if matches!(c, '/' | '-') { '_' } else { c.to_ascii_uppercase() }));
    var
}

/// Um chaveiro em memória para os testes do cofre e de quem o usa.
#[cfg(test)]
pub(crate) mod fake {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use super::*;

    #[derive(Default)]
    pub(crate) struct FakeSecrets {
        values: Mutex<HashMap<String, String>>,
        /// Quantas vezes `get` foi chamado (para conferir o cache de `credentials.rs`).
        pub(crate) reads: Mutex<usize>,
        /// Sem chaveiro: toda operação devolve [`VaultError::NoKeyring`].
        pub(crate) missing_keyring: bool,
    }

    impl FakeSecrets {
        pub(crate) fn without_keyring() -> Self {
            Self { missing_keyring: true, ..Self::default() }
        }

        pub(crate) fn with(name: &str, value: &str) -> Self {
            let fake = Self::default();
            fake.values.lock().unwrap().insert(name.to_owned(), value.to_owned());
            fake
        }

        pub(crate) fn put(&self, name: &str, value: &str) {
            self.values.lock().unwrap().insert(name.to_owned(), value.to_owned());
        }

        fn gate(&self) -> Result<(), VaultError> {
            if self.missing_keyring { Err(VaultError::NoKeyring("sem chaveiro (teste)".into())) } else { Ok(()) }
        }
    }

    impl SecretStore for FakeSecrets {
        fn set(&self, name: &str, value: &str) -> Result<(), VaultError> {
            self.gate()?;
            self.values.lock().unwrap().insert(name.to_owned(), value.to_owned());
            Ok(())
        }

        fn get(&self, name: &str) -> Result<Option<Secret>, VaultError> {
            self.gate()?;
            *self.reads.lock().unwrap() += 1;
            Ok(self.values.lock().unwrap().get(name).cloned().map(Secret::new))
        }

        fn delete(&self, name: &str) -> Result<(), VaultError> {
            self.gate()?;
            self.values.lock().unwrap().remove(name);
            Ok(())
        }

        fn available(&self) -> bool {
            !self.missing_keyring
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeSecrets;
    use super::*;

    const VALUE: &str = "valor-super-secreto-123";

    fn env_with(pairs: &[(&str, &str)]) -> EnvLookup {
        let pairs: Vec<(String, String)> = pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
        Arc::new(move |key: &str| pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()))
    }

    fn manager() -> av_core::Manager {
        av_core::Manager::new(av_core::Store::in_memory().unwrap()).unwrap()
    }

    fn vault(secrets: FakeSecrets) -> (Vault, Arc<FakeSecrets>, Arc<av_core::Manager>) {
        let secrets = Arc::new(secrets);
        let store = Arc::new(manager());
        let vault = Vault::new(secrets.clone(), env_with(&[])).with_names(store.clone());
        (vault, secrets, store)
    }

    #[test]
    fn nome_invalido_recusado_e_escopado_aceito() {
        let (vault, secrets, store) = vault(FakeSecrets::default());
        for bad in ["", "1jira", "_jira", "a b", "a.b", "../etc", "a/b", "a/b/c/d", "a//c", &"x".repeat(65)] {
            assert!(matches!(vault.set(bad, VALUE), Err(VaultError::InvalidName(_))), "{bad}");
            assert!(matches!(vault.get(bad), Err(VaultError::InvalidName(_))), "{bad}");
            assert!(matches!(vault.delete(bad), Err(VaultError::InvalidName(_))), "{bad}");
        }
        assert_eq!(*secrets.reads.lock().unwrap(), 0, "nome inválido nem chega ao chaveiro");
        assert!(store.vault_names().unwrap().is_empty());

        for ok in ["jira", "Jira-token_2", "loja/dify/api_key"] {
            vault.set(ok, VALUE).unwrap();
            assert_eq!(vault.get(ok).unwrap().expose(), VALUE, "{ok}");
        }
    }

    #[test]
    fn define_troca_apaga_e_registra_o_nome() {
        let (vault, _, store) = vault(FakeSecrets::default());
        assert!(!vault.exists("jira").unwrap());
        assert!(matches!(vault.get("jira"), Err(VaultError::Missing(name)) if name == "jira"));

        vault.set("jira", VALUE).unwrap();
        vault.set("jira", "outro-valor").unwrap();
        assert_eq!(vault.get("jira").unwrap().expose(), "outro-valor");
        assert!(vault.exists("jira").unwrap());
        assert_eq!(store.vault_names().unwrap().len(), 1, "trocar o valor não duplica o nome");

        assert!(matches!(vault.set("vazio", "  \n"), Err(VaultError::EmptyValue)));
        assert!(!vault.exists("vazio").unwrap());

        vault.delete("jira").unwrap();
        vault.delete("jira").unwrap();
        assert!(!vault.exists("jira").unwrap());
        assert!(store.vault_names().unwrap().is_empty());
    }

    #[test]
    fn sem_chaveiro_le_a_variavel_e_set_diz_o_que_fazer() {
        let secrets = Arc::new(FakeSecrets::without_keyring());
        let env = env_with(&[("AV_VAULT_LOJA_DIFY_API_KEY", VALUE), ("AV_VAULT_VAZIA", "  ")]);
        let store = Arc::new(manager());
        let vault = Vault::new(secrets, env).with_names(store.clone());

        assert_eq!(vault.get("loja/dify/api-key").unwrap().expose(), VALUE, "`/` e `-` viram `_`, em maiúsculas");
        assert!(vault.exists("loja/dify/api-key").unwrap());

        let missing = vault.get("jira").unwrap_err();
        assert!(matches!(missing, VaultError::NoKeyring(_)));
        assert!(missing.to_string().contains("AV_VAULT_JIRA"), "{missing}");
        assert!(vault.get("vazia").is_err(), "variável em branco não vale");
        assert!(!vault.exists("jira").unwrap());

        let error = vault.set("jira", VALUE).unwrap_err();
        let text = error.to_string();
        assert!(text.contains("chaveiro") && text.contains("AV_VAULT_JIRA"), "{text}");
        assert!(!text.contains(VALUE));
        assert!(store.vault_names().unwrap().is_empty(), "o que não foi gravado não vira nome");
        assert!(vault.delete("jira").is_err());
    }

    #[test]
    fn com_chaveiro_a_variavel_e_ignorada() {
        let env = env_with(&[("AV_VAULT_JIRA", "da-variavel")]);
        let vault = Vault::new(Arc::new(FakeSecrets::default()), env);
        assert!(matches!(vault.get("jira"), Err(VaultError::Missing(_))));
        vault.set("jira", VALUE).unwrap();
        assert_eq!(vault.get("jira").unwrap().expose(), VALUE);
    }

    #[test]
    fn variavel_do_nome() {
        assert_eq!(env_var("jira"), "AV_VAULT_JIRA");
        assert_eq!(env_var("api-key"), "AV_VAULT_API_KEY");
        assert_eq!(env_var("loja/dify/Api_key"), "AV_VAULT_LOJA_DIFY_API_KEY");
    }

    #[test]
    fn list_names_nunca_traz_valor() {
        let (vault, _, _) = vault(FakeSecrets::default());
        assert!(vault.list_names().unwrap().is_empty());
        vault.set("jira", VALUE).unwrap();
        vault.set("loja/dify/api_key", VALUE).unwrap();
        let names = vault.list_names().unwrap();
        assert_eq!(names.iter().map(|n| n.name.as_str()).collect::<Vec<_>>(), ["jira", "loja/dify/api_key"]);
        assert!(!format!("{names:?}").contains(VALUE));
        // Sem o registro dos nomes, a lista é vazia: o cofre não sai perguntando ao chaveiro.
        assert!(Vault::new(Arc::new(FakeSecrets::with("jira", VALUE)), env_with(&[])).list_names().unwrap().is_empty());
    }

    #[test]
    fn panorama_junta_registrados_e_citados() {
        let env = env_with(&[("AV_VAULT_JIRA", VALUE)]);
        let names = Arc::new(manager());
        let uses: Uses = [("jira".to_owned(), vec![VaultUse { kind: USE_CONNECTION, name: "jira".into() }]), ("falta".to_owned(), vec![VaultUse { kind: USE_CONNECTION, name: "outra".into() }])].into();

        // Sem chaveiro: o nome citado com a variável definida tem valor; o outro falta.
        let vault = Vault::new(Arc::new(FakeSecrets::without_keyring()), env.clone()).with_names(names.clone());
        let overview = vault.overview(&uses).unwrap();
        assert!(!overview.keyring);
        assert_eq!(overview.missing, ["falta"]);
        let jira = overview.secrets.iter().find(|e| e.name == "jira").unwrap();
        assert!(jira.defined && jira.created_at.is_none());
        assert_eq!(jira.env_var, "AV_VAULT_JIRA");
        assert!(!serde_json::to_string(&overview).unwrap().contains(VALUE));

        // Com chaveiro: um nome registrado sem uso não falta.
        let vault = Vault::new(Arc::new(FakeSecrets::default()), env).with_names(names);
        vault.set("solto", VALUE).unwrap();
        let overview = vault.overview(&uses).unwrap();
        assert!(overview.keyring);
        assert_eq!(overview.secrets.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["falta", "jira", "solto"]);
        assert_eq!(overview.missing, ["falta", "jira"], "com chaveiro, a variável não conta");
        let solto = vault.entry("solto", &uses).unwrap();
        assert!(solto.defined && solto.created_at.is_some() && solto.used_by.is_empty());
    }

    #[test]
    fn usos_juntam_conexoes_fontes_da_loja_e_apps_instalados() {
        use av_core::apps::installed::InstalledApp;
        use av_core::apps::{SourceAuth, SourceInput, TrustLevel};

        let manager = manager();
        let auth = SourceAuth { header: "PRIVATE-TOKEN".into(), scheme: None, vault: "gitlab-empresa".into() };
        let input = SourceInput { name: "plataforma".into(), location: "https://lojas.empresa/".into(), auth: Some(auth) };
        crate::apps::sources::add(&manager, input).unwrap();
        let sem_auth = SourceInput { name: "aberta".into(), location: "https://aberta.empresa/".into(), auth: None };
        crate::apps::sources::add(&manager, sem_auth).unwrap();
        let app = InstalledApp {
            id: uuid::Uuid::new_v4(),
            source: "plataforma".into(),
            app: "gh".into(),
            version: "1.0.0".into(),
            name: "GH".into(),
            manifest_sha256: "a".repeat(64),
            trust: TrustLevel::Community,
            project: None,
            required_by: None,
            plan_hash: "sha256:x".into(),
            installed_at: Utc::now(),
            created: Vec::new(),
            files: Vec::new(),
            approval: None,
            secrets: vec!["plataforma/gh/token".into()],
            config: Default::default(),
            hosts: Vec::new(),
        };
        manager.save_installed_app(&app).unwrap();

        let uses = uses(&manager).unwrap();
        assert_eq!(uses["gitlab-empresa"], [VaultUse { kind: USE_APP_SOURCE, name: "plataforma".into() }]);
        assert_eq!(uses["plataforma/gh/token"], [VaultUse { kind: USE_APP, name: "plataforma/gh".into() }]);
        assert_eq!(uses.len(), 2, "fonte sem autenticação não cita nada");
    }

    #[test]
    fn debug_nao_mostra_valor() {
        let secret = Secret::new(VALUE);
        assert!(!format!("{secret:?}").contains(VALUE));
        assert!(!format!("{secret:#?}").contains(VALUE));
        assert!(!format!("{:?}", Some(&secret)).contains(VALUE));

        let (vault, _, _) = vault(FakeSecrets::with("jira", VALUE));
        assert!(!format!("{vault:?}").contains(VALUE));
        let result = vault.get("jira");
        assert!(!format!("{result:?}").contains(VALUE));
        for error in [vault.set("1x", VALUE).unwrap_err(), vault.get("nao_existe").unwrap_err(), VaultError::Keyring(backend_text())] {
            assert!(!format!("{error:?} {error}").contains(VALUE));
        }
    }

    fn backend_text() -> String {
        match backend_error(keyring::Error::BadEncoding(VALUE.as_bytes().to_vec())) {
            VaultError::Keyring(text) => text,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn erro_do_chaveiro_nao_repassa_bytes_do_valor() {
        let bad = backend_error(keyring::Error::BadDataFormat(VALUE.as_bytes().to_vec(), "x".into()));
        assert!(!format!("{bad:?} {bad}").contains(VALUE));
        assert!(matches!(backend_error(keyring::Error::NoDefaultStore), VaultError::NoKeyring(_)));
        assert!(matches!(backend_error(keyring::Error::TooLong("password".into(), 10)), VaultError::Keyring(_)));
    }
}
