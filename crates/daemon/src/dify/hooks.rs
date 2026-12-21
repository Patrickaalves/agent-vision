//! Os gatilhos de entrada do Dify (`on: dify`, ADR 0051): o Dify chama `POST /hooks/v1/<id>` e o daemon inicia a
//! execução do workflow que declara o gatilho.
//!
//! # Regras (não afrouxe: este é o único lugar em que o daemon ouve fora do loopback)
//!
//! - **Listener separado**, com roteador próprio, **desligado por padrão**: só sobe com pelo menos um gatilho ligado
//!   e cai quando o último é desligado ([`Hooks::sync`]). O endereço é `AV_DIFY_HOOKS_ADDR` (padrão [`DEFAULT_ADDR`]) e
//!   só aceita loopback ou IP privado, nunca `0.0.0.0` nem a porta da API ([`check_addr`]). Não passa pelo `guard`,
//!   não tem linha na tabela de escopos e **não reconhece o token mestre**: tem uma rota só, e o resto responde 404.
//! - **Token por gatilho**, gerado ao ligar, guardado no cofre sob [`secret_name`] (derivado do projeto e do id) e
//!   mostrado uma vez só (ao ligar ou trocar). O banco guarda o registro (id, projeto, workflow, nome no cofre), nunca
//!   o valor. A comparação é em tempo constante; token errado, ausente ou de gatilho desconhecido respondem 401 sem
//!   dizer o quê. Desligar apaga o token do cofre.
//! - **Antes da autenticação:** só IP de origem loopback ou privado (403); teto de [`PER_IP_PER_HOUR`] pedidos por
//!   hora por IP e [`TOTAL_PER_HOUR`] no total (429; o IP é o da conexão, cabeçalho de proxy não conta); `Origin`
//!   presente (navegador) é 403; `Content-Type` que não é JSON é 415; corpo acima de [`MAX_BODY`] é 413.
//! - **O evento é dado de fora:** precisa ser um objeto JSON (400) e só vira as entradas pelo mapa do gatilho
//!   (`DifyTrigger::map`, no core), que recusa caminho e `null`. O workflow passa pelo portão de sempre: sem
//!   aprovação do conteúdo atual, 403; um passo acima do `max_permission`, 403 (o core confere de novo, com o arquivo
//!   que roda).
//! - **Resposta:** sem `wait`, `202 {run_id, status}` assim que a execução nasce. Com `wait`, `200` com o estado, a
//!   saída do último passo que terminou bem e o erro quando ela termina; `202` com o estado de agora quando o prazo
//!   vence ou ela para numa confirmação. Vencer o prazo ou o cliente desistir **não cancela** a execução. Saída e
//!   erro passam pelo filtro de segredos e têm teto ([`MAX_OUTPUT_CHARS`]).
//! - **Cada disparo fica registrado** ([`Fire`], em `settings`, os últimos [`MAX_FIRES`]): gatilho, IP, hora, código e
//!   a execução aberta ou o motivo da recusa. Os recusados pelo teto por hora só contam ([`Hooks::refused`]), para
//!   um excesso de pedidos não virar excesso de gravações.
//! - **Prazos curtos:** cabeçalhos em [`HEADER_DEADLINE`], corpo em [`BODY_DEADLINE`], no máximo
//!   [`MAX_CONNECTIONS`] conexões ao mesmo tempo, uma requisição por conexão e um teto de vida para cada uma.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use av_core::manager::{WorkflowOrigin, WorkflowRequest, WorkflowStart, WorkflowWait};
use av_core::workflows::{self, DifyTrigger, Permission, WorkflowRunStatus, WorkflowStepStatus};
use av_core::{Manager, ManagerError};
use axum::body::Body;
use axum::extract::connect_info::Connected;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::serve::IncomingStream;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use uuid::Uuid;

use crate::vault::{Vault, VaultError};

/// O endereço padrão do listener.
pub(crate) const DEFAULT_ADDR: &str = "127.0.0.1:7318";
/// A porta padrão da API, que o listener nunca usa.
const API_PORT: u16 = 7317;
/// Maior corpo aceito.
pub(crate) const MAX_BODY: usize = 1 << 20;
/// Disparos por hora de um mesmo IP.
pub(crate) const PER_IP_PER_HOUR: usize = 30;
/// Disparos por hora no total.
pub(crate) const TOTAL_PER_HOUR: usize = 300;
/// Prazo para os cabeçalhos chegarem.
pub(crate) const HEADER_DEADLINE: Duration = Duration::from_secs(5);
/// Prazo para o corpo chegar.
pub(crate) const BODY_DEADLINE: Duration = Duration::from_secs(10);
/// Conexões abertas ao mesmo tempo.
pub(crate) const MAX_CONNECTIONS: usize = 32;
/// Disparos guardados no registro.
pub(crate) const MAX_FIRES: usize = 100;
/// Teto da saída e do erro devolvidos, em caracteres.
pub(crate) const MAX_OUTPUT_CHARS: usize = 8_000;
/// Chave de `settings` dos gatilhos ligados.
pub(crate) const KEY: &str = "dify_hooks";
/// Chave de `settings` do registro dos disparos.
const LOG_KEY: &str = "dify_hooks_log";
/// IPs diferentes acompanhados pelo teto por hora.
const MAX_TRACKED_IPS: usize = 4096;
const HOUR: Duration = Duration::from_secs(3600);

/// Um gatilho ligado: o token dele está no cofre, em `secret`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Enabled {
    pub id: String,
    pub project: Uuid,
    pub workflow: String,
    pub secret: String,
    pub enabled_at: DateTime<Utc>,
}

/// Os gatilhos ligados (`settings`, [`KEY`]).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Registry {
    pub triggers: Vec<Enabled>,
}

impl Registry {
    pub(crate) fn load(manager: &Manager) -> Result<Self, ManagerError> {
        manager.load_setting(KEY)
    }

    fn find(&self, id: &str) -> Option<&Enabled> {
        self.triggers.iter().find(|t| t.id == id)
    }
}

/// Um disparo, como fica no registro.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Fire {
    pub at: DateTime<Utc>,
    pub trigger: String,
    pub ip: String,
    pub status: u16,
    pub run: Option<Uuid>,
    pub reason: Option<String>,
}

/// O nome, no cofre, do token de um gatilho: `dify/hook-<hash do projeto e do id>/token`.
pub(crate) fn secret_name(project: Uuid, id: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(project.as_bytes());
    hash.update([0]);
    hash.update(id.as_bytes());
    let hex: String = hash.finalize()[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("dify/hook-{hex}/token")
}

/// Loopback ou endereço de rede privada (10/8, 172.16/12, 192.168/16, fc00::/7).
pub(crate) fn private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.is_loopback() || v4.is_private(),
            None => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00,
        },
    }
}

/// Confere o endereço do listener: IP de loopback ou privado e porta que não é a da API.
pub(crate) fn check_addr(addr: SocketAddr, api: SocketAddr) -> Result<(), String> {
    if addr.ip().is_unspecified() || !private_ip(addr.ip()) {
        return Err(format!(
            "o listener dos gatilhos só ouve em loopback ou IP privado, e {} não é: ajuste AV_DIFY_HOOKS_ADDR",
            addr.ip()
        ));
    }
    if addr.port() != 0 && (addr.port() == API_PORT || addr.port() == api.port()) {
        return Err(format!("o listener dos gatilhos não usa a porta da API ({}): ajuste AV_DIFY_HOOKS_ADDR", addr.port()));
    }
    Ok(())
}

/// O teto de disparos por hora (janela deslizante).
#[derive(Default)]
struct Limiter {
    total: VecDeque<Instant>,
    by_ip: HashMap<IpAddr, VecDeque<Instant>>,
}

impl Limiter {
    /// Conta o pedido se couber no teto.
    fn admit(&mut self, ip: IpAddr, now: Instant) -> bool {
        let fresh = |list: &mut VecDeque<Instant>| {
            while list.front().is_some_and(|t| now.duration_since(*t) >= HOUR) {
                list.pop_front();
            }
        };
        fresh(&mut self.total);
        if self.by_ip.len() >= MAX_TRACKED_IPS {
            self.by_ip.retain(|_, list| {
                fresh(list);
                !list.is_empty()
            });
        }
        if self.total.len() >= TOTAL_PER_HOUR || (self.by_ip.len() >= MAX_TRACKED_IPS && !self.by_ip.contains_key(&ip)) {
            return false;
        }
        let list = self.by_ip.entry(ip).or_default();
        fresh(list);
        if list.len() >= PER_IP_PER_HOUR {
            return false;
        }
        list.push_back(now);
        self.total.push_back(now);
        true
    }
}

/// O listener no ar.
#[derive(Default)]
struct Running {
    bound: Option<SocketAddr>,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
    error: Option<String>,
}

/// Os gatilhos: o registro, o listener e o teto por hora.
pub(crate) struct Hooks {
    manager: Manager,
    vault: Arc<Vault>,
    /// O endereço configurado (`AV_DIFY_HOOKS_ADDR`).
    addr: SocketAddr,
    /// O endereço da API, cuja porta o listener não usa.
    api: SocketAddr,
    running: tokio::sync::Mutex<Running>,
    /// Ligar, trocar e desligar um por vez.
    edit: tokio::sync::Mutex<()>,
    limiter: std::sync::Mutex<Limiter>,
    /// Gravações do registro de disparos, uma por vez.
    log: std::sync::Mutex<()>,
    /// Pedidos recusados pelo teto por hora desde a subida.
    refused: AtomicU64,
}

impl std::fmt::Debug for Hooks {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Hooks").field("addr", &self.addr).finish_non_exhaustive()
    }
}

/// Por que ligar, trocar ou desligar um gatilho falhou.
#[derive(Debug, thiserror::Error)]
pub(crate) enum HookError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Conflict(&'static str, String),
    #[error("{what}: {error}")]
    Vault { what: String, error: VaultError },
    #[error(transparent)]
    Manager(#[from] ManagerError),
}

/// Um gatilho declarado num workflow de projeto, com o estado.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct TriggerView {
    pub id: String,
    pub project: Uuid,
    pub project_name: String,
    pub workflow: String,
    pub inputs: Vec<InputView>,
    pub wait_secs: Option<u64>,
    pub max_permission: Permission,
    pub enabled: bool,
    pub enabled_at: Option<DateTime<Utc>>,
    pub url: Option<String>,
    pub docker_url: Option<String>,
    /// Por que não dá para ligar (id repetido em outro projeto).
    pub problem: Option<String>,
    /// Ligado, mas o workflow não declara mais o gatilho: só dá para desligar (o que apaga o token).
    pub orphan: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct InputView {
    pub input: String,
    pub event: String,
}

/// O listener, como a tela mostra.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ListenerView {
    pub addr: String,
    pub bound: Option<String>,
    pub running: bool,
    pub error: Option<String>,
    /// O endereço com que o Dify em contêiner alcança o listener.
    pub docker_host: Option<String>,
    pub docker_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Overview {
    pub listener: ListenerView,
    pub triggers: Vec<TriggerView>,
    pub fires: Vec<Fire>,
    pub refused: u64,
}

/// O token recém-gerado, mostrado uma vez.
#[derive(Serialize)]
pub(crate) struct Issued {
    pub id: String,
    pub token: String,
    pub url: String,
    pub docker_url: Option<String>,
}

/// Um gatilho achado nos workflows dos projetos.
struct Found {
    project: av_core::Project,
    workflow: String,
    trigger: DifyTrigger,
}

impl Hooks {
    pub(crate) fn new(manager: Manager, vault: Arc<Vault>, addr: SocketAddr, api: SocketAddr) -> Self {
        Self {
            manager,
            vault,
            addr,
            api,
            running: tokio::sync::Mutex::default(),
            edit: tokio::sync::Mutex::default(),
            limiter: std::sync::Mutex::default(),
            log: std::sync::Mutex::default(),
            refused: AtomicU64::new(0),
        }
    }

    /// Os gatilhos declarados nos workflows dos projetos (o workflow global não tem projeto em que rodar).
    fn discover(manager: &Manager) -> Result<Vec<Found>, ManagerError> {
        let mut out = Vec::new();
        for project in manager.projects()? {
            let Ok(list) = manager.workflows(Some(project.id)) else { continue };
            for info in list.into_iter().filter(|w| w.scope == av_core::manager::WorkflowScope::Project) {
                let Ok(file) = manager.workflow_file(project.id, &info.name) else { continue };
                let Ok(workflow) = workflows::parse(&file.source) else { continue };
                for trigger in workflow.triggers {
                    out.push(Found { project: project.clone(), workflow: info.name.clone(), trigger });
                }
            }
        }
        Ok(out)
    }

    /// A porta em uso (a real, quando ouvindo) para montar as URLs.
    fn public_addr(&self, bound: Option<SocketAddr>) -> SocketAddr {
        bound.unwrap_or(self.addr)
    }

    fn url(addr: SocketAddr, id: &str) -> String {
        format!("http://{addr}/hooks/v1/{id}")
    }

    /// O endereço que o Dify em Docker usa: `host.docker.internal` quando o listener está no loopback (Docker Desktop
    /// leva até ele no Windows), ou o próprio IP privado.
    fn docker_host(addr: SocketAddr) -> (Option<String>, Option<String>) {
        if !addr.ip().is_loopback() {
            return (Some(addr.to_string()), None);
        }
        if cfg!(windows) {
            return (Some(format!("host.docker.internal:{}", addr.port())), None);
        }
        let hint = "no Linux, o contêiner não alcança o loopback: ponha AV_DIFY_HOOKS_ADDR no IP da rede do Docker (em geral \
                    172.17.0.1) ou use extra_hosts com host-gateway no compose do Dify";
        (None, Some(hint.to_owned()))
    }

    /// O panorama da tela: o listener, os gatilhos declarados e os ligados, e os últimos disparos.
    pub(crate) async fn overview(&self) -> Result<Overview, HookError> {
        let manager = self.manager.clone();
        let (found, registry, fires) = tokio::task::spawn_blocking(move || -> Result<_, ManagerError> {
            Ok((Self::discover(&manager)?, Registry::load(&manager)?, manager.load_setting::<Vec<Fire>>(LOG_KEY)?))
        })
        .await
        .map_err(|e| ManagerError::Internal(anyhow::anyhow!("leitura interrompida: {e}")))??;
        let running = self.running.lock().await;
        let addr = self.public_addr(running.bound);
        let (docker_host, docker_hint) = Self::docker_host(addr);
        let listener = ListenerView {
            addr: self.addr.to_string(),
            bound: running.bound.map(|b| b.to_string()),
            running: running.bound.is_some(),
            error: running.error.clone(),
            docker_host: docker_host.clone(),
            docker_hint,
        };
        drop(running);
        let mut count: HashMap<&str, usize> = HashMap::new();
        for f in &found {
            *count.entry(f.trigger.id.as_str()).or_default() += 1;
        }
        let mut triggers: Vec<TriggerView> = found
            .iter()
            .map(|f| {
                let enabled = registry.find(&f.trigger.id).filter(|e| e.project == f.project.id && e.workflow == f.workflow);
                let other = registry.find(&f.trigger.id).filter(|e| e.project != f.project.id || e.workflow != f.workflow);
                let problem = if other.is_some() {
                    Some("o mesmo id está ligado em outro workflow; desligue lá para ligar aqui".to_owned())
                } else if count[f.trigger.id.as_str()] > 1 {
                    Some("o mesmo id aparece em mais de um workflow; dê um id único a cada gatilho".to_owned())
                } else {
                    None
                };
                let url = Self::url(addr, &f.trigger.id);
                TriggerView {
                    id: f.trigger.id.clone(),
                    project: f.project.id,
                    project_name: f.project.name.clone(),
                    workflow: f.workflow.clone(),
                    inputs: f.trigger.inputs.iter().map(|(input, event)| InputView { input: input.clone(), event: event.clone() }).collect(),
                    wait_secs: f.trigger.wait_secs,
                    max_permission: f.trigger.max_permission,
                    enabled: enabled.is_some(),
                    enabled_at: enabled.map(|e| e.enabled_at),
                    docker_url: docker_host.as_ref().map(|h| format!("http://{h}/hooks/v1/{}", f.trigger.id)),
                    url: Some(url),
                    problem,
                    orphan: false,
                }
            })
            .collect();
        for e in &registry.triggers {
            if !found.iter().any(|f| f.trigger.id == e.id && f.project.id == e.project && f.workflow == e.workflow) {
                triggers.push(TriggerView {
                    id: e.id.clone(),
                    project: e.project,
                    project_name: String::new(),
                    workflow: e.workflow.clone(),
                    inputs: Vec::new(),
                    wait_secs: None,
                    max_permission: Permission::ReadOnly,
                    enabled: true,
                    enabled_at: Some(e.enabled_at),
                    url: None,
                    docker_url: None,
                    problem: Some("o workflow não declara mais este gatilho; desligue para apagar o token do cofre".into()),
                    orphan: true,
                });
            }
        }
        Ok(Overview { listener, triggers, fires, refused: self.refused.load(Ordering::Relaxed) })
    }

    /// Liga o gatilho `id` do projeto: gera o token, guarda no cofre e sobe o listener. Devolve o token, uma vez.
    pub(crate) async fn enable(self: &Arc<Self>, id: &str, project: Uuid) -> Result<Issued, HookError> {
        let _edit = self.edit.lock().await;
        let (manager, vault, wanted) = (self.manager.clone(), self.vault.clone(), id.to_owned());
        let token = tokio::task::spawn_blocking(move || -> Result<String, HookError> {
            let found = Self::discover(&manager)?;
            let mine: Vec<&Found> = found.iter().filter(|f| f.trigger.id == wanted).collect();
            let Some(hit) = mine.iter().find(|f| f.project.id == project) else {
                return Err(HookError::NotFound(format!("nenhum workflow do projeto declara o gatilho {wanted}")));
            };
            if mine.len() > 1 {
                return Err(HookError::Conflict("trigger_conflict", format!("o id {wanted} aparece em mais de um workflow; dê um id único a cada gatilho")));
            }
            let mut registry = Registry::load(&manager)?;
            if let Some(on) = registry.find(&wanted) {
                return Err(if on.project == project {
                    HookError::Conflict("already_enabled", format!("o gatilho {wanted} já está ligado; troque o token em vez de ligar de novo"))
                } else {
                    HookError::Conflict("trigger_conflict", format!("o id {wanted} já está ligado em outro projeto"))
                });
            }
            let secret = secret_name(project, &wanted);
            let token = av_core::secret::random_token();
            vault.set(&secret, &token).map_err(|error| HookError::Vault { what: format!("o token do gatilho {wanted}"), error })?;
            registry.triggers.push(Enabled { id: wanted.clone(), project, workflow: hit.workflow.clone(), secret, enabled_at: Utc::now() });
            manager.save_setting(KEY, &registry)?;
            Ok(token)
        })
        .await
        .map_err(|e| ManagerError::Internal(anyhow::anyhow!("operação interrompida: {e}")))??;
        tracing::info!(trigger = %id, "gatilho do Dify ligado");
        self.sync().await;
        Ok(self.issued(id, token).await)
    }

    /// Troca o token do gatilho ligado: o anterior deixa de valer na hora. Devolve o novo, uma vez.
    pub(crate) async fn rotate(&self, id: &str) -> Result<Issued, HookError> {
        let _edit = self.edit.lock().await;
        let (manager, vault, wanted) = (self.manager.clone(), self.vault.clone(), id.to_owned());
        let token = tokio::task::spawn_blocking(move || -> Result<String, HookError> {
            let registry = Registry::load(&manager)?;
            let on = registry.find(&wanted).ok_or_else(|| HookError::NotFound(format!("o gatilho {wanted} não está ligado")))?;
            let token = av_core::secret::random_token();
            vault.set(&on.secret, &token).map_err(|error| HookError::Vault { what: format!("o token do gatilho {wanted}"), error })?;
            Ok(token)
        })
        .await
        .map_err(|e| ManagerError::Internal(anyhow::anyhow!("operação interrompida: {e}")))??;
        tracing::info!(trigger = %id, "token do gatilho do Dify trocado");
        Ok(self.issued(id, token).await)
    }

    /// Desliga o gatilho: apaga o token do cofre e tira do registro; sem gatilho ligado, o listener cai.
    pub(crate) async fn disable(self: &Arc<Self>, id: &str) -> Result<(), HookError> {
        let _edit = self.edit.lock().await;
        let (manager, vault, wanted) = (self.manager.clone(), self.vault.clone(), id.to_owned());
        tokio::task::spawn_blocking(move || -> Result<(), HookError> {
            let mut registry = Registry::load(&manager)?;
            let on = registry.find(&wanted).cloned().ok_or_else(|| HookError::NotFound(format!("o gatilho {wanted} não está ligado")))?;
            vault.delete(&on.secret).map_err(|error| HookError::Vault { what: format!("o token do gatilho {wanted}"), error })?;
            registry.triggers.retain(|t| t.id != wanted);
            manager.save_setting(KEY, &registry)?;
            Ok(())
        })
        .await
        .map_err(|e| ManagerError::Internal(anyhow::anyhow!("operação interrompida: {e}")))??;
        tracing::info!(trigger = %id, "gatilho do Dify desligado");
        self.sync().await;
        Ok(())
    }

    async fn issued(&self, id: &str, token: String) -> Issued {
        let addr = self.public_addr(self.running.lock().await.bound);
        let docker_url = Self::docker_host(addr).0.map(|h| format!("http://{h}/hooks/v1/{id}"));
        Issued { id: id.to_owned(), token, url: Self::url(addr, id), docker_url }
    }

    /// Sobe o listener se há gatilho ligado e ele não está no ar; derruba se não há nenhum.
    pub(crate) async fn sync(self: &Arc<Self>) {
        let manager = self.manager.clone();
        let wanted = match tokio::task::spawn_blocking(move || {
            // Sem o plugin oficial `dify` (ponte), o listener não sobe.
            Registry::load(&manager).map(|r| (r, manager.bridge_enabled(crate::plugins::bridges::id::DIFY)))
        })
        .await
        {
            Ok(Ok((registry, on))) => on && !registry.triggers.is_empty(),
            Ok(Err(e)) => {
                tracing::warn!("não deu para ler os gatilhos do Dify: {e}");
                return;
            }
            Err(_) => return,
        };
        let mut running = self.running.lock().await;
        if wanted && running.bound.is_none() {
            match self.listen().await {
                Ok((bound, stop, task)) => {
                    tracing::info!(addr = %bound, "listener dos gatilhos do Dify no ar");
                    *running = Running { bound: Some(bound), stop: Some(stop), task: Some(task), error: None };
                }
                Err(error) => {
                    tracing::warn!("o listener dos gatilhos do Dify não subiu: {error}");
                    running.error = Some(error);
                }
            }
        } else if !wanted {
            Self::stop_locked(&mut running).await;
            running.error = None;
        }
    }

    /// Derruba o listener (desligamento do daemon).
    pub(crate) async fn shutdown(&self) {
        Self::stop_locked(&mut *self.running.lock().await).await;
    }

    async fn stop_locked(running: &mut Running) {
        if let Some(stop) = running.stop.take() {
            let _ = stop.send(());
        }
        if let Some(mut task) = running.task.take() {
            // Um disparo com `wait` segura a conexão; depois de 3 s, o listener cai do mesmo jeito.
            if tokio::time::timeout(Duration::from_secs(3), &mut task).await.is_err() {
                task.abort();
                let _ = task.await;
            }
            tracing::info!("listener dos gatilhos do Dify parado");
        }
        running.bound = None;
    }

    async fn listen(self: &Arc<Self>) -> Result<(SocketAddr, tokio::sync::oneshot::Sender<()>, tokio::task::JoinHandle<()>), String> {
        check_addr(self.addr, self.api)?;
        let listener = TcpListener::bind(self.addr).await.map_err(|e| format!("não deu para ouvir em {}: {e}", self.addr))?;
        let bound = listener.local_addr().map_err(|e| e.to_string())?;
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let app = axum::Router::new().fallback(handle).with_state(self.clone());
        let listener = HookListener { inner: listener, permits: Arc::new(Semaphore::new(MAX_CONNECTIONS)) };
        let task = tokio::spawn(async move {
            let served = axum::serve(listener, app.into_make_service_with_connect_info::<Peer>()).with_graceful_shutdown(async move {
                let _ = stopped.await;
            });
            if let Err(e) = served.await {
                tracing::warn!("o listener dos gatilhos do Dify parou: {e}");
            }
        });
        Ok((bound, stop, task))
    }

    /// Grava um disparo no registro (os últimos [`MAX_FIRES`]).
    async fn record(self: &Arc<Self>, fire: Fire) {
        tracing::info!(trigger = %fire.trigger, ip = %fire.ip, status = fire.status, run = ?fire.run, reason = ?fire.reason, "disparo de gatilho do Dify");
        let hooks = self.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _one = hooks.log.lock().unwrap();
            let mut fires: Vec<Fire> = hooks.manager.load_setting(LOG_KEY).unwrap_or_default();
            fires.insert(0, fire);
            fires.truncate(MAX_FIRES);
            if let Err(e) = hooks.manager.save_setting(LOG_KEY, &fires) {
                tracing::warn!("não deu para gravar o disparo do gatilho: {e}");
            }
        })
        .await;
    }

    /// O disparo, depois das conferências que não dependem do gatilho.
    async fn fire(self: &Arc<Self>, id: &str, ip: IpAddr, headers: &HeaderMap, body: Body) -> (Response, Option<Uuid>, Option<String>) {
        if headers.contains_key(header::ORIGIN) {
            return refuse(StatusCode::FORBIDDEN, "browser", "pedido de navegador recusado: gatilho não aceita Origin");
        }
        let json = headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"));
        if !json {
            return refuse(StatusCode::UNSUPPORTED_MEDIA_TYPE, "json_only", "envie o evento como application/json");
        }
        let declared = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
        if declared.is_some_and(|n| n > MAX_BODY as u64) {
            return refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "o corpo passa de 1 MiB");
        }
        let token = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(str::trim)
            .unwrap_or_default()
            .to_owned();
        let (manager, vault, wanted) = (self.manager.clone(), self.vault.clone(), id.to_owned());
        let entry = tokio::task::spawn_blocking(move || -> Option<Enabled> {
            let entry = Registry::load(&manager).ok()?.find(&wanted).cloned();
            let stored = entry.as_ref().and_then(|e| vault.get(&e.secret).ok());
            // O mesmo trabalho com e sem gatilho: o tempo não diz se o id existe.
            let ok = match &stored {
                Some(secret) => av_core::secret::constant_time_eq(secret.expose(), &token),
                None => {
                    let _ = av_core::secret::constant_time_eq(&"0".repeat(64), &token);
                    false
                }
            };
            entry.filter(|_| ok && !token.is_empty())
        })
        .await
        .ok()
        .flatten();
        let Some(entry) = entry else {
            let mut response = refuse(StatusCode::UNAUTHORIZED, "unauthorized", "não autorizado");
            response.0.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
            return response;
        };
        let bytes = match tokio::time::timeout(BODY_DEADLINE, axum::body::to_bytes(body, MAX_BODY)).await {
            Ok(Ok(bytes)) => bytes,
            Ok(Err(_)) => return refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "o corpo passa de 1 MiB ou foi interrompido"),
            Err(_) => return refuse(StatusCode::REQUEST_TIMEOUT, "timeout", "o corpo não chegou a tempo"),
        };
        let event: Value = match serde_json::from_slice(&bytes) {
            Ok(event @ Value::Object(_)) => event,
            _ => return refuse(StatusCode::BAD_REQUEST, "invalid_event", "o evento precisa ser um objeto JSON"),
        };
        self.start(&entry, ip, event).await
    }

    /// Lê o gatilho no workflow, monta as entradas e inicia a execução; com `wait`, espera.
    async fn start(self: &Arc<Self>, entry: &Enabled, ip: IpAddr, event: Value) -> (Response, Option<Uuid>, Option<String>) {
        let (manager, on) = (self.manager.clone(), entry.clone());
        let started = tokio::task::spawn_blocking(move || -> Result<(Uuid, Option<u64>), (StatusCode, &'static str, String)> {
            let conflict = |m: String| (StatusCode::CONFLICT, "trigger_gone", m);
            let file = manager.workflow_file(on.project, &on.workflow).map_err(|e| conflict(format!("o workflow do gatilho não abriu: {e}")))?;
            // Só o arquivo do projeto, o que foi ligado: o global de mesmo nome não entra no lugar dele.
            if file.scope != av_core::manager::WorkflowScope::Project {
                return Err(conflict("o workflow do gatilho não está mais no projeto".into()));
            }
            let workflow = workflows::parse(&file.source).map_err(|_| conflict("o workflow do gatilho tem erros".into()))?;
            let trigger = workflow.trigger(&on.id).ok_or_else(|| conflict("o workflow não declara mais este gatilho".into()))?;
            let inputs = trigger.map(&workflow, &event).map_err(|e| (StatusCode::BAD_REQUEST, "invalid_event", e))?;
            if workflow.max_permission() > trigger.max_permission {
                let message = format!(
                    "o workflow pede `{}`, acima do `max_permission` do gatilho (`{}`)",
                    workflow.max_permission().as_str(),
                    trigger.max_permission.as_str()
                );
                return Err((StatusCode::FORBIDDEN, "over_ceiling", message));
            }
            let request = WorkflowRequest {
                project: on.project,
                name: on.workflow.clone(),
                inputs,
                origin: WorkflowOrigin::Trigger(trigger.max_permission.autonomy()),
            };
            match manager.run_workflow(request) {
                Ok(WorkflowStart::Started { run }) => Ok((run.id, trigger.wait_secs)),
                Ok(WorkflowStart::NeedsApproval { .. }) => Err((
                    StatusCode::FORBIDDEN,
                    "needs_approval",
                    "o workflow precisa ser aprovado no agent-vision (tela Aprovações) antes de o gatilho disparar".into(),
                )),
                Err(ManagerError::Invalid(message)) => Err((StatusCode::BAD_REQUEST, "invalid", message)),
                Err(e) => {
                    tracing::warn!("o disparo do gatilho não abriu a execução: {e}");
                    Err((StatusCode::INTERNAL_SERVER_ERROR, "failed", "a execução não abriu".into()))
                }
            }
        })
        .await
        .unwrap_or_else(|_| Err((StatusCode::INTERNAL_SERVER_ERROR, "failed", "a execução não abriu".into())));
        let (run, wait) = match started {
            Ok(started) => started,
            Err((status, code, message)) => return refuse(status, code, &cut(&av_core::redaction::redact(&message))),
        };
        tracing::info!(trigger = %entry.id, ip = %ip, run = %run, "gatilho do Dify abriu a execução");
        let Some(wait) = wait else {
            return (json_reply(StatusCode::ACCEPTED, json!({ "run_id": run, "status": "running" })), Some(run), None);
        };
        let deadline = tokio::time::Instant::now() + Duration::from_secs(wait);
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            let waited = if left.is_zero() { None } else { self.manager.wait_workflow_run(run, left).await.ok() };
            match waited {
                Some((WorkflowWait::Finished, detail)) => {
                    let workflow = self.workflow_of(entry).await;
                    return (json_reply(StatusCode::OK, finished(&detail, workflow.as_ref())), Some(run), None);
                }
                Some((WorkflowWait::StillRunning, _)) if !left.is_zero() && tokio::time::Instant::now() < deadline => continue,
                Some((_, detail)) => {
                    let body = json!({ "run_id": run, "status": detail.run.status });
                    return (json_reply(StatusCode::ACCEPTED, body), Some(run), None);
                }
                None => return (json_reply(StatusCode::ACCEPTED, json!({ "run_id": run, "status": "running" })), Some(run), None),
            }
        }
    }

    async fn workflow_of(&self, entry: &Enabled) -> Option<workflows::Workflow> {
        let (manager, on) = (self.manager.clone(), entry.clone());
        tokio::task::spawn_blocking(move || workflows::parse(&manager.workflow_file(on.project, &on.workflow).ok()?.source).ok()).await.ok().flatten()
    }
}

/// A resposta de uma execução que terminou: o estado, o erro e a saída do último passo (na ordem do arquivo) que
/// terminou bem, com o filtro de segredos e o teto.
fn finished(detail: &av_core::manager::WorkflowRunDetail, workflow: Option<&workflows::Workflow>) -> Value {
    let mut body = json!({ "run_id": detail.run.id, "status": detail.run.status });
    if let Some(error) = &detail.run.error {
        body["error"] = Value::String(cut(&av_core::redaction::redact(error)));
    }
    if detail.run.status != WorkflowRunStatus::Succeeded {
        return body;
    }
    let order: Vec<&str> = workflow.map(|w| w.steps.iter().map(|s| s.id.as_str()).collect()).unwrap_or_default();
    let last = order
        .iter()
        .rev()
        .filter_map(|id| detail.steps.iter().find(|r| r.step == *id))
        .find(|r| r.status == WorkflowStepStatus::Succeeded && r.output.is_some());
    if let Some(row) = last {
        let full = av_core::redaction::redact(row.output.as_deref().unwrap_or_default());
        let text = cut(&full);
        let mut output = json!({ "step": row.step, "text": text, "truncated": row.truncated || text.chars().count() < full.chars().count() });
        let typed = row.outputs.as_ref().map(|o| av_core::redaction::redact(&o.to_string()));
        if let Some(typed) = typed.filter(|t| t.chars().count() <= MAX_OUTPUT_CHARS)
            && let Ok(value) = serde_json::from_str::<Value>(&typed)
        {
            output["outputs"] = value;
        }
        body["output"] = output;
    }
    body
}

/// Corta em [`MAX_OUTPUT_CHARS`] caracteres.
fn cut(text: &str) -> String {
    text.chars().take(MAX_OUTPUT_CHARS).collect()
}

fn json_reply(status: StatusCode, body: Value) -> Response {
    let mut response = (status, axum::Json(body)).into_response();
    response.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
    response
}

/// Uma recusa: a resposta e o motivo para o registro.
fn refuse(status: StatusCode, code: &'static str, message: &str) -> (Response, Option<Uuid>, Option<String>) {
    (json_reply(status, json!({ "error": message, "code": code })), None, Some(message.to_owned()))
}

/// O único handler do listener: `POST /hooks/v1/<id>`; o resto é 404.
async fn handle(State(hooks): State<Arc<Hooks>>, ConnectInfo(peer): ConnectInfo<Peer>, method: Method, uri: Uri, headers: HeaderMap, body: Body) -> Response {
    let id = uri.path().strip_prefix("/hooks/v1/").filter(|id| valid_id(id));
    let (Method::POST, Some(id)) = (method, id) else {
        return json_reply(StatusCode::NOT_FOUND, json!({ "error": "não encontrado", "code": "not_found" }));
    };
    let ip = peer.0.ip();
    if !private_ip(ip) {
        return json_reply(StatusCode::FORBIDDEN, json!({ "error": "origem fora da rede local", "code": "forbidden" }));
    }
    let admitted = hooks.limiter.lock().unwrap().admit(ip, Instant::now());
    if !admitted {
        hooks.refused.fetch_add(1, Ordering::Relaxed);
        tracing::warn!(trigger = %id, ip = %ip, "gatilho do Dify acima do teto por hora");
        let mut response = json_reply(StatusCode::TOO_MANY_REQUESTS, json!({ "error": "disparos demais nesta hora", "code": "rate_limited" }));
        response.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("3600"));
        return response;
    }
    let (response, run, reason) = hooks.fire(id, ip, &headers, body).await;
    let fire = Fire { at: Utc::now(), trigger: id.to_owned(), ip: ip.to_string(), status: response.status().as_u16(), run, reason };
    hooks.record(fire).await;
    response
}

/// O id de um gatilho na URL: minúsculas, dígitos e hífen, até 64.
fn valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// O endereço de quem conectou.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Peer(pub SocketAddr);

impl Connected<IncomingStream<'_, HookListener>> for Peer {
    fn connect_info(stream: IncomingStream<'_, HookListener>) -> Self {
        Peer(*stream.remote_addr())
    }
}

/// O listener com teto de conexões; cada conexão leva os prazos ([`Guarded`]).
pub(crate) struct HookListener {
    inner: TcpListener,
    permits: Arc<Semaphore>,
}

impl axum::serve::Listener for HookListener {
    type Io = Guarded;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        loop {
            let Ok(permit) = self.permits.clone().acquire_owned().await else { continue };
            match self.inner.accept().await {
                Ok((io, addr)) => return (Guarded::new(io, permit), addr),
                Err(e) => {
                    tracing::debug!("conexão recusada no listener dos gatilhos: {e}");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        }
    }

    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        self.inner.local_addr()
    }
}

/// Uma conexão com prazos: os cabeçalhos (até a linha em branco) em [`HEADER_DEADLINE`] e a vida inteira até o maior
/// `wait` mais uma folga. A resposta fecha a conexão (`Connection: close`), então há uma requisição por conexão.
pub(crate) struct Guarded {
    io: TcpStream,
    _permit: OwnedSemaphorePermit,
    headers: Pin<Box<tokio::time::Sleep>>,
    life: Pin<Box<tokio::time::Sleep>>,
    /// Os últimos bytes lidos, para achar `\r\n\r\n` entre dois pedaços.
    tail: Vec<u8>,
    headers_done: bool,
}

impl Guarded {
    fn new(io: TcpStream, permit: OwnedSemaphorePermit) -> Self {
        let life = Duration::from_secs(workflows::MAX_TRIGGER_WAIT_SECS) + BODY_DEADLINE + HEADER_DEADLINE + Duration::from_secs(30);
        Self {
            io,
            _permit: permit,
            headers: Box::pin(tokio::time::sleep(HEADER_DEADLINE)),
            life: Box::pin(tokio::time::sleep(life)),
            tail: Vec::new(),
            headers_done: false,
        }
    }

    fn expired(&mut self, cx: &mut Context<'_>) -> bool {
        if self.life.as_mut().poll(cx).is_ready() {
            return true;
        }
        !self.headers_done && self.headers.as_mut().poll(cx).is_ready()
    }
}

fn timed_out() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::TimedOut, "prazo da conexão do gatilho")
}

impl AsyncRead for Guarded {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        if self.expired(cx) {
            return Poll::Ready(Err(timed_out()));
        }
        let before = buf.filled().len();
        let polled = Pin::new(&mut self.io).poll_read(cx, buf);
        if let Poll::Ready(Ok(())) = &polled
            && !self.headers_done
        {
            let mut seen = std::mem::take(&mut self.tail);
            seen.extend_from_slice(&buf.filled()[before..]);
            if seen.windows(4).any(|w| w == b"\r\n\r\n") {
                self.headers_done = true;
            } else {
                let keep = seen.len().saturating_sub(3);
                self.tail = seen.split_off(keep);
            }
        }
        polled
    }
}

impl AsyncWrite for Guarded {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<std::io::Result<usize>> {
        if self.life.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Err(timed_out()));
        }
        Pin::new(&mut self.io).poll_write(cx, data)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use av_core::approvals::{ApprovalDecision, ApprovalKind, ApprovalRequest, content_hash};
    use av_core::manager::{ExternalStep, WorkflowSteps};
    use av_core::{Manager, Store};

    use super::*;
    use crate::vault::fake::FakeSecrets;

    /// Um passo `dify` que nunca termina: a execução fica rodando.
    struct Never;

    impl WorkflowSteps for Never {
        fn start(&self, _: ExternalStep) {}
        fn cancel(&self, _: Uuid) {}
    }

    struct Scene {
        dir: tempfile::TempDir,
        manager: Manager,
        project: Uuid,
        hooks: Arc<Hooks>,
        secrets: Arc<FakeSecrets>,
    }

    const PR: &str = "version: 3\nname: ao-receber\ninputs:\n  - {id: pr, required: true}\non:\n  dify: {id: pr-aberto, inputs: {pr: \"{{ event.pr.number }}\"}, wait: 10s}\nsteps:\n  - {id: resumir, type: reduce, op: template, template: \"PR {{ inputs.pr }}\"}\n";

    impl Scene {
        fn new(addr: &str) -> Scene {
            let dir = tempfile::tempdir().unwrap();
            let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
            manager.set_workflows_dir(dir.path().join("global"));
            manager.set_workflow_steps(Arc::new(Never));
            let folder = dir.path().join("projeto");
            std::fs::create_dir_all(folder.join(".agent-vision").join("workflows")).unwrap();
            let project = manager.add_project(folder.to_str().unwrap(), Some("projeto".into())).unwrap().id;
            let secrets = Arc::new(FakeSecrets::default());
            let vault = Arc::new(Vault::new(secrets.clone(), Arc::new(|_: &str| None)));
            let hooks = Arc::new(Hooks::new(manager.clone(), vault, addr.parse().unwrap(), "127.0.0.1:7317".parse().unwrap()));
            Scene { dir, manager, project, hooks, secrets }
        }

        /// Grava o workflow no projeto e, com `approve`, aprova o conteúdo de agora.
        fn workflow(&self, name: &str, source: &str, approve: bool) {
            let path = self.dir.path().join("projeto").join(".agent-vision").join("workflows").join(format!("{name}.yaml"));
            std::fs::write(path, source).unwrap();
            if approve {
                let request = ApprovalRequest {
                    kind: ApprovalKind::Workflow,
                    subject: format!(".agent-vision/workflows/{name}.yaml"),
                    project: Some(self.project),
                    sha256: content_hash(source.as_bytes()),
                    summary: Default::default(),
                };
                self.manager.approval_check(request).unwrap();
                let decision = ApprovalDecision {
                    kind: ApprovalKind::Workflow,
                    subject: format!(".agent-vision/workflows/{name}.yaml"),
                    project: Some(self.project),
                    sha256: content_hash(source.as_bytes()),
                };
                self.manager.approve(decision).unwrap();
            }
        }

        async fn bound(&self) -> SocketAddr {
            self.hooks.running.lock().await.bound.expect("o listener devia estar no ar")
        }

        fn vault(&self) -> Vault {
            Vault::new(self.secrets.clone(), Arc::new(|_: &str| None))
        }
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().build().unwrap()
    }

    async fn post(addr: SocketAddr, id: &str, token: &str, body: Value) -> (u16, Value) {
        let response = client().post(format!("http://{addr}/hooks/v1/{id}")).bearer_auth(token).json(&body).send().await.unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_gatilho_valido_abre_a_execucao_e_espera_o_fim() {
        let s = Scene::new("127.0.0.1:0");
        s.workflow("ao-receber", PR, true);
        assert!(s.hooks.running.lock().await.bound.is_none(), "sem gatilho ligado, nada ouve");
        let issued = s.hooks.enable("pr-aberto", s.project).await.unwrap();
        assert_eq!(issued.token.len(), 64);
        let addr = s.bound().await;
        assert!(issued.url.ends_with("/hooks/v1/pr-aberto"));
        let secret = secret_name(s.project, "pr-aberto");
        assert!(secret.starts_with("dify/hook-") && s.vault().exists(&secret).unwrap());

        let (status, body) = post(addr, "pr-aberto", &issued.token, json!({ "pr": { "number": 42 } })).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!((body["status"].as_str(), body["output"]["text"].as_str()), (Some("succeeded"), Some("PR 42")));
        let run: Uuid = body["run_id"].as_str().unwrap().parse().unwrap();
        assert_eq!(s.manager.workflow_run(run).unwrap().run.inputs["pr"], "42", "a entrada veio do mapa do evento");

        // Evento sem o campo mapeado: 400, e nada roda.
        let (status, body) = post(addr, "pr-aberto", &issued.token, json!({ "outro": 1 })).await;
        assert_eq!((status, body["code"].as_str()), (400, Some("invalid_event")), "{body}");

        let overview = s.hooks.overview().await.unwrap();
        let view = overview.triggers.iter().find(|t| t.id == "pr-aberto").unwrap();
        assert!(view.enabled && !view.orphan, "{view:?}");
        assert_eq!(overview.fires.iter().map(|f| f.status).collect::<Vec<_>>(), [400, 200], "cada disparo fica registrado");
        assert_eq!(overview.fires[1].run, Some(run));
        assert!(!serde_json::to_string(&overview).unwrap().contains(&issued.token), "o token não volta na listagem");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_gatilho_recusa_token_origin_corpo_e_tipo() {
        let s = Scene::new("127.0.0.1:0");
        s.workflow("ao-receber", PR, true);
        let issued = s.hooks.enable("pr-aberto", s.project).await.unwrap();
        let addr = s.bound().await;
        let event = json!({ "pr": { "number": 1 } });

        for (id, token) in [("pr-aberto", "errado"), ("pr-aberto", ""), ("pr-aberto", crate::TEST_TOKEN), ("outro", issued.token.as_str())] {
            let (status, body) = post(addr, id, token, event.clone()).await;
            assert_eq!((status, body["error"].as_str()), (401, Some("não autorizado")), "{id} {token}: {body}");
        }
        let url = format!("http://{addr}/hooks/v1/pr-aberto");
        let browser = client().post(&url).bearer_auth(&issued.token).header("Origin", "http://exemplo.com").json(&event).send().await.unwrap();
        assert_eq!(browser.status().as_u16(), 403);
        let text = client().post(&url).bearer_auth(&issued.token).header("Content-Type", "text/plain").body("{}").send().await.unwrap();
        assert_eq!(text.status().as_u16(), 415);
        let big = format!("{{\"x\": \"{}\"}}", "a".repeat(MAX_BODY));
        let big = client().post(&url).bearer_auth(&issued.token).header("Content-Type", "application/json").body(big).send().await.unwrap();
        assert_eq!(big.status().as_u16(), 413);
        let (status, _) = post(addr, "pr-aberto", &issued.token, json!([1, 2])).await;
        assert_eq!(status, 400, "o evento é um objeto");
        let get = client().get(&url).bearer_auth(&issued.token).send().await.unwrap();
        assert_eq!(get.status().as_u16(), 404);
        let api = client().get(format!("http://{addr}/api/health")).send().await.unwrap();
        assert_eq!(api.status().as_u16(), 404, "o listener não tem a API");
        assert!(s.manager.workflow_runs(&Default::default()).unwrap().is_empty(), "nenhuma recusa abriu execução");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_gatilho_tem_teto_por_hora() {
        let s = Scene::new("127.0.0.1:0");
        s.workflow("ao-receber", PR, true);
        s.hooks.enable("pr-aberto", s.project).await.unwrap();
        let addr = s.bound().await;
        for _ in 0..PER_IP_PER_HOUR {
            assert_eq!(post(addr, "pr-aberto", "errado", json!({})).await.0, 401);
        }
        let (status, body) = post(addr, "pr-aberto", "errado", json!({})).await;
        assert_eq!((status, body["code"].as_str()), (429, Some("rate_limited")));
        assert_eq!(s.hooks.overview().await.unwrap().refused, 1);

        let mut limiter = Limiter::default();
        let now = Instant::now();
        let (a, b): (IpAddr, IpAddr) = ("10.0.0.1".parse().unwrap(), "10.0.0.2".parse().unwrap());
        assert!((0..PER_IP_PER_HOUR).all(|_| limiter.admit(a, now)));
        assert!(!limiter.admit(a, now) && limiter.admit(b, now), "o teto é por IP");
        assert!(limiter.admit(a, now + HOUR), "depois de uma hora, volta");
        let mut total = Limiter::default();
        let ips: Vec<IpAddr> = (0..TOTAL_PER_HOUR).map(|n| IpAddr::from([10, 0, (n / 250) as u8, (n % 250) as u8])).collect();
        assert!(ips.into_iter().all(|ip| total.admit(ip, now)));
        assert!(!total.admit("10.9.9.9".parse().unwrap(), now), "o teto total vale para todos");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_gatilho_sem_espera_prazo_teto_e_aprovacao() {
        let s = Scene::new("127.0.0.1:0");
        let parado = "version: 3\nname: parado\non:\n  - dify: {id: parado, wait: 1s}\nsteps:\n  - {id: r, type: dify, app: app-1}\n";
        s.workflow("parado", parado, true);
        let espera = s.hooks.enable("parado", s.project).await.unwrap();
        let addr = s.bound().await;
        let (status, body) = post(addr, "parado", &espera.token, json!({})).await;
        assert_eq!((status, body["status"].as_str()), (202, Some("running")), "o prazo venceu: 202 e a execução segue");
        let run: Uuid = body["run_id"].as_str().unwrap().parse().unwrap();
        assert_eq!(s.manager.workflow_run(run).unwrap().run.status, WorkflowRunStatus::Running);

        let solto = "version: 3\nname: solto\non:\n  dify: {id: solto}\nsteps:\n  - {id: r, type: dify, app: app-1}\n";
        s.workflow("solto", solto, true);
        let livre = s.hooks.enable("solto", s.project).await.unwrap();
        let (status, body) = post(addr, "solto", &livre.token, json!({})).await;
        assert_eq!((status, body["status"].as_str()), (202, Some("running")), "sem `wait`, responde logo");

        // O arquivo mudou: sem a aprovação do conteúdo novo, 403.
        s.workflow("solto", &format!("{solto}# mudou\n"), false);
        let (status, body) = post(addr, "solto", &livre.token, json!({})).await;
        assert_eq!((status, body["code"].as_str()), (403, Some("needs_approval")), "{body}");

        let acima = "version: 3\nname: acima\non:\n  dify: {id: acima}\nsteps:\n  - {id: a, agent: claude, prompt: oi, permission: edit}\n";
        s.workflow("acima", acima, true);
        let teto = s.hooks.enable("acima", s.project).await.unwrap();
        let (status, body) = post(addr, "acima", &teto.token, json!({})).await;
        assert_eq!((status, body["code"].as_str()), (403, Some("over_ceiling")), "{body}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_trocar_e_desligar_o_token() {
        let s = Scene::new("127.0.0.1:0");
        s.workflow("ao-receber", PR, true);
        let first = s.hooks.enable("pr-aberto", s.project).await.unwrap();
        assert!(matches!(s.hooks.enable("pr-aberto", s.project).await, Err(HookError::Conflict("already_enabled", _))));
        let addr = s.bound().await;
        let second = s.hooks.rotate("pr-aberto").await.unwrap();
        assert_ne!(first.token, second.token);
        let event = json!({ "pr": { "number": 7 } });
        assert_eq!(post(addr, "pr-aberto", &first.token, event.clone()).await.0, 401, "o token antigo deixou de valer");
        assert_eq!(post(addr, "pr-aberto", &second.token, event).await.0, 200);

        s.hooks.disable("pr-aberto").await.unwrap();
        assert!(s.hooks.running.lock().await.bound.is_none(), "sem gatilho ligado, o listener cai");
        assert!(!s.vault().exists(&secret_name(s.project, "pr-aberto")).unwrap(), "desligar apaga o token");
        assert!(matches!(s.hooks.rotate("pr-aberto").await, Err(HookError::NotFound(_))));

        // O gatilho que some do arquivo fica listado para desligar.
        s.hooks.enable("pr-aberto", s.project).await.unwrap();
        let without = PR.lines().filter(|l| !l.starts_with("on:") && !l.starts_with("  dify:")).collect::<Vec<_>>().join("\n");
        s.workflow("ao-receber", &without, true);
        let overview = s.hooks.overview().await.unwrap();
        assert!(overview.triggers.iter().any(|t| t.id == "pr-aberto" && t.orphan), "{:?}", overview.triggers);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_listener_nao_sobe_em_ip_publico() {
        let api: SocketAddr = "127.0.0.1:7317".parse().unwrap();
        for bad in ["8.8.8.8:7318", "0.0.0.0:7318", "[::]:7318", "127.0.0.1:7317", "100.64.0.1:7318", "[2001:db8::1]:7318"] {
            assert!(check_addr(bad.parse().unwrap(), api).is_err(), "{bad}");
        }
        for good in ["127.0.0.1:7318", "10.1.2.3:7318", "172.17.0.1:7318", "192.168.0.10:7318", "[::1]:7318", "[fd00::1]:7318"] {
            assert!(check_addr(good.parse().unwrap(), api).is_ok(), "{good}");
        }
        assert!(check_addr("127.0.0.1:9000".parse().unwrap(), "127.0.0.1:9000".parse().unwrap()).is_err(), "nunca a porta da API");

        let s = Scene::new("8.8.8.8:7318");
        s.workflow("ao-receber", PR, true);
        s.hooks.enable("pr-aberto", s.project).await.unwrap();
        let overview = s.hooks.overview().await.unwrap();
        assert!(!overview.listener.running);
        assert!(overview.listener.error.unwrap().contains("loopback ou IP privado"));
    }
}
