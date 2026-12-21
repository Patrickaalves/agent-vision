//! Sonda do estado do ai-memory (ADR 0052): procura o binário (`AV_AI_MEMORY_BIN` ou `PATH`), roda
//! `--version` com prazo de 3 s e consulta `GET <url>/admin/status` com prazo de 2 s, só em loopback,
//! sem proxy e sem seguir redirecionamento. Da resposta lê só a versão e as contagens; o token nunca
//! é lido pelo daemon (a CLI o resolve).
//!
//! - **Nunca falha:** cada problema vira um estado (`off`, `not_installed`, `server_down`,
//!   `needs_token`, `ready`) com o texto do que fazer (`problem`, vazio em `ready`).
//! - **Endereço:** `AV_AI_MEMORY_URL` ou o padrão `http://127.0.0.1:49374`; qualquer host fora de
//!   loopback é recusado, e `localhost` vira `127.0.0.1` para falar com o servidor local.
//! - **Configuração:** `settings`, chave `ai_memory` (`enabled` e `handoff`, os dois ligados por
//!   padrão). Desligada a integração (`enabled: false`), o estado é `off`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use av_core::Manager;
use serde::{Deserialize, Serialize};

use crate::mcp_client;

/// Endereço padrão do servidor local do ai-memory.
pub(crate) const DEFAULT_URL: &str = "http://127.0.0.1:49374";
/// Chave da tabela `settings` das preferências do ai-memory.
pub(crate) const SETTINGS_KEY: &str = "ai_memory";
/// Prazo de `ai-memory --version`.
#[cfg(not(test))]
const VERSION_TIMEOUT: Duration = Duration::from_secs(3);
/// Nos testes o `ai-memory` é um script `sh`, que no Windows com a suíte toda rodando pode levar mais de 3 s
/// para abrir; nenhum teste depende do prazo vencer.
#[cfg(test)]
const VERSION_TIMEOUT: Duration = Duration::from_secs(30);
/// Prazo de `GET <url>/admin/status`.
const SERVER_TIMEOUT: Duration = Duration::from_secs(2);
/// Teto da resposta de status (só versão e contagens).
const MAX_STATUS_BYTES: usize = 256 * 1024;

fn default_true() -> bool {
    true
}

/// Preferências do ai-memory guardadas em `settings` (chave `ai_memory`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct AiMemorySettings {
    /// Integração ligada; desligada, a sonda responde `off`.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Handoff no fim da tarefa (padrão ligado).
    #[serde(default = "default_true")]
    pub handoff: bool,
}

impl Default for AiMemorySettings {
    fn default() -> Self {
        Self { enabled: true, handoff: true }
    }
}

/// As preferências salvas; as padrão (tudo ligado) se nunca foram salvas.
pub(crate) fn settings(manager: &Manager) -> AiMemorySettings {
    manager.load_setting(SETTINGS_KEY).unwrap_or_else(|e| {
        tracing::warn!("não deu para ler a configuração do ai-memory: {e}");
        AiMemorySettings::default()
    })
}

/// As preferências como valem agora: desligadas enquanto o plugin oficial `ai-memory` não estiver aprovado
/// (ponte, `plugins::bridges`). A tela de configuração lê [`settings`], o que foi salvo.
pub(crate) fn effective(manager: &Manager) -> AiMemorySettings {
    let mut settings = settings(manager);
    settings.enabled &= manager.bridge_enabled(crate::plugins::bridges::id::AI_MEMORY);
    settings
}

/// Estados possíveis da sonda.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum State {
    Off,
    NotInstalled,
    ServerDown,
    NeedsToken,
    Ready,
}

/// Quanto o servidor guarda (lido de `/admin/status`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Counts {
    #[serde(default)]
    pub sessions: i64,
    #[serde(default)]
    pub observations: i64,
    #[serde(default)]
    pub pages_latest: i64,
}

/// Resultado da sonda (`GET /api/ai-memory/status`).
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Status {
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub counts: Option<Counts>,
    pub url: String,
    /// O que fazer quando o estado não é `ready`; vazio em `ready`.
    pub problem: String,
}

/// O que a sonda procura: o binário da CLI e o endereço do servidor.
#[derive(Debug, Clone)]
pub(crate) struct Probe {
    bin: PathBuf,
    url: String,
}

impl Probe {
    /// A configuração do ambiente do daemon (`AV_AI_MEMORY_BIN`/`PATH` e `AV_AI_MEMORY_URL`).
    pub(crate) fn from_env() -> Self {
        let url = std::env::var("AV_AI_MEMORY_URL")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| DEFAULT_URL.to_owned());
        Self { bin: crate::ai_memory::bin(), url }
    }

    /// Sonda o estado; `enabled` falso devolve `off` sem tocar no disco nem na rede.
    pub(crate) async fn check(&self, enabled: bool) -> Status {
        if !enabled {
            return Status {
                state: State::Off,
                path: None,
                version: None,
                server_version: None,
                counts: None,
                url: self.url.clone(),
                problem: "o ai-memory está desligado nas Configurações; ligue a integração para usá-lo".into(),
            };
        }
        let Some(bin) = resolve_binary(&self.bin) else {
            return Status {
                state: State::NotInstalled,
                path: None,
                version: None,
                server_version: None,
                counts: None,
                url: self.url.clone(),
                problem: "o ai-memory não foi encontrado em AV_AI_MEMORY_BIN nem no PATH; instale o programa ou aponte a variável para ele".into(),
            };
        };
        let path = Some(bin.display().to_string());
        let base = match loopback_base(&self.url) {
            Ok(base) => base,
            Err(why) => {
                let version = read_version(&bin).await;
                return Status {
                    state: State::ServerDown,
                    path,
                    version,
                    server_version: None,
                    counts: None,
                    url: self.url.clone(),
                    problem: format!("a URL do ai-memory não é aceita ({why}); use http://127.0.0.1:49374 em AV_AI_MEMORY_URL"),
                };
            }
        };
        let (version, reply) = tokio::join!(read_version(&bin), probe_server(&base));
        match reply {
            ServerReply::Ready { version: server_version, counts } => Status {
                state: State::Ready,
                path,
                version,
                server_version: Some(server_version),
                counts,
                url: base,
                problem: String::new(),
            },
            ServerReply::NeedsToken(problem) => Status {
                state: State::NeedsToken,
                path,
                version,
                server_version: None,
                counts: None,
                url: base,
                problem,
            },
            ServerReply::Down(problem) => Status {
                state: State::ServerDown,
                path,
                version,
                server_version: None,
                counts: None,
                url: base,
                problem,
            },
        }
    }
}

/// O caminho de um binário achado: direto quando o caminho é explícito, ou pelo `PATH` quando é só o nome.
pub(crate) fn resolve_binary(candidate: &Path) -> Option<PathBuf> {
    if candidate.components().count() > 1 {
        let program = if cfg!(windows) {
            av_core::process::resolve_program(candidate, &std::env::temp_dir())
        } else {
            candidate.to_path_buf()
        };
        return program.is_file().then_some(program);
    }
    which::which(candidate).ok()
}

/// `--version` da CLI, ou `None` se não deu para ler (a versão do programa é só informação).
async fn read_version(bin: &Path) -> Option<String> {
    let out = crate::ai_memory::run(bin, &std::env::temp_dir(), &["--version"], VERSION_TIMEOUT).await.ok()?;
    parse_version(&out)
}

/// A versão da linha `ai-memory 2.6.1`.
fn parse_version(stdout: &str) -> Option<String> {
    stdout.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("ai-memory")?.trim_start();
        let token = rest.split_whitespace().next()?;
        let ok = token.chars().next().is_some_and(|c| c.is_ascii_digit()) && token.contains('.');
        ok.then(|| token.to_owned())
    })
}

/// O endereço base, normalizado em `http://127.0.0.1[:porta]`; recusa tudo o que não é loopback
/// (`localhost` ou `127.0.0.1`), com caminho, parâmetros, usuário ou esquema diferente de `http`.
pub(crate) fn loopback_base(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("endereço vazio".into());
    }
    let url = reqwest::Url::parse(raw).map_err(|_| "endereço inválido; use o formato http://127.0.0.1:49374".to_owned())?;
    if url.scheme() != "http" {
        return Err(format!("o esquema {:?} não é aceito; use http", url.scheme()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("o endereço não pode ter usuário nem senha".into());
    }
    if (url.path() != "" && url.path() != "/") || url.query().is_some() || url.fragment().is_some() {
        return Err("o endereço deve ter só o host e a porta, sem caminho nem parâmetros".into());
    }
    let host = url.host_str().ok_or_else(|| "endereço sem host".to_owned())?;
    if !host.eq_ignore_ascii_case("localhost") && host != "127.0.0.1" {
        return Err(format!("o host {host} não é da própria máquina; use localhost ou 127.0.0.1"));
    }
    if url.port() == Some(0) {
        return Err("porta 0 não é válida".into());
    }
    let port = url.port().map(|port| format!(":{port}")).unwrap_or_default();
    Ok(format!("http://127.0.0.1{port}"))
}

/// O que `GET <url>/admin/status` respondeu, já classificado.
enum ServerReply {
    Ready { version: String, counts: Option<Counts> },
    NeedsToken(String),
    Down(String),
}

/// Cliente só para o servidor local: sem proxy, sem redirecionamento e com prazo curto.
async fn probe_server(base: &str) -> ServerReply {
    let client = match reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(SERVER_TIMEOUT)
        .connect_timeout(SERVER_TIMEOUT)
        .user_agent(format!("agent-vision/{}", env!("CARGO_PKG_VERSION")))
        .build()
    {
        Ok(client) => client,
        Err(e) => return ServerReply::Down(format!("não deu para criar o cliente HTTP da sonda: {e}")),
    };
    let mut response = match client
        .get(format!("{base}/admin/status"))
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    {
        Ok(response) => response,
        Err(e) => {
            let why = if e.is_timeout() {
                "sem resposta no prazo"
            } else if e.is_connect() {
                "sem conexão"
            } else {
                "falha na conexão"
            };
            return ServerReply::Down(format!(
                "o servidor do ai-memory não responde em {base} ({why}); inicie o servidor ou ajuste AV_AI_MEMORY_URL"
            ));
        }
    };
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return ServerReply::NeedsToken(
            "o servidor do ai-memory pede um token; a CLI do ai-memory resolve o token (rode `ai-memory setup` ou configure-o nela)"
                .into(),
        );
    }
    if !status.is_success() {
        return ServerReply::Down(format!("o servidor do ai-memory respondeu HTTP {} em {base}", status.as_u16()));
    }
    let body = match mcp_client::read_body(&mut response, MAX_STATUS_BYTES).await {
        Ok(body) => body,
        Err(e) => return ServerReply::Down(format!("a resposta do servidor do ai-memory não foi lida: {e}")),
    };
    #[derive(Deserialize)]
    struct Body {
        #[serde(default)]
        version: String,
        #[serde(default)]
        counts: Option<Counts>,
    }
    match serde_json::from_slice::<Body>(&body) {
        Ok(body) if !body.version.trim().is_empty() => ServerReply::Ready { version: body.version, counts: body.counts },
        _ => ServerReply::Down(format!("a resposta de {base}/admin/status não parece ser a do ai-memory")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("av-ai-memory-status-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        av_core::paths::canonicalize(&dir).unwrap()
    }

    fn fake_bin(dir: &Path) -> PathBuf {
        av_fake_cli::sh(&dir.join("ai-memory"), "if [ \"$1\" = --version ]; then echo 'ai-memory 2.6.1'; exit 0; fi\nexit 1")
    }

    /// Servidor HTTP local que responde uma vez e devolve a requisição recebida.
    async fn serve_once(status: &str, body: &str) -> (String, tokio::sync::oneshot::Receiver<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let (status, body) = (status.to_owned(), body.to_owned());
        tokio::spawn(async move {
            let Ok((mut socket, _)) = listener.accept().await else { return };
            let mut buf = vec![0u8; 8192];
            let mut request = Vec::new();
            loop {
                match socket.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        request.extend_from_slice(&buf[..n]);
                        if request.windows(4).any(|w| w == b"\r\n\r\n") {
                            break;
                        }
                    }
                }
            }
            let _ = tx.send(String::from_utf8_lossy(&request).into_owned());
            let reply = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(reply.as_bytes()).await;
        });
        (format!("http://{addr}"), rx)
    }

    /// Endereço local que aceita a conexão e fecha sem responder: servidor fora do ar.
    async fn closed_url() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((socket, _)) = listener.accept().await {
                drop(socket);
            }
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn desligado_nao_toca_no_binario_nem_na_rede() {
        let probe = Probe { bin: PathBuf::from("/nao/existe/ai-memory"), url: "http://example.com".into() };
        let status = probe.check(false).await;
        assert_eq!(status.state, State::Off);
        assert!(status.problem.contains("desligado"));
        assert!(status.path.is_none() && status.version.is_none());
    }

    #[tokio::test]
    async fn sem_programa_fica_nao_instalado_com_o_que_fazer() {
        let probe = Probe { bin: PathBuf::from("/nao/existe/ai-memory"), url: DEFAULT_URL.into() };
        let status = probe.check(true).await;
        assert_eq!(status.state, State::NotInstalled);
        assert!(status.problem.contains("PATH") && status.problem.contains("AV_AI_MEMORY_BIN"));
        assert!(status.path.is_none());
    }

    #[tokio::test]
    async fn servidor_fora_do_ar_fica_server_down_com_a_versao_do_programa() {
        let dir = temp_dir("down");
        let base = closed_url().await;
        let status = Probe { bin: fake_bin(&dir), url: base.clone() }.check(true).await;
        assert_eq!(status.state, State::ServerDown);
        assert_eq!(status.version.as_deref(), Some("2.6.1"));
        assert!(status.path.is_some());
        assert!(status.problem.contains("não responde"), "{}", status.problem);
        assert_eq!(status.url, base);
    }

    #[tokio::test]
    async fn servidor_que_pede_token_fica_needs_token() {
        let dir = temp_dir("token");
        let (url, _request) = serve_once("401 Unauthorized", "").await;
        let status = Probe { bin: fake_bin(&dir), url }.check(true).await;
        assert_eq!(status.state, State::NeedsToken);
        assert!(status.problem.contains("token"), "{}", status.problem);
        assert_eq!(status.version.as_deref(), Some("2.6.1"));
    }

    #[tokio::test]
    async fn pronto_le_so_versao_e_contagens_sem_mandar_token() {
        let dir = temp_dir("ready");
        let body = r#"{"version":"2.6.2","counts":{"sessions":4,"observations":9,"pages_latest":2},"providers":{"x":1}}"#;
        let (url, request) = serve_once("200 OK", body).await;
        let status = Probe { bin: fake_bin(&dir), url }.check(true).await;
        assert_eq!(status.state, State::Ready);
        assert!(status.problem.is_empty());
        assert_eq!(status.version.as_deref(), Some("2.6.1"));
        assert_eq!(status.server_version.as_deref(), Some("2.6.2"));
        assert_eq!(status.counts, Some(Counts { sessions: 4, observations: 9, pages_latest: 2 }));
        let request = request.await.unwrap();
        assert!(request.starts_with("GET /admin/status HTTP/1.1"), "{request}");
        assert!(!request.to_ascii_lowercase().contains("authorization"), "o daemon não manda token: {request}");
    }

    #[tokio::test]
    async fn resposta_que_nao_e_do_ai_memory_fica_server_down() {
        let dir = temp_dir("formato");
        let (url, _request) = serve_once("200 OK", r#"{"ok":true}"#).await;
        let status = Probe { bin: fake_bin(&dir), url }.check(true).await;
        assert_eq!(status.state, State::ServerDown);
        assert!(status.problem.contains("não parece ser a do ai-memory"), "{}", status.problem);
    }

    #[test]
    fn url_so_aceita_loopback_http_sem_caminho_e_normaliza_localhost() {
        assert_eq!(loopback_base("http://127.0.0.1:49374").unwrap(), "http://127.0.0.1:49374");
        assert_eq!(loopback_base("http://127.0.0.1:49374/").unwrap(), "http://127.0.0.1:49374");
        assert_eq!(loopback_base("http://localhost:49374").unwrap(), "http://127.0.0.1:49374");
        assert_eq!(loopback_base("  http://LOCALHOST:8080 ").unwrap(), "http://127.0.0.1:8080");
        for bad in [
            "",
            "127.0.0.1:49374",
            "https://127.0.0.1:49374",
            "http://example.com:49374",
            "http://192.168.0.10:49374",
            "http://0.0.0.0:49374",
            "http://127.0.0.2:49374",
            "http://127.0.0.1.evil.com",
            "http://user:pw@127.0.0.1:49374",
            "http://127.0.0.1/admin",
            "http://127.0.0.1:49374?x=1",
            "http://127.0.0.1:49374#frag",
            "http://127.0.0.1:0",
            "http://127.0.0.1:99999",
            "http://[::1]:49374",
        ] {
            assert!(loopback_base(bad).is_err(), "devia recusar {bad:?}");
        }
    }

    #[tokio::test]
    async fn url_fora_de_loopback_e_recusada_sem_consultar_o_servidor() {
        let dir = temp_dir("url");
        let status = Probe { bin: fake_bin(&dir), url: "http://example.com:49374".into() }.check(true).await;
        assert_eq!(status.state, State::ServerDown);
        assert!(status.problem.contains("não é aceita"), "{}", status.problem);
        assert_eq!(status.version.as_deref(), Some("2.6.1"));
    }

    #[test]
    fn versao_e_lida_da_linha_ai_memory() {
        assert_eq!(parse_version("ai-memory 2.6.1\n").as_deref(), Some("2.6.1"));
        assert_eq!(parse_version("INFO iniciando\nai-memory 3.2.5-rc1\n").as_deref(), Some("3.2.5-rc1"));
        assert_eq!(parse_version("outra coisa 1.2.3\n"), None);
    }
}
