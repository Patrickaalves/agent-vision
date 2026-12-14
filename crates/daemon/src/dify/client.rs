//! O cliente HTTP do Dify (ADR 0044): a Service API de cada app e, opcional, o console.
//!
//! # Regras
//!
//! - **Destino conferido e fixo.** O nome da `base_url` é resolvido aqui ([`Target::resolve`]); `http://` só vale
//!   se **todos** os endereços forem de loopback ou de rede privada ([`local_or_private`]), e destino público exige
//!   `https://`. A conexão vai exatamente para os endereços conferidos (`resolve_to_addrs`), sem nova consulta de
//!   DNS no meio.
//! - **Sem proxy e sem redirecionamento.** O cliente ignora o proxy do ambiente e devolve um `3xx` como erro
//!   ([`DifyError::Redirect`]); nunca segue para outro endereço.
//! - **Prazos e tetos.** Conexão em [`CONNECT_TIMEOUT`], pedidos simples em [`REQUEST_TIMEOUT`], a execução no prazo
//!   de quem chama; corpo JSON até [`MAX_JSON_BYTES`], o stream inteiro até [`MAX_STREAM_BYTES`] e cada evento até
//!   [`MAX_EVENT_BYTES`].
//! - **Segredo nunca sai.** A chave da Service API, o e-mail, a senha e os cookies do console só existem em memória
//!   (`Secret` e [`ConsoleSession`], com `Debug` que não mostra nada); vão só em cabeçalho, nunca na URL, e toda
//!   mensagem que volta do Dify passa por [`scrub`] antes de virar erro. Nada aqui grava log com valor.
//! - **O que vem do Dify é dado de fora:** mensagens de erro são cortadas e limpas de caracteres de controle.

use std::collections::BTreeMap;
use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, COOKIE, HeaderMap, SET_COOKIE};
use reqwest::{Client, Method, Response, Url, redirect::Policy};
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::DifyError;
use crate::vault::Secret;

/// Prazo para abrir a conexão.
pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Prazo de um pedido que não é a execução (info, parâmetros, console).
pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Maior corpo JSON lido.
pub(crate) const MAX_JSON_BYTES: usize = 8 << 20;
/// Maior stream de uma execução.
pub(crate) const MAX_STREAM_BYTES: usize = 16 << 20;
/// Maior evento do stream.
pub(crate) const MAX_EVENT_BYTES: usize = 4 << 20;
/// Mais nós guardados no resultado de uma execução.
pub(crate) const MAX_NODES: usize = 200;
/// O campo `user` que a Service API exige.
pub(crate) const USER: &str = "agent-vision";
/// Maior mensagem de erro que vem do Dify, em caracteres.
const MAX_MESSAGE: usize = 300;
/// Mais páginas da lista de apps do console.
const MAX_PAGES: usize = 20;
const PAGE_SIZE: usize = 100;

// ------------------------------------------------------------------ destino

/// Loopback ou rede privada: `127/8`, `10/8`, `172.16/12`, `192.168/16`, `100.64/10` (rede de operadora e VPNs como
/// o Tailscale), `::1` e `fc00::/7`; IPv4 dentro de IPv6 vale pelo IPv4.
pub(crate) fn local_or_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_loopback() || v4.is_private() || (a == 100 && (64..128).contains(&b))
        }
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => local_or_private(IpAddr::V4(v4)),
            None => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00,
        },
    }
}

/// Endereço que não é destino de ninguém: não especificado, multicast, broadcast.
fn unusable(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_unspecified() || v4.is_multicast() || v4.is_broadcast(),
        IpAddr::V6(v6) => v6.is_unspecified() || v6.is_multicast(),
    }
}

/// A regra de endereço sobre o que o nome resolveu.
pub(crate) fn check_addresses(url: &Url, addrs: &[SocketAddr]) -> Result<(), DifyError> {
    let host = url.host_str().unwrap_or_default().to_owned();
    if addrs.is_empty() {
        return Err(DifyError::Unresolved(host));
    }
    if addrs.iter().any(|a| unusable(a.ip())) {
        return Err(DifyError::InvalidUrl(format!("{host} resolve para um endereço que não é destino")));
    }
    if url.scheme() == "http" && !addrs.iter().all(|a| local_or_private(a.ip())) {
        return Err(DifyError::PublicHttp(host));
    }
    Ok(())
}

/// O destino conferido: a raiz do Dify e os endereços para onde a conexão vai.
#[derive(Debug, Clone)]
pub(crate) struct Target {
    base: Url,
    addrs: Vec<SocketAddr>,
}

impl Target {
    /// Resolve o nome da raiz e aplica a regra de endereço. Um IP na URL não passa por DNS.
    pub(crate) async fn resolve(base: &Url) -> Result<Self, DifyError> {
        let host = base.host_str().unwrap_or_default();
        let port = base.port_or_known_default().unwrap_or(80);
        let addrs: Vec<SocketAddr> = match host.trim_matches(['[', ']']).parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, port)],
            Err(_) => tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::lookup_host((host, port)))
                .await
                .map_err(|_| DifyError::Unresolved(host.to_owned()))?
                .map_err(|_| DifyError::Unresolved(host.to_owned()))?
                .collect(),
        };
        check_addresses(base, &addrs)?;
        Ok(Self { base: base.clone(), addrs })
    }

    /// O cliente preso a este destino: sem proxy, sem redirecionamento, com os endereços fixados.
    fn client(&self, timeout: Option<Duration>) -> Result<Client, DifyError> {
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .referer(false)
            .connect_timeout(CONNECT_TIMEOUT)
            .resolve_to_addrs(self.base.host_str().unwrap_or_default(), &self.addrs);
        if let Some(timeout) = timeout {
            builder = builder.timeout(timeout);
        }
        builder.build().map_err(|e| DifyError::Transport(e.without_url().to_string()))
    }

    /// A URL de `path` (que começa com `/`) sob a raiz, com a consulta `query`.
    fn endpoint(&self, path: &str, query: &[(&str, String)]) -> Url {
        let mut url = self.base.clone();
        let full = format!("{}{path}", self.base.path().trim_end_matches('/'));
        url.set_path(&full);
        if query.is_empty() {
            url.set_query(None);
        } else {
            url.query_pairs_mut().clear().extend_pairs(query.iter().map(|(k, v)| (*k, v.as_str())));
        }
        url
    }
}

// ------------------------------------------------------------------ helpers

/// Tira o segredo de um texto que veio de fora (um Dify que repete o cabeçalho na mensagem de erro).
pub(crate) fn scrub(text: &str, secrets: &[&str]) -> String {
    let mut out = text.to_owned();
    for secret in secrets.iter().filter(|s| s.len() >= 4) {
        out = out.replace(*secret, "«oculto»");
    }
    out
}

/// Texto de fora para mostrar: sem caracteres de controle, numa linha, até [`MAX_MESSAGE`] caracteres.
pub(crate) fn clean(text: &str) -> String {
    let flat: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= MAX_MESSAGE {
        return flat;
    }
    let mut cut: String = flat.chars().take(MAX_MESSAGE - 1).collect();
    cut.push('…');
    cut
}

fn transport(error: reqwest::Error, timeout: Duration) -> DifyError {
    if error.is_timeout() {
        DifyError::Timeout(timeout.as_secs())
    } else if error.is_connect() {
        DifyError::Transport("não deu para conectar ao Dify (ele está de pé nesse endereço?)".into())
    } else {
        DifyError::Transport(error.without_url().to_string())
    }
}

async fn read_limited(response: &mut Response, max: usize) -> Result<Vec<u8>, DifyError> {
    crate::mcp_client::read_body(response, max).await.map_err(|e| match e {
        crate::mcp_client::BodyError::TooLarge => DifyError::TooLarge(max),
        crate::mcp_client::BodyError::Transport(e) => DifyError::Transport(e.to_string()),
    })
}

/// O erro de uma resposta fora de 2xx: o `code` e a `message` do JSON do Dify, quando há.
async fn status_error(mut response: Response, secrets: &[&str]) -> DifyError {
    let status = response.status().as_u16();
    if response.status().is_redirection() {
        return DifyError::Redirect(status);
    }
    let body = read_limited(&mut response, 64 << 10).await.unwrap_or_default();
    let json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let code = json["code"].as_str().map(|c| clean(&scrub(c, secrets)));
    let message = json["message"]
        .as_str()
        .or_else(|| json["error"].as_str())
        .map(|m| clean(&scrub(m, secrets)))
        .unwrap_or_default();
    DifyError::Api { status, code, message }
}

async fn json_body(mut response: Response, secrets: &[&str]) -> Result<Value, DifyError> {
    if !response.status().is_success() {
        return Err(status_error(response, secrets).await);
    }
    let body = read_limited(&mut response, MAX_JSON_BYTES).await?;
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&body).map_err(|_| DifyError::Protocol("a resposta não é JSON".into()))
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty()).map(clean)
}

// ------------------------------------------------------------------ Service API

/// O app, como `GET /v1/info` responde.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub(crate) struct AppInfo {
    pub name: String,
    pub description: Option<String>,
    /// `workflow`, `advanced-chat`, `chat`, `agent-chat` ou `completion`.
    pub mode: Option<String>,
    pub tags: Vec<String>,
    pub author: Option<String>,
}

/// Uma entrada do formulário do app (`user_input_form` de `GET /v1/parameters`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct AppInput {
    pub variable: String,
    pub label: Option<String>,
    /// O tipo do campo no Dify (`text-input`, `paragraph`, `select`, `number`, `file`...).
    pub kind: String,
    pub required: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_length: Option<u64>,
}

/// Um nó que começou durante a execução.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct NodeStep {
    pub node_id: String,
    pub node_type: Option<String>,
    pub title: Option<String>,
}

/// O que acontece durante a execução, para quem acompanha.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum RunEvent {
    /// A execução nasceu: o id dela e o do workflow publicado que roda (a versão do app).
    Started { run_id: Option<String>, workflow_id: Option<String> },
    Node(NodeStep),
    Ping,
}

/// O fim de uma execução que deu certo.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct RunOutcome {
    pub run_id: Option<String>,
    /// O id do workflow publicado que rodou: muda quando o app é republicado.
    pub workflow_id: Option<String>,
    pub status: String,
    pub outputs: Map<String, Value>,
    pub elapsed_secs: Option<f64>,
    pub total_tokens: Option<u64>,
    pub nodes: Vec<NodeStep>,
}

/// A Service API de um app, com a chave dele.
pub(crate) struct ServiceApi {
    target: Target,
    key: Secret,
}

impl fmt::Debug for ServiceApi {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ServiceApi").field("base", &self.target.base.as_str()).finish_non_exhaustive()
    }
}

impl ServiceApi {
    pub(crate) async fn new(base: &Url, key: Secret) -> Result<Self, DifyError> {
        Ok(Self { target: Target::resolve(base).await?, key })
    }

    fn secrets(&self) -> [&str; 1] {
        [self.key.expose()]
    }

    fn authorization(&self) -> String {
        format!("Bearer {}", self.key.expose())
    }

    async fn get(&self, path: &str) -> Result<Value, DifyError> {
        let http = self.target.client(Some(REQUEST_TIMEOUT))?;
        let response = http
            .get(self.target.endpoint(path, &[]))
            .header(AUTHORIZATION, self.authorization())
            .header(ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| transport(e, REQUEST_TIMEOUT))?;
        json_body(response, &self.secrets()).await
    }

    /// `GET /v1/info`: nome, descrição, modo e etiquetas do app.
    pub(crate) async fn info(&self) -> Result<AppInfo, DifyError> {
        let json = self.get("/v1/info").await?;
        Ok(AppInfo {
            name: text(&json["name"]).unwrap_or_default(),
            description: text(&json["description"]),
            mode: text(&json["mode"]),
            tags: json["tags"].as_array().map(|t| t.iter().filter_map(text).collect()).unwrap_or_default(),
            author: text(&json["author_name"]),
        })
    }

    /// `GET /v1/parameters`: as entradas do formulário do app.
    pub(crate) async fn parameters(&self) -> Result<Vec<AppInput>, DifyError> {
        Ok(parse_inputs(&self.get("/v1/parameters").await?))
    }

    /// `POST /v1/workflows/run` em streaming: lê os eventos até `workflow_finished` (ou `error`) dentro de
    /// `deadline`. `on_event` vê a execução nascer e cada nó que começa.
    pub(crate) async fn run(
        &self,
        inputs: &Map<String, Value>,
        deadline: Duration,
        mut on_event: impl FnMut(&RunEvent) + Send,
    ) -> Result<RunOutcome, DifyError> {
        let run = async {
            let http = self.target.client(None)?;
            let mut response = http
                .post(self.target.endpoint("/v1/workflows/run", &[]))
                .header(AUTHORIZATION, self.authorization())
                .header(ACCEPT, "text/event-stream")
                .json(&json!({ "inputs": inputs, "response_mode": "streaming", "user": USER }))
                .send()
                .await
                .map_err(|e| transport(e, deadline))?;
            if !response.status().is_success() {
                return Err(status_error(response, &self.secrets()).await);
            }
            let mut parser = SseParser::default();
            let mut state = RunState::default();
            let mut total = 0usize;
            while let Some(chunk) = response.chunk().await.map_err(|e| transport(e, deadline))? {
                total += chunk.len();
                if total > MAX_STREAM_BYTES {
                    return Err(DifyError::TooLarge(MAX_STREAM_BYTES));
                }
                for event in parser.push(&chunk)? {
                    if let Some(outcome) = state.apply(&event, &self.secrets(), &mut on_event)? {
                        return Ok(outcome);
                    }
                }
            }
            for event in parser.finish() {
                if let Some(outcome) = state.apply(&event, &self.secrets(), &mut on_event)? {
                    return Ok(outcome);
                }
            }
            Err(DifyError::Protocol("o Dify encerrou a resposta antes de workflow_finished".into()))
        };
        tokio::time::timeout(deadline, run).await.map_err(|_| DifyError::Timeout(deadline.as_secs()))?
    }
}

/// As entradas de `user_input_form`: cada item é `{<tipo>: {variable, label, required, options...}}`.
pub(crate) fn parse_inputs(parameters: &Value) -> Vec<AppInput> {
    let Some(form) = parameters["user_input_form"].as_array() else { return Vec::new() };
    form.iter()
        .filter_map(|item| {
            let (kind, field) = item.as_object()?.iter().next()?;
            Some(AppInput {
                variable: text(&field["variable"])?,
                label: text(&field["label"]),
                kind: clean(kind),
                required: field["required"].as_bool().unwrap_or(false),
                options: field["options"].as_array().map(|o| o.iter().filter_map(text).collect()).unwrap_or_default(),
                max_length: field["max_length"].as_u64(),
            })
        })
        .collect()
}

/// Um evento SSE: o campo `event` e o `data` (as linhas juntadas).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SseEvent {
    pub event: String,
    pub data: String,
}

/// Leitor incremental de SSE: recebe pedaços de bytes e devolve os eventos completos (linha em branco no fim).
#[derive(Debug, Default)]
pub(crate) struct SseParser {
    line: Vec<u8>,
    event: String,
    data: String,
    has_data: bool,
}

impl SseParser {
    pub(crate) fn push(&mut self, chunk: &[u8]) -> Result<Vec<SseEvent>, DifyError> {
        let mut out = Vec::new();
        for &byte in chunk {
            if byte != b'\n' {
                self.line.push(byte);
                if self.line.len() + self.data.len() > MAX_EVENT_BYTES {
                    return Err(DifyError::TooLarge(MAX_EVENT_BYTES));
                }
                continue;
            }
            let line = std::mem::take(&mut self.line);
            let line = String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(&line)).into_owned();
            self.line_done(&line, &mut out);
        }
        Ok(out)
    }

    /// O que sobrou quando o stream acaba sem a linha em branco final.
    pub(crate) fn finish(&mut self) -> Vec<SseEvent> {
        let mut out = Vec::new();
        if !self.line.is_empty() {
            let line = String::from_utf8_lossy(&std::mem::take(&mut self.line)).into_owned();
            self.line_done(line.trim_end_matches('\r'), &mut out);
        }
        self.line_done("", &mut out);
        out
    }

    fn line_done(&mut self, line: &str, out: &mut Vec<SseEvent>) {
        if line.is_empty() {
            if self.has_data || !self.event.is_empty() {
                out.push(SseEvent { event: std::mem::take(&mut self.event), data: std::mem::take(&mut self.data) });
            }
            self.has_data = false;
            return;
        }
        if line.starts_with(':') {
            return;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => self.event = value.to_owned(),
            "data" => {
                if self.has_data {
                    self.data.push('\n');
                }
                self.data.push_str(value);
                self.has_data = true;
            }
            _ => {}
        }
    }
}

/// O que a execução já contou.
#[derive(Debug, Default)]
struct RunState {
    run_id: Option<String>,
    workflow_id: Option<String>,
    nodes: Vec<NodeStep>,
}

impl RunState {
    /// Aplica um evento; `Some` quando a execução terminou bem.
    fn apply(&mut self, event: &SseEvent, secrets: &[&str], on_event: &mut impl FnMut(&RunEvent)) -> Result<Option<RunOutcome>, DifyError> {
        if event.event == "ping" || event.data.trim().is_empty() {
            on_event(&RunEvent::Ping);
            return Ok(None);
        }
        let json: Value = serde_json::from_str(&event.data).map_err(|_| DifyError::Protocol("um evento do stream não é JSON".into()))?;
        let kind = json["event"].as_str().unwrap_or(&event.event);
        let data = &json["data"];
        match kind {
            "ping" => on_event(&RunEvent::Ping),
            "workflow_started" => {
                self.run_id = text(&json["workflow_run_id"]).or_else(|| text(&data["id"]));
                self.workflow_id = text(&data["workflow_id"]);
                on_event(&RunEvent::Started { run_id: self.run_id.clone(), workflow_id: self.workflow_id.clone() });
            }
            "node_started" => {
                let node = NodeStep {
                    node_id: text(&data["node_id"]).unwrap_or_default(),
                    node_type: text(&data["node_type"]),
                    title: text(&data["title"]),
                };
                on_event(&RunEvent::Node(node.clone()));
                if self.nodes.len() < MAX_NODES {
                    self.nodes.push(node);
                }
            }
            "workflow_finished" => {
                let status = text(&data["status"]).unwrap_or_else(|| "succeeded".into());
                if status != "succeeded" {
                    let error = data["error"].as_str().map(|e| clean(&scrub(e, secrets))).filter(|e| !e.is_empty());
                    return Err(DifyError::Failed { status, error: error.unwrap_or_else(|| "sem detalhe".into()) });
                }
                return Ok(Some(RunOutcome {
                    run_id: self.run_id.take().or_else(|| text(&data["id"])).or_else(|| text(&json["workflow_run_id"])),
                    workflow_id: self.workflow_id.take().or_else(|| text(&data["workflow_id"])),
                    status,
                    outputs: data["outputs"].as_object().cloned().unwrap_or_default(),
                    elapsed_secs: data["elapsed_time"].as_f64(),
                    total_tokens: data["total_tokens"].as_u64(),
                    nodes: std::mem::take(&mut self.nodes),
                }));
            }
            "error" => {
                let status = json["status"].as_u64().unwrap_or(500) as u16;
                let code = json["code"].as_str().map(|c| clean(&scrub(c, secrets)));
                let message = json["message"].as_str().map(|m| clean(&scrub(m, secrets))).unwrap_or_default();
                return Err(DifyError::Api { status, code, message });
            }
            _ => {}
        }
        Ok(None)
    }
}

// ------------------------------------------------------------------ console

/// O login do console, lido do cofre. Só em memória.
pub(crate) struct ConsoleCredentials {
    pub email: Secret,
    pub password: Secret,
}

impl fmt::Debug for ConsoleCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ConsoleCredentials(<oculto>)")
    }
}

/// A sessão do console: os cookies (`access_token`, `refresh_token`, `csrf_token`) e, nas versões antigas do Dify, o
/// token de acesso que vai em `Authorization`. Só em memória; o `Debug` não mostra nada.
#[derive(Default, Clone)]
pub(crate) struct ConsoleSession {
    cookies: BTreeMap<String, String>,
    bearer: Option<String>,
}

impl fmt::Debug for ConsoleSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ConsoleSession(<oculto>)")
    }
}

impl ConsoleSession {
    fn cookie(&self, name: &str) -> Option<&str> {
        self.cookies.get(name).map(String::as_str)
    }

    /// Guarda os cookies da resposta (sem o prefixo `__Host-`); um vazio apaga.
    fn store(&mut self, headers: &HeaderMap) {
        for value in headers.get_all(SET_COOKIE) {
            let Ok(value) = value.to_str() else { continue };
            let pair = value.split(';').next().unwrap_or_default();
            let Some((name, val)) = pair.split_once('=') else { continue };
            let name = name.trim().trim_start_matches("__Host-").to_owned();
            let val = val.trim().trim_matches('"').to_owned();
            let expired = value.to_ascii_lowercase().contains("max-age=0");
            if val.is_empty() || expired {
                self.cookies.remove(&name);
            } else {
                self.cookies.insert(name, val);
            }
        }
    }

    fn header(&self) -> Option<String> {
        (!self.cookies.is_empty()).then(|| self.cookies.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("; "))
    }

    fn secrets(&self) -> Vec<&str> {
        self.cookies.values().map(String::as_str).chain(self.bearer.as_deref()).collect()
    }

    fn usable(&self) -> bool {
        self.bearer.is_some() || self.cookie("access_token").is_some()
    }
}

/// Um app como o console lista.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct ConsoleApp {
    pub id: String,
    pub name: String,
    pub mode: Option<String>,
    pub description: Option<String>,
    pub updated_at: Option<Value>,
}

/// Uma saída declarada no nó de fim do workflow publicado.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct AppOutput {
    pub variable: String,
    pub kind: Option<String>,
}

/// O workflow publicado de um app: a versão (o id do workflow) e as saídas.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Published {
    pub workflow_id: Option<String>,
    pub outputs: Vec<AppOutput>,
}

/// O resultado de `POST /console/api/apps/imports`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[allow(dead_code, reason = "a importação de DSL entra com a proposta (DI-5)")]
pub(crate) struct ImportOutcome {
    pub import_id: Option<String>,
    /// `completed`, `completed-with-warnings`, `pending` ou `failed`.
    pub status: String,
    pub app_id: Option<String>,
    /// A importação esperou confirmação (versão de DSL diferente) e foi confirmada.
    pub confirmed: bool,
}

/// Recusas do console que quem chama trata à parte.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LoginRefusal {
    /// E-mail ou senha errados.
    Rejected,
    /// O Dify bloqueou novas tentativas.
    Throttled,
}

/// O console do Dify, com a sessão de um login. Guarda o login em memória para entrar de novo quando a sessão vence.
pub(crate) struct Console {
    target: Target,
    credentials: ConsoleCredentials,
    session: ConsoleSession,
    /// Entrar de novo falhou: quem guarda o console abre outro (e passa pela trava de login recusado).
    broken: bool,
}

/// Confere se a raiz responde (qualquer resposta HTTP vale), com a regra de endereço.
pub(crate) async fn probe(base: &Url) -> Result<(), DifyError> {
    let target = Target::resolve(base).await?;
    let http = target.client(Some(REQUEST_TIMEOUT))?;
    http.get(target.endpoint("/", &[])).send().await.map_err(|e| transport(e, REQUEST_TIMEOUT))?;
    Ok(())
}

impl fmt::Debug for Console {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Console").field("base", &self.target.base.as_str()).finish_non_exhaustive()
    }
}

impl Console {
    /// `POST /console/api/login`, com a senha em Base64 (o que o console espera desde as versões recentes).
    pub(crate) async fn login(base: &Url, credentials: ConsoleCredentials) -> Result<Self, DifyError> {
        let target = Target::resolve(base).await?;
        let session = Self::sign_in(&target, &credentials).await?;
        Ok(Self { target, credentials, session, broken: false })
    }

    /// Entrar de novo falhou: a sessão não serve mais.
    pub(crate) fn broken(&self) -> bool {
        self.broken
    }

    async fn sign_in(target: &Target, credentials: &ConsoleCredentials) -> Result<ConsoleSession, DifyError> {
        let http = target.client(Some(REQUEST_TIMEOUT))?;
        let secrets = [credentials.email.expose(), credentials.password.expose()];
        let body = json!({
            "email": credentials.email.expose(),
            "password": base64(credentials.password.expose().as_bytes()),
            "remember_me": true,
        });
        let response = http
            .post(target.endpoint("/console/api/login", &[]))
            .header(ACCEPT, "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| transport(e, REQUEST_TIMEOUT))?;
        let status = response.status().as_u16();
        if !response.status().is_success() {
            return Err(match status {
                400 | 401 => DifyError::Login(LoginRefusal::Rejected),
                429 => DifyError::Login(LoginRefusal::Throttled),
                _ => status_error(response, &secrets).await,
            });
        }
        let mut session = ConsoleSession::default();
        session.store(response.headers());
        let json = json_body(response, &secrets).await.unwrap_or(Value::Null);
        // Versões antigas devolvem o token no corpo em vez de cookie.
        if !session.usable() {
            session.bearer = json["data"]["access_token"].as_str().filter(|t| !t.is_empty()).map(str::to_owned);
        }
        if !session.usable() {
            return Err(DifyError::Console("o console do Dify não devolveu uma sessão".into()));
        }
        Ok(session)
    }

    /// Um pedido ao console com a sessão. Sessão vencida (`401`): entra de novo uma vez e repete.
    async fn request(&mut self, method: Method, path: &str, query: &[(&str, String)], body: Option<&Value>) -> Result<(u16, Value), DifyError> {
        match self.send(method.clone(), path, query, body).await {
            Err(DifyError::ConsoleExpired) => {
                match Self::sign_in(&self.target, &self.credentials).await {
                    Ok(session) => self.session = session,
                    Err(error) => {
                        self.broken = true;
                        return Err(error);
                    }
                }
                match self.send(method, path, query, body).await {
                    Err(DifyError::ConsoleExpired) => {
                        self.broken = true;
                        Err(DifyError::Console("o console do Dify recusou a sessão logo depois do login".into()))
                    }
                    other => other,
                }
            }
            other => other,
        }
    }

    async fn send(&mut self, method: Method, path: &str, query: &[(&str, String)], body: Option<&Value>) -> Result<(u16, Value), DifyError> {
        let http = self.target.client(Some(REQUEST_TIMEOUT))?;
        let mut req = http.request(method, self.target.endpoint(&format!("/console/api{path}"), query)).header(ACCEPT, "application/json");
        if let Some(cookie) = self.session.header() {
            req = req.header(COOKIE, cookie);
        }
        if let Some(csrf) = self.session.cookie("csrf_token") {
            req = req.header("X-CSRF-Token", csrf);
        }
        if let Some(bearer) = &self.session.bearer {
            req = req.header(AUTHORIZATION, format!("Bearer {bearer}"));
        }
        if let Some(body) = body {
            req = req.header(CONTENT_TYPE, "application/json").body(body.to_string());
        }
        let response = req.send().await.map_err(|e| transport(e, REQUEST_TIMEOUT))?;
        self.session.store(response.headers());
        let status = response.status().as_u16();
        if status == 401 {
            return Err(DifyError::ConsoleExpired);
        }
        let secrets = self.session.secrets();
        if !response.status().is_success() {
            return Err(status_error(response, &secrets).await);
        }
        Ok((status, json_body(response, &secrets).await?))
    }

    /// `GET /console/api/apps`, página a página.
    pub(crate) async fn apps(&mut self) -> Result<Vec<ConsoleApp>, DifyError> {
        let mut all = Vec::new();
        for page in 1..=MAX_PAGES {
            let query = [("page", page.to_string()), ("limit", PAGE_SIZE.to_string())];
            let (_, json) = self.request(Method::GET, "/apps", &query, None).await?;
            let items = json["data"].as_array().ok_or_else(|| DifyError::Protocol("a lista de apps do console não veio".into()))?;
            all.extend(items.iter().filter_map(console_app));
            let more = json["has_more"].as_bool().unwrap_or(items.len() == PAGE_SIZE);
            if !more {
                return Ok(all);
            }
        }
        Ok(all)
    }

    /// `GET /console/api/apps/{id}`.
    pub(crate) async fn app(&mut self, id: &str) -> Result<ConsoleApp, DifyError> {
        let (_, json) = self.request(Method::GET, &format!("/apps/{id}"), &[], None).await?;
        console_app(&json).ok_or_else(|| DifyError::Protocol("o detalhe do app não veio".into()))
    }

    /// `GET /console/api/apps/{id}/workflows/publish`: a versão publicada e as saídas do nó de fim. `None` quando o
    /// app não tem workflow publicado (ou não é de workflow).
    pub(crate) async fn published(&mut self, id: &str) -> Result<Option<Published>, DifyError> {
        let json = match self.request(Method::GET, &format!("/apps/{id}/workflows/publish"), &[], None).await {
            Ok((_, json)) => json,
            Err(DifyError::Api { status: 400 | 404, .. }) => return Ok(None),
            Err(e) => return Err(e),
        };
        if json.is_null() {
            return Ok(None);
        }
        Ok(Some(Published { workflow_id: text(&json["id"]), outputs: graph_outputs(&json["graph"]) }))
    }

    /// `POST /console/api/apps/imports` com o texto do DSL. Se o Dify pedir confirmação (`pending`: versão de DSL
    /// diferente), confirma uma vez em `/apps/imports/{id}/confirm`.
    #[allow(dead_code, reason = "a importação de DSL entra com a proposta (DI-5)")]
    pub(crate) async fn import(&mut self, dsl: &str, name: Option<&str>) -> Result<ImportOutcome, DifyError> {
        let mut body = json!({ "mode": "yaml-content", "yaml_content": dsl });
        if let Some(name) = name {
            body["name"] = name.into();
        }
        let (status, json) = self.request(Method::POST, "/apps/imports", &[], Some(&body)).await?;
        let mut outcome = import_outcome(&json);
        if status == 202 || outcome.status == "pending" {
            let id = outcome.import_id.clone().ok_or_else(|| DifyError::Protocol("a importação pendente veio sem id".into()))?;
            let (_, json) = self.request(Method::POST, &format!("/apps/imports/{id}/confirm"), &[], Some(&json!({}))).await?;
            outcome = ImportOutcome { confirmed: true, ..import_outcome(&json) };
            outcome.import_id.get_or_insert(id);
        }
        if outcome.status == "failed" {
            return Err(DifyError::Console(format!(
                "o Dify recusou a importação: {}",
                json["error"].as_str().map(clean).unwrap_or_else(|| "sem detalhe".into())
            )));
        }
        Ok(outcome)
    }

    /// `POST /console/api/apps/{id}/api-keys`: cria uma chave da Service API e devolve o valor, que só existe aqui e em
    /// quem chama (que o guarda no cofre).
    pub(crate) async fn create_api_key(&mut self, app: &str) -> Result<Secret, DifyError> {
        let (_, json) = match self.request(Method::POST, &format!("/apps/{app}/api-keys"), &[], Some(&json!({}))).await {
            Err(DifyError::Api { status: 400, code, message }) if is_key_limit(code.as_deref(), &message) => {
                return Err(DifyError::Console("o app já tem o máximo de chaves; apague uma no Dify e tente de novo".into()));
            }
            other => other?,
        };
        let token = json["token"].as_str().or_else(|| json["data"]["token"].as_str()).map(str::trim).filter(|t| !t.is_empty());
        token.map(Secret::new).ok_or_else(|| DifyError::Protocol("o console não devolveu a chave criada".into()))
    }
}

fn console_app(json: &Value) -> Option<ConsoleApp> {
    Some(ConsoleApp {
        id: text(&json["id"])?,
        name: text(&json["name"]).unwrap_or_default(),
        mode: text(&json["mode"]),
        description: text(&json["description"]),
        updated_at: json.get("updated_at").filter(|v| !v.is_null()).cloned(),
    })
}

#[allow(dead_code, reason = "a importação de DSL entra com a proposta (DI-5)")]
fn import_outcome(json: &Value) -> ImportOutcome {
    ImportOutcome {
        import_id: text(&json["id"]),
        status: text(&json["status"]).unwrap_or_else(|| "completed".into()),
        app_id: text(&json["app_id"]),
        confirmed: false,
    }
}

fn is_key_limit(code: Option<&str>, message: &str) -> bool {
    let all = format!("{} {}", code.unwrap_or_default(), message).to_ascii_lowercase();
    all.contains("max_keys_exceeded") || (all.contains("maximum") && all.contains("keys"))
}

/// As saídas dos nós `end` de um grafo de workflow.
pub(crate) fn graph_outputs(graph: &Value) -> Vec<AppOutput> {
    let Some(nodes) = graph["nodes"].as_array() else { return Vec::new() };
    nodes
        .iter()
        .filter(|n| n["data"]["type"] == "end")
        .flat_map(|n| n["data"]["outputs"].as_array().cloned().unwrap_or_default())
        .filter_map(|o| Some(AppOutput { variable: text(&o["variable"])?, kind: text(&o["value_type"]) }))
        .collect()
}

/// Base64 padrão (com `=`), para a senha do login do console.
pub(crate) fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dify_endereco_local_ou_privado() {
        for ok in ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.10", "100.100.1.1", "::1", "fd00::1", "::ffff:192.168.0.1"] {
            assert!(local_or_private(ok.parse().unwrap()), "{ok}");
        }
        for public in ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:4860::8888", "::ffff:8.8.8.8", "169.254.169.254"] {
            assert!(!local_or_private(public.parse().unwrap()), "{public}");
        }
    }

    #[test]
    fn dify_url_publica_em_http_recusada_e_https_aceita() {
        let public = [SocketAddr::from(([8, 8, 8, 8], 80))];
        let private = [SocketAddr::from(([192, 168, 0, 5], 80))];
        let http = Url::parse("http://dify.exemplo.com").unwrap();
        let https = Url::parse("https://dify.exemplo.com").unwrap();
        assert!(matches!(check_addresses(&http, &public), Err(DifyError::PublicHttp(h)) if h == "dify.exemplo.com"));
        assert!(check_addresses(&http, &private).is_ok());
        assert!(check_addresses(&https, &public).is_ok());
        // Um endereço público no meio já recusa o http.
        assert!(check_addresses(&http, &[private[0], public[0]]).is_err());
        assert!(check_addresses(&https, &[SocketAddr::from(([0, 0, 0, 0], 443))]).is_err());
        assert!(matches!(check_addresses(&http, &[]), Err(DifyError::Unresolved(_))));
    }

    #[tokio::test]
    async fn dify_ip_publico_em_http_recusado_sem_conectar() {
        let base = Url::parse("http://8.8.8.8:5001").unwrap();
        let error = ServiceApi::new(&base, Secret::new("app-chave-de-teste")).await.unwrap_err();
        assert!(matches!(error, DifyError::PublicHttp(_)), "{error}");
        assert!(error.to_string().contains("https://"), "{error}");
    }

    #[test]
    fn dify_sse_junta_pedacos_e_linhas() {
        let mut parser = SseParser::default();
        let stream = "event: ping\n\ndata: {\"event\":\"node_started\",\r\ndata: \"data\":{}}\r\n\r\n: comentário\n\ndata: {\"a\":1}";
        let mut events = Vec::new();
        for piece in stream.as_bytes().chunks(5) {
            events.extend(parser.push(piece).unwrap());
        }
        events.extend(parser.finish());
        assert_eq!(events.len(), 3, "{events:?}");
        assert_eq!(events[0].event, "ping");
        assert_eq!(events[1].data, "{\"event\":\"node_started\",\n\"data\":{}}");
        assert_eq!(events[2].data, "{\"a\":1}");
    }

    #[test]
    fn dify_entradas_do_formulario() {
        let params = json!({ "user_input_form": [
            { "text-input": { "variable": "tema", "label": "Tema", "required": true, "max_length": 48 } },
            { "select": { "variable": "tom", "label": "Tom", "options": ["sério", "leve"] } },
            { "paragraph": { "label": "sem variável" } },
        ] });
        let inputs = parse_inputs(&params);
        assert_eq!(inputs.len(), 2);
        assert_eq!((inputs[0].variable.as_str(), inputs[0].required, inputs[0].max_length), ("tema", true, Some(48)));
        assert_eq!(inputs[1].options, ["sério", "leve"]);
    }

    #[test]
    fn dify_base64_e_limpeza() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64("senha!ç".as_bytes()), "c2VuaGEhw6c=");
        assert_eq!(scrub("chave app-123456 inválida", &["app-123456"]), "chave «oculto» inválida");
        assert_eq!(clean("a\nb\u{7}c"), "a b c");
        assert_eq!(clean(&"x".repeat(400)).chars().count(), MAX_MESSAGE);
    }

    #[test]
    fn dify_saidas_do_no_de_fim() {
        let graph = json!({ "nodes": [
            { "data": { "type": "start" } },
            { "data": { "type": "end", "outputs": [{ "variable": "texto", "value_type": "string" }, { "nada": 1 }] } },
        ] });
        assert_eq!(graph_outputs(&graph), [AppOutput { variable: "texto".into(), kind: Some("string".into()) }]);
    }
}
