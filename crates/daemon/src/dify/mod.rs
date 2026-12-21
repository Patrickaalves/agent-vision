//! O Dify no daemon (ADR 0044): o agent-vision chama os apps do Dify (Service API) e, com o login do console no
//! cofre, lista os apps, cria a chave de um app e importa um DSL. O core não tem rede: tudo o que fala com o Dify
//! fica aqui.
//!
//! - `config.rs`: a configuração em `settings` (só nomes do cofre).
//! - `client.rs`: o cliente HTTP, com a regra de endereço, sem proxy e sem redirecionamento.
//! - `tools.rs`: as ferramentas MCP; `proposal.rs`: a proposta de importação de DSL, que só a resposta A da pessoa
//!   numa pendência importa.
//! - `run.rs`: o passo `dify` dos workflows, que `crate::workflow_steps` abre pela porta do core.
//! - `hooks.rs`: os gatilhos de entrada (`on: dify`), com o listener separado da API; regras no `//!` dele.
//! - [`Dify`]: junta a configuração, o cofre e a sessão do console; é o que as rotas (`routes/dify.rs`), as
//!   ferramentas MCP e o passo `dify` dos workflows usam.
//!
//! # Regras
//!
//! - **Chave e login só pelo cofre**, lidos na hora do uso, fora do runtime (o chaveiro bloqueia). Nome sem valor é
//!   um erro que diz qual nome falta ([`DifyError::Vault`]). Nenhum valor vai para log, banco, evento ou resposta.
//! - **A sessão do console fica só em memória**, presa à raiz e ao login que a abriram: trocar a senha no cofre ou
//!   a `base_url` abre outra. Um login recusado não é repetido com o mesmo e-mail e senha, e o bloqueio por
//!   excesso de tentativas (429) espera [`THROTTLE`], para o agent-vision não travar a conta no Dify.
//! - O Dify desligado ou sem endereço é [`DifyError::NotConfigured`]: quem chama não tenta nada.

pub(crate) mod client;
pub(crate) mod config;
pub(crate) mod hooks;
pub(crate) mod proposal;
pub(crate) mod run;
pub(crate) mod tools;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use av_core::{Manager, ManagerError};
use reqwest::Url;
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{MappedMutexGuard, Mutex, MutexGuard};

use crate::vault::{Secret, Vault, VaultError};
use client::{AppInfo, AppInput, AppOutput, Console, ConsoleApp, ConsoleCredentials, LoginRefusal, RunEvent, RunOutcome, ServiceApi};
use config::DifyConfig;

/// Quanto o agent-vision espera, depois de o console bloquear o login (429), antes de tentar de novo.
pub(crate) const THROTTLE: Duration = Duration::from_secs(15 * 60);

/// Por que uma operação com o Dify falhou. Nenhuma mensagem leva segredo.
#[derive(Debug, thiserror::Error)]
pub(crate) enum DifyError {
    #[error("o Dify não está configurado: ligue e informe o endereço na tela Dify")]
    NotConfigured,
    /// O plugin oficial `dify` não está aprovado (ponte, `plugins::bridges`): nada sai para o Dify.
    #[error("{}", crate::plugins::bridges::disabled(crate::plugins::bridges::id::DIFY))]
    Disabled,
    #[error("endereço do Dify inválido: {0}")]
    InvalidUrl(String),
    #[error("o Dify em {0} é um endereço público: use https:// para a chave não viajar em claro (http:// só vale para loopback ou rede privada)")]
    PublicHttp(String),
    #[error("não deu para achar o endereço de {0}")]
    Unresolved(String),
    /// Um segredo do cofre que faltou ou não pôde ser lido, com o que ele é.
    #[error("{what}: {error}")]
    Vault { what: String, error: VaultError },
    #[error("o app {0} não tem chave da Service API: use «Usar no agent-vision» na tela Dify ou informe o nome da chave no cofre")]
    NoKey(String),
    #[error("o Dify respondeu {status}{}{}", code.as_deref().map(|c| format!(" ({c})")).unwrap_or_default(), if message.is_empty() { String::new() } else { format!(": {message}") })]
    Api { status: u16, code: Option<String>, message: String },
    #[error("o Dify respondeu com redirecionamento ({0}), que o agent-vision não segue: confira o endereço")]
    Redirect(u16),
    #[error("falha ao falar com o Dify: {0}")]
    Transport(String),
    #[error("o Dify não terminou em {0} s")]
    Timeout(u64),
    #[error("a resposta do Dify passou de {0} bytes")]
    TooLarge(usize),
    #[error("resposta inesperada do Dify: {0}")]
    Protocol(String),
    #[error("a execução no Dify terminou como {status}: {error}")]
    Failed { status: String, error: String },
    #[error("o login do console do Dify não está configurado: informe o e-mail e a senha no cofre pela tela Dify")]
    NoConsole,
    #[error("{}", match .0 {
        LoginRefusal::Rejected => "o console do Dify recusou o e-mail ou a senha; corrija no cofre (o agent-vision não tenta de novo com os mesmos)",
        LoginRefusal::Throttled => "o console do Dify bloqueou novas tentativas de login; o agent-vision espera 15 minutos antes de tentar de novo",
    })]
    Login(LoginRefusal),
    /// A sessão do console venceu; o cliente entra de novo sozinho.
    #[error("a sessão do console do Dify venceu")]
    ConsoleExpired,
    #[error("{0}")]
    Console(String),
}

/// Um login recusado, guardado pela impressão (hash) da raiz, do e-mail e da senha.
struct Refusal {
    fingerprint: Vec<u8>,
    /// `None`: recusado até mudar o login; `Some`: bloqueado até essa hora.
    until: Option<Instant>,
}

/// Um app que o Dify oferece, para a lista da tela e de `dify_apps`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct AppSummary {
    pub id: String,
    pub name: String,
    pub mode: Option<String>,
    pub description: Option<String>,
    /// Há chave da Service API configurada: dá para rodar.
    pub has_key: bool,
}

/// A lista de apps, com o que não deu para ler.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct AppList {
    pub apps: Vec<AppSummary>,
    /// Se a lista veio do console (todos os apps) ou só dos apps com chave.
    pub from_console: bool,
    pub notes: Vec<String>,
}

/// O detalhe de um app: o que a tela e `dify_apps` mostram para escolher entradas e saídas.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct AppDetail {
    pub id: String,
    pub has_key: bool,
    pub info: Option<AppInfo>,
    pub inputs: Vec<AppInput>,
    pub outputs: Vec<AppOutput>,
    /// O id do workflow publicado (muda quando o app é republicado), pelo console.
    pub version: Option<String>,
    pub notes: Vec<String>,
}

/// O resultado de testar a conexão.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ConnectionReport {
    /// O endereço respondeu (qualquer resposta HTTP).
    pub reachable: bool,
    pub error: Option<String>,
    pub apps: Vec<AppCheck>,
    /// `None`: sem login do console configurado.
    pub console: Option<ConsoleCheck>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct AppCheck {
    pub app: String,
    pub ok: bool,
    pub name: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ConsoleCheck {
    pub ok: bool,
    pub apps: Option<usize>,
    pub error: Option<String>,
}

/// O Dify do daemon: configuração, cofre e sessão do console.
pub(crate) struct Dify {
    manager: Manager,
    vault: Arc<Vault>,
    /// `<dados>/dify`, onde ficam as propostas de importação; `None` sem banco em arquivo.
    dir: Option<PathBuf>,
    console: Mutex<Option<(Vec<u8>, Console)>>,
    refusal: std::sync::Mutex<Option<Refusal>>,
    /// As pendências cuja importação está em curso (`proposal.rs`).
    settling: proposal::Settling,
}

impl std::fmt::Debug for Dify {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Dify").field("dir", &self.dir).finish_non_exhaustive()
    }
}

impl Dify {
    pub(crate) fn new(manager: Manager, vault: Arc<Vault>, dir: Option<PathBuf>) -> Self {
        Self { manager, vault, dir, console: Mutex::new(None), refusal: std::sync::Mutex::new(None), settling: Default::default() }
    }

    /// A configuração gravada (síncrono: chame fora do runtime).
    pub(crate) fn load(manager: &Manager) -> Result<DifyConfig, ManagerError> {
        manager.load_setting(config::KEY)
    }

    /// A configuração gravada, lida fora do runtime.
    pub(crate) async fn config(&self) -> Result<DifyConfig, DifyError> {
        let manager = self.manager.clone();
        tokio::task::spawn_blocking(move || Self::load(&manager))
            .await
            .map_err(|e| DifyError::Transport(format!("leitura interrompida: {e}")))?
            .map_err(|e| DifyError::Transport(e.to_string()))
    }

    /// A configuração ligada e a raiz; desligada ou sem endereço é [`DifyError::NotConfigured`].
    pub(crate) async fn ready(&self) -> Result<(DifyConfig, Url), DifyError> {
        if !self.manager.bridge_enabled(crate::plugins::bridges::id::DIFY) {
            return Err(DifyError::Disabled);
        }
        let config = self.config().await?;
        if !config.ready() {
            return Err(DifyError::NotConfigured);
        }
        let base = config::parse_base_url(&config.base_url).map_err(DifyError::InvalidUrl)?;
        Ok((config, base))
    }

    /// O valor de um segredo do cofre, lido fora do runtime. `what` diz o que ele é, para o erro.
    pub(crate) async fn secret(&self, name: &str, what: &str) -> Result<Secret, DifyError> {
        let (vault, owned) = (self.vault.clone(), name.to_owned());
        let read = tokio::task::spawn_blocking(move || vault.get(&owned))
            .await
            .map_err(|e| DifyError::Transport(format!("leitura do cofre interrompida: {e}")))?;
        read.map_err(|error| DifyError::Vault { what: what.to_owned(), error })
    }

    /// A Service API do app, com a chave dele lida do cofre.
    pub(crate) async fn service(&self, app: &str) -> Result<ServiceApi, DifyError> {
        let (config, base) = self.ready().await?;
        let name = config.key_for(app).ok_or_else(|| DifyError::NoKey(app.to_owned()))?;
        let key = self.secret(name, &format!("a chave do app {app}")).await?;
        ServiceApi::new(&base, key).await
    }

    /// Roda o app com as entradas, em streaming, até terminar ou vencer `deadline`.
    pub(crate) async fn run(
        &self,
        app: &str,
        inputs: &Map<String, Value>,
        deadline: Duration,
        on_event: impl FnMut(&RunEvent) + Send,
    ) -> Result<RunOutcome, DifyError> {
        self.service(app).await?.run(inputs, deadline, on_event).await
    }

    /// O console com a sessão aberta (entra se preciso). Segura a trava do console enquanto o guarda existir: as
    /// operações no console vão uma por vez.
    pub(crate) async fn console(&self) -> Result<MappedMutexGuard<'_, Console>, DifyError> {
        let (config, base) = self.ready().await?;
        let login = config.console.ok_or(DifyError::NoConsole)?;
        let credentials = ConsoleCredentials {
            email: self.secret(&login.email, "o e-mail do console do Dify").await?,
            password: self.secret(&login.password, "a senha do console do Dify").await?,
        };
        let fingerprint = fingerprint(&base, &credentials);
        let mut guard = self.console.lock().await;
        let fresh = guard.as_ref().is_some_and(|(f, console)| *f == fingerprint && !console.broken());
        if !fresh {
            *guard = None;
            self.check_refusal(&fingerprint)?;
            match Console::login(&base, credentials).await {
                Ok(console) => *guard = Some((fingerprint, console)),
                Err(error) => {
                    self.note_refusal(fingerprint, &error);
                    return Err(error);
                }
            }
        }
        Ok(MutexGuard::map(guard, |slot| &mut slot.as_mut().expect("sessão aberta logo acima").1))
    }

    fn check_refusal(&self, fingerprint: &[u8]) -> Result<(), DifyError> {
        let mut refusal = self.refusal.lock().unwrap();
        match refusal.as_ref() {
            Some(r) if r.fingerprint == fingerprint && r.until.is_none() => Err(DifyError::Login(LoginRefusal::Rejected)),
            Some(r) if r.until.is_some_and(|until| Instant::now() < until) => Err(DifyError::Login(LoginRefusal::Throttled)),
            Some(_) => {
                *refusal = None;
                Ok(())
            }
            None => Ok(()),
        }
    }

    fn note_refusal(&self, fingerprint: Vec<u8>, error: &DifyError) {
        let until = match error {
            DifyError::Login(LoginRefusal::Rejected) => None,
            DifyError::Login(LoginRefusal::Throttled) => Some(Instant::now() + THROTTLE),
            _ => return,
        };
        *self.refusal.lock().unwrap() = Some(Refusal { fingerprint, until });
    }

    /// Os apps: todos os do console, quando há login, ou só os que têm chave, com o nome lido de `/v1/info`.
    pub(crate) async fn apps(&self) -> Result<AppList, DifyError> {
        let (config, _) = self.ready().await?;
        let mut notes = Vec::new();
        let mut apps: Vec<AppSummary> = Vec::new();
        let mut from_console = false;
        if config.console.is_some() {
            match self.console().await {
                Ok(mut console) => match console.apps().await {
                    Ok(list) => {
                        from_console = true;
                        apps = list.into_iter().map(|a| summary(a, &config)).collect();
                    }
                    Err(e) => notes.push(format!("a lista do console falhou: {e}")),
                },
                Err(e) => notes.push(format!("o console não abriu: {e}")),
            }
        }
        let missing: Vec<&str> = config.apps.iter().map(|a| a.app.as_str()).filter(|id| !apps.iter().any(|a| a.id == *id)).collect();
        let infos = futures_util::future::join_all(missing.iter().map(|id| async move {
            let info = match self.service(id).await {
                Ok(service) => service.info().await,
                Err(e) => Err(e),
            };
            (*id, info)
        }))
        .await;
        for (id, info) in infos {
            match info {
                Ok(info) => apps.push(AppSummary { id: id.to_owned(), name: info.name, mode: info.mode, description: info.description, has_key: true }),
                Err(e) => {
                    notes.push(format!("o app {id} não respondeu: {e}"));
                    apps.push(AppSummary { id: id.to_owned(), name: id.to_owned(), mode: None, description: None, has_key: true });
                }
            }
        }
        Ok(AppList { apps, from_console, notes })
    }

    /// O detalhe de um app: nome, entradas (`/v1/parameters`) e, pelo console, as saídas e a versão publicada.
    pub(crate) async fn app(&self, app: &str) -> Result<AppDetail, DifyError> {
        if !config::valid_app_id(app) {
            return Err(DifyError::InvalidUrl(format!("id de app inválido: {app:?}")));
        }
        let (config, _) = self.ready().await?;
        let has_key = config.key_for(app).is_some();
        let mut detail = AppDetail { id: app.to_owned(), has_key, info: None, inputs: Vec::new(), outputs: Vec::new(), version: None, notes: Vec::new() };
        if has_key {
            let service = self.service(app).await?;
            detail.info = Some(service.info().await?);
            detail.inputs = service.parameters().await?;
        }
        if config.console.is_some() {
            match self.console().await {
                Ok(mut console) => {
                    if detail.info.is_none() {
                        let found: ConsoleApp = console.app(app).await?;
                        detail.info = Some(AppInfo { name: found.name, description: found.description, mode: found.mode, ..Default::default() });
                    }
                    match console.published(app).await {
                        Ok(Some(published)) => {
                            detail.outputs = published.outputs;
                            detail.version = published.workflow_id;
                        }
                        Ok(None) => detail.notes.push("o app não tem workflow publicado".into()),
                        Err(e) => detail.notes.push(format!("as saídas não puderam ser lidas: {e}")),
                    }
                }
                Err(e) => detail.notes.push(format!("o console não abriu: {e}")),
            }
        } else if has_key {
            detail.notes.push("sem o login do console, as saídas e a versão publicada não aparecem".into());
        }
        if !has_key && config.console.is_none() {
            return Err(DifyError::NoKey(app.to_owned()));
        }
        Ok(detail)
    }

    /// Testa uma configuração (a gravada ou uma a gravar): o endereço, cada app com chave e o login do console.
    pub(crate) async fn test(&self, config: &DifyConfig) -> Result<ConnectionReport, DifyError> {
        let base = config::parse_base_url(&config.base_url).map_err(DifyError::InvalidUrl)?;
        let mut report = ConnectionReport { reachable: false, error: None, apps: Vec::new(), console: None };
        match client::probe(&base).await {
            Ok(()) => report.reachable = true,
            Err(e) => {
                report.error = Some(e.to_string());
                return Ok(report);
            }
        }
        for app in &config.apps {
            let check = async {
                let key = self.secret(&app.key, &format!("a chave do app {}", app.app)).await?;
                ServiceApi::new(&base, key).await?.info().await
            };
            report.apps.push(match check.await {
                Ok(info) => AppCheck { app: app.app.clone(), ok: true, name: Some(info.name), error: None },
                Err(e) => AppCheck { app: app.app.clone(), ok: false, name: None, error: Some(e.to_string()) },
            });
        }
        if let Some(login) = &config.console {
            let check = async {
                let credentials = ConsoleCredentials {
                    email: self.secret(&login.email, "o e-mail do console do Dify").await?,
                    password: self.secret(&login.password, "a senha do console do Dify").await?,
                };
                let print = fingerprint(&base, &credentials);
                self.check_refusal(&print)?;
                let mut console = Console::login(&base, credentials).await.inspect_err(|e| self.note_refusal(print, e))?;
                console.apps().await.map(|apps| apps.len())
            };
            report.console = Some(match check.await {
                Ok(n) => ConsoleCheck { ok: true, apps: Some(n), error: None },
                Err(e) => ConsoleCheck { ok: false, apps: None, error: Some(e.to_string()) },
            });
        }
        Ok(report)
    }

    /// Esquece a sessão do console (configuração ou login mudaram).
    pub(crate) async fn forget_console(&self) {
        *self.console.lock().await = None;
        *self.refusal.lock().unwrap() = None;
    }
}

fn summary(app: ConsoleApp, config: &DifyConfig) -> AppSummary {
    AppSummary { has_key: config.key_for(&app.id).is_some(), id: app.id, name: app.name, mode: app.mode, description: app.description }
}

/// O hash da raiz e do login: identifica a sessão sem guardar o login fora do cofre.
fn fingerprint(base: &Url, credentials: &ConsoleCredentials) -> Vec<u8> {
    let mut hash = Sha256::new();
    for part in [base.as_str(), credentials.email.expose(), credentials.password.expose()] {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    hash.finalize().to_vec()
}

#[cfg(test)]
pub(crate) mod fake;

#[cfg(test)]
mod tests {
    use std::sync::atomic::Ordering;

    use super::fake::{self, RunMode};
    use super::*;
    use crate::vault::fake::FakeSecrets;

    fn inputs(texto: &str) -> Map<String, Value> {
        serde_json::json!({ "texto": texto }).as_object().unwrap().clone()
    }

    #[tokio::test]
    async fn dify_roda_com_sse_ate_workflow_finished() {
        let server = fake::start().await;
        let dify = fake::dify(&fake::config(&server.url), fake::secrets(), None);
        let mut seen = Vec::new();
        let outcome = dify.run("app-1", &inputs("olá mundo"), Duration::from_secs(10), |e| seen.push(e.clone())).await.unwrap();
        assert_eq!(outcome.status, "succeeded");
        assert_eq!(outcome.outputs["resumo"], "OLÁ MUNDO");
        assert_eq!(outcome.workflow_id.as_deref(), Some("wf-1"));
        assert_eq!(outcome.run_id.as_deref(), Some("run-1"));
        assert_eq!((outcome.total_tokens, outcome.nodes.len()), (Some(42), 1));
        assert!(seen.iter().any(|e| matches!(e, RunEvent::Started { workflow_id: Some(w), .. } if w == "wf-1")));
        assert!(seen.iter().any(|e| matches!(e, RunEvent::Node(n) if n.title.as_deref() == Some("Resumir"))));
        let body = server.state.runs.lock().unwrap()[0].clone();
        assert_eq!((body["response_mode"].as_str(), body["user"].as_str()), (Some("streaming"), Some(client::USER)));
    }

    #[tokio::test]
    async fn dify_erro_do_dify_vira_erro_claro() {
        let server = fake::start().await;
        let dify = fake::dify(&fake::config(&server.url), fake::secrets(), None);
        let cases = [
            (RunMode::Http400, "o Dify respondeu 400 (invalid_param): texto is required"),
            (RunMode::SseError, "cota do modelo acabou"),
            (RunMode::Failed, "a execução no Dify terminou como failed: o nó Resumir quebrou"),
            (RunMode::Truncated, "antes de workflow_finished"),
        ];
        for (mode, expected) in cases {
            *server.state.run_mode.lock().unwrap() = mode;
            let error = dify.run("app-1", &inputs("x"), Duration::from_secs(10), |_| {}).await.unwrap_err().to_string();
            assert!(error.contains(expected), "{mode:?}: {error}");
        }
        // Um Dify que repete a chave na mensagem: ela não chega ao erro.
        *server.state.run_mode.lock().unwrap() = RunMode::EchoKey;
        let error = dify.run("app-1", &inputs("x"), Duration::from_secs(10), |_| {}).await.unwrap_err();
        assert!(!format!("{error} {error:?}").contains(fake::KEY), "{error}");
    }

    #[tokio::test]
    async fn dify_chave_ausente_no_cofre_da_erro_com_o_nome() {
        let server = fake::start().await;
        let dify = fake::dify(&fake::config(&server.url), FakeSecrets::default(), None);
        let error = dify.run("app-1", &inputs("x"), Duration::from_secs(10), |_| {}).await.unwrap_err().to_string();
        assert!(error.contains("a chave do app app-1") && error.contains("dify/app-app-1/api-key"), "{error}");
        let error = dify.run("outro", &inputs("x"), Duration::from_secs(10), |_| {}).await.unwrap_err();
        assert!(matches!(error, DifyError::NoKey(ref app) if app == "outro"), "{error}");
        assert!(server.state.requests.lock().unwrap().is_empty(), "sem chave, nada vai ao Dify");
    }

    #[tokio::test]
    async fn dify_desligado_ou_redirecionado_nao_segue() {
        let server = fake::start().await;
        let mut off = fake::config(&server.url);
        off.enabled = false;
        let dify = fake::dify(&off, fake::secrets(), None);
        assert!(matches!(dify.apps().await, Err(DifyError::NotConfigured)));

        let dify = fake::dify(&fake::config(&format!("{}/redir", server.url)), fake::secrets(), None);
        let error = dify.service("app-1").await.unwrap().info().await.unwrap_err();
        assert!(matches!(error, DifyError::Redirect(302)), "{error}");
        assert_eq!(server.hits("GET /redir/v1/info"), 1);
        assert_eq!(server.state.requests.lock().unwrap().len(), 1, "o destino do redirecionamento não foi pedido");
    }

    #[tokio::test]
    async fn dify_info_parametros_e_detalhe_pelo_console() {
        let server = fake::start().await;
        let mut config = fake::config(&server.url);
        config.console = Some(config::ConsoleLogin::default());
        let dify = fake::dify(&config, fake::secrets(), None);

        let list = dify.apps().await.unwrap();
        assert!(list.from_console, "{:?}", list.notes);
        assert_eq!(list.apps.iter().map(|a| (a.id.as_str(), a.has_key)).collect::<Vec<_>>(), [("app-1", true), ("app-2", false)]);

        let detail = dify.app("app-1").await.unwrap();
        assert_eq!(detail.info.as_ref().unwrap().name, "Resumidor");
        assert_eq!(detail.inputs[0].variable, "texto");
        assert!(detail.inputs[0].required);
        assert_eq!(detail.outputs[0].variable, "resumo");
        assert_eq!(detail.version.as_deref(), Some("wf-1"));
        // Sem chave, o detalhe vem do console.
        let other = dify.app("app-2").await.unwrap();
        assert!(!other.has_key && other.inputs.is_empty());
        assert_eq!(other.info.unwrap().name, "App app-2");

        // Sessão vencida: entra de novo sozinho.
        server.state.expire_once.store(true, Ordering::SeqCst);
        assert_eq!(dify.apps().await.unwrap().apps.len(), 2);
        assert_eq!(server.state.logins.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn dify_login_recusado_nao_se_repete() {
        let server = fake::start().await;
        let mut config = fake::config(&server.url);
        config.console = Some(config::ConsoleLogin::default());
        let secrets = fake::secrets();
        secrets.put(config::CONSOLE_PASSWORD, "senha-errada");
        let dify = fake::dify(&config, secrets, None);
        for _ in 0..3 {
            let error = dify.console().await.map(|_| ()).unwrap_err();
            assert!(matches!(error, DifyError::Login(LoginRefusal::Rejected)), "{error}");
            assert!(!error.to_string().contains("senha-errada"));
        }
        assert_eq!(server.state.logins.load(Ordering::SeqCst), 1, "o mesmo login recusado não volta ao Dify");
    }

    #[tokio::test]
    async fn dify_teste_da_conexao() {
        let server = fake::start().await;
        let mut config = fake::config(&server.url);
        config.console = Some(config::ConsoleLogin::default());
        let dify = fake::dify(&config, fake::secrets(), None);
        let report = dify.test(&config).await.unwrap();
        assert!(report.reachable, "{report:?}");
        assert!(report.apps[0].ok && report.apps[0].name.as_deref() == Some("Resumidor"), "{report:?}");
        assert_eq!(report.console.as_ref().map(|c| (c.ok, c.apps)), Some((true, Some(2))));

        let mut public = config.clone();
        public.base_url = "http://8.8.8.8".into();
        let report = dify.test(&public).await.unwrap();
        assert!(!report.reachable && report.error.unwrap().contains("https://"));
    }
}
