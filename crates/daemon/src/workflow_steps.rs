//! Os passos de workflow que rodam no daemon (a porta `av_core::manager::WorkflowSteps`): o `dify` (ADR 0056), que
//! fala com o Dify, e os passos `http` e `command` (WF-9), que precisam de rede, de processo e do cofre. O core não
//! tem rede; ele monta o pedido (`av_core::workflows::call` no `http` e no `command`) e espera o fim por
//! `Manager::workflow_step_finished`.
//!
//! # Regras
//!
//! - **`start` não bloqueia e não chama o `Manager` na mesma pilha** (o core está com a trava da execução na mão): a
//!   chamada vira uma task no runtime, e o fim volta por `spawn_blocking`.
//! - Cada chamada fica guardada pela execução; `cancel` (a execução acabou) aborta as que ainda rodam (o processo do
//!   `command` abortado é encerrado), e o fim que chegasse depois o core ignora de todo jeito.
//! - Sem runtime (quem monta o `Manager` fora do tokio), o passo falha dizendo isso, numa thread à parte.
//! - **Segredo só onde vai** (`http` e `command`). `{{ secrets.<nome> }}` chega como marca (`SecretText`) e é
//!   trocado pelo valor do cofre ([`crate::vault`]) só aqui, na hora da chamada: no cabeçalho do pedido HTTP (marcado sensível) ou no ambiente do
//!   processo. O valor nunca vai para log, argv, URL, mensagem de erro ou banco, e **a resposta volta sem ele**: toda
//!   ocorrência do valor (também na forma escapada do JSON) na resposta, nos cabeçalhos, no stdout, no stderr e nas
//!   mensagens vira `[segredo oculto: <nome>]`; uma saída cortada no teto perde também o começo de um valor que tenha
//!   ficado no fim. O log diz só o método e o host, ou o programa, e o fim.
//! - **`http`:** o host da URL montada precisa ser o host literal do YAML. O nome é resolvido aqui e a conexão usa
//!   exatamente esses endereços (sem nova consulta e sem proxy). Sem `allow_private`, todos precisam ser públicos (a
//!   mesma regra do `remote_image`); `http://` sem TLS só para endereço local, com `allow_private`. Redirecionamento
//!   só para o mesmo esquema, host e porta (até [`MAX_HOPS`]); para outro host, o passo falha. Prazo da chamada
//!   inteira e teto da resposta (o que passa é erro, não corte).
//! - **`command`:** argv literal, sem shell, por `av_core::process::spawn` (árvore própria, encerrada no prazo), na
//!   pasta que o core mandou (projeto ou worktree), sem entrada. O ambiente herdado do daemon perde as variáveis
//!   `AV_*` (o token, o cofre sem chaveiro) e as que parecem segredo (`process::jail_secret_env`); só então entram as
//!   do passo. stdout e stderr têm teto cada um: o que passa é lido e descartado, e a saída diz que cortou.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use av_core::Manager;
use av_core::manager::{ExternalRequest, ExternalResult, ExternalStep, WorkflowSteps};
use av_core::workflows::SecretText;
use av_core::workflows::call::{CommandCall, CommandReply, HttpCall, HttpReply};
use reqwest::header::{CONTENT_TYPE, HeaderName, HeaderValue, LOCATION};
use reqwest::{Client, Method, Url, redirect::Policy};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::task::AbortHandle;
use uuid::Uuid;

use crate::dify::Dify;
use crate::dify::run::run_step;
use crate::vault::{Secret, Vault};

/// Redirecionamentos seguidos no mesmo host (passo `http`).
const MAX_HOPS: usize = 5;
/// Cabeçalhos da resposta guardados (os outros ficam de fora).
const MAX_HEADERS: usize = 100;
/// Quanto o encerramento do `command` espera depois do aviso.
const STOP_GRACE: Duration = Duration::from_secs(2);

/// As chamadas em curso, por execução (cada uma com um número, para tirar a certa da lista).
type Running = Mutex<HashMap<Uuid, Vec<(u64, AbortHandle)>>>;

/// Os passos externos do daemon.
pub(crate) struct DaemonSteps {
    manager: Manager,
    dify: Arc<Dify>,
    /// O cofre, de onde saem os segredos do `http` e do `command`.
    vault: Arc<Vault>,
    runtime: Option<tokio::runtime::Handle>,
    /// As chamadas em curso de cada execução.
    running: Arc<Running>,
    next: std::sync::atomic::AtomicU64,
}

impl DaemonSteps {
    pub(crate) fn new(manager: Manager, dify: Arc<Dify>, vault: Arc<Vault>) -> Self {
        Self {
            manager,
            dify,
            vault,
            runtime: tokio::runtime::Handle::try_current().ok(),
            running: Arc::default(),
            next: std::sync::atomic::AtomicU64::new(0),
        }
    }
}

impl WorkflowSteps for DaemonSteps {
    fn start(&self, step: ExternalStep) {
        let ExternalStep { run, step: key, round, request } = step;
        let manager = self.manager.clone();
        let Some(runtime) = tokio::runtime::Handle::try_current().ok().or_else(|| self.runtime.clone()) else {
            std::thread::spawn(move || {
                let why = "o daemon não tem runtime para rodar o passo".to_owned();
                manager.workflow_step_finished(run, &key, round, ExternalResult::Failed(why));
            });
            return;
        };
        let dify = self.dify.clone();
        let vault = self.vault.clone();
        let running = self.running.clone();
        let id = self.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        // Segura a lista até guardar o handle: a task não se tira dela antes de estar nela.
        let mut slots = self.running.lock().unwrap();
        let task = runtime.spawn(async move {
            let result = match &request {
                ExternalRequest::Dify { app, inputs, timeout_secs } => {
                    run_step(&dify, app, inputs, Duration::from_secs(*timeout_secs)).await
                }
                ExternalRequest::Http(call) => http(&vault, call.clone()).await.map_or_else(ExternalResult::Failed, ExternalResult::Http),
                ExternalRequest::Command(call) => {
                    command(&vault, call.clone()).await.map_or_else(ExternalResult::Failed, ExternalResult::Command)
                }
            };
            forget(&running, run, id);
            let _ = tokio::task::spawn_blocking(move || manager.workflow_step_finished(run, &key, round, result)).await;
        });
        slots.entry(run).or_default().push((id, task.abort_handle()));
    }

    fn cancel(&self, run: Uuid) {
        let stopped = self.running.lock().unwrap().remove(&run).unwrap_or_default();
        for (_, handle) in stopped {
            handle.abort();
        }
    }
}

fn forget(running: &Running, run: Uuid, id: u64) {
    let mut slots = running.lock().unwrap();
    if let Some(list) = slots.get_mut(&run) {
        list.retain(|(other, _)| *other != id);
        if list.is_empty() {
            slots.remove(&run);
        }
    }
}

/// Os segredos de uma chamada, já lidos do cofre: só existem até ela acabar.
struct Revealed {
    secrets: Vec<(String, Secret)>,
}

impl Revealed {
    /// Lê do cofre cada nome citado (o chaveiro bloqueia: `spawn_blocking`).
    async fn read<'a>(vault: &Arc<Vault>, texts: impl Iterator<Item = &'a SecretText>) -> Result<Revealed, String> {
        let mut names: Vec<String> = Vec::new();
        for text in texts {
            for name in text.secrets() {
                if !names.iter().any(|n| n == name) {
                    names.push(name.to_owned());
                }
            }
        }
        let mut secrets = Vec::with_capacity(names.len());
        for name in names {
            let (vault, key) = (vault.clone(), name.clone());
            let secret = tokio::task::spawn_blocking(move || vault.get(&key))
                .await
                .map_err(|_| "a leitura do cofre parou no meio".to_owned())?
                .map_err(|e| format!("o segredo `{name}` do passo: {e}"))?;
            secrets.push((name, secret));
        }
        Ok(Revealed { secrets })
    }

    /// O texto com os valores (para o cabeçalho ou a variável; quem chama não loga).
    fn text(&self, text: &SecretText) -> String {
        text.reveal(|name| {
            self.secrets.iter().find(|(n, _)| n == name).map(|(_, s)| s.expose().to_owned()).ok_or(())
        })
        .unwrap_or_default()
    }

    /// Troca cada valor (cru e na forma escapada do JSON) pela marca com o nome.
    fn redact(&self, text: &str) -> String {
        let mut out = text.to_owned();
        for (name, secret) in &self.secrets {
            let value = secret.expose();
            if value.is_empty() {
                continue;
            }
            let mark = format!("[segredo oculto: {name}]");
            out = out.replace(value, &mark);
            let escaped = serde_json::Value::String(value.to_owned()).to_string();
            let escaped = &escaped[1..escaped.len() - 1];
            if escaped != value {
                out = out.replace(escaped, &mark);
            }
        }
        out
    }

    /// Como [`Revealed::redact`], para um texto cortado no teto: tira também o começo de um valor que ficou no fim.
    fn redact_cut(&self, text: &str) -> String {
        let mut out = self.redact(text);
        for (_, secret) in &self.secrets {
            let value = secret.expose();
            if let Some(k) = (1..value.len()).rev().filter(|k| value.is_char_boundary(*k)).find(|k| out.ends_with(&value[..*k])) {
                out.truncate(out.len() - k);
            }
        }
        out
    }
}

// --------------------------------------------------------------------------------------------------------- http

async fn http(vault: &Arc<Vault>, call: HttpCall) -> Result<HttpReply, String> {
    let secrets = Revealed::read(vault, call.headers.iter().map(|(_, v)| v)).await?;
    let host = call.host.clone();
    let result = match tokio::time::timeout(call.timeout, send(&call, &secrets)).await {
        Ok(result) => result,
        Err(_) => Err(format!("a chamada a {host} passou do prazo de {} s", call.timeout.as_secs())),
    };
    match &result {
        Ok(reply) => tracing::info!(method = %call.method, host = %host, status = reply.status, "chamada http do workflow terminou"),
        Err(_) => tracing::info!(method = %call.method, host = %host, "chamada http do workflow falhou"),
    }
    result.map_err(|e| secrets.redact(&e))
}

/// A URL que a chamada aceita: `http`/`https`, sem usuário, com o host literal do YAML.
fn check_url(raw: &str, call: &HttpCall) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "a URL montada não é válida".to_owned())?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return Err("a URL precisa ser http ou https, sem usuário".into());
    }
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
    if !host.eq_ignore_ascii_case(call.host.trim_matches(['[', ']'])) {
        return Err(format!("a URL montada aponta para `{host}`, não para o host escrito no workflow (`{}`)", call.host));
    }
    if url.scheme() == "http" && !call.allow_private {
        return Err("`http://` sem TLS só vale com `allow_private: true`, para endereço local".into());
    }
    Ok(url)
}

/// Os endereços do host, conferidos: públicos (ou, com `allow_private`, quaisquer); `http://` só local.
async fn addresses(url: &Url, allow_private: bool) -> Result<Vec<SocketAddr>, String> {
    let host = url.host_str().unwrap_or_default();
    let port = url.port_or_known_default().unwrap_or(443);
    let found: Vec<SocketAddr> = match host.trim_matches(['[', ']']).parse::<IpAddr>() {
        Ok(ip) => vec![SocketAddr::new(ip, port)],
        Err(_) => tokio::net::lookup_host((host, port)).await.map_err(|_| format!("{host} não foi encontrado"))?.collect(),
    };
    if found.is_empty() {
        return Err(format!("{host} não foi encontrado"));
    }
    let public = |a: &SocketAddr| crate::remote_image::public(a.ip());
    if url.scheme() == "http" && found.iter().any(public) {
        return Err(format!("{host} é um endereço público: use https"));
    }
    if !allow_private && !found.iter().all(public) {
        return Err(format!("{host} não é um endereço público; para a rede local, use `allow_private: true`"));
    }
    Ok(found)
}

/// O pedido, com os redirecionamentos no mesmo host.
async fn send(call: &HttpCall, secrets: &Revealed) -> Result<HttpReply, String> {
    let mut url = check_url(&call.url, call)?;
    let addrs = addresses(&url, call.allow_private).await?;
    let client = Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .referer(false)
        .resolve_to_addrs(url.host_str().unwrap_or_default(), &addrs)
        .build()
        .map_err(|e| format!("não deu para preparar a chamada: {}", e.without_url()))?;
    let mut headers = reqwest::header::HeaderMap::new();
    for (name, value) in &call.headers {
        let header = HeaderName::from_bytes(name.as_bytes()).map_err(|_| format!("nome de cabeçalho inválido `{name}`"))?;
        let mut text = HeaderValue::from_str(&secrets.text(value)).map_err(|_| format!("o cabeçalho `{name}` tem caractere inválido"))?;
        text.set_sensitive(!value.secrets().is_empty());
        headers.append(header, text);
    }
    if call.json && !headers.contains_key(CONTENT_TYPE) {
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    let mut method = Method::from_bytes(call.method.as_bytes()).map_err(|_| format!("método inválido `{}`", call.method))?;
    let mut body = call.body.clone();
    for _ in 0..=MAX_HOPS {
        let mut request = client.request(method.clone(), url.clone()).headers(headers.clone());
        if let Some(body) = &body {
            request = request.body(body.clone());
        }
        let mut response = request.send().await.map_err(|e| format!("a chamada a {} falhou: {}", call.host, e.without_url()))?;
        let status = response.status();
        if status.is_redirection()
            && let Some(location) = response.headers().get(LOCATION)
        {
            let next = location.to_str().ok().and_then(|l| url.join(l).ok()).ok_or("redirecionamento com destino inválido")?;
            let same = next.scheme() == url.scheme()
                && next.host_str() == url.host_str()
                && next.port_or_known_default() == url.port_or_known_default();
            if !same {
                return Err(format!(
                    "a resposta redireciona para outro host ({}); o passo não segue",
                    next.host_str().unwrap_or("sem host")
                ));
            }
            // 303, e 301/302 depois de um POST, viram GET sem corpo, como nos navegadores.
            if status.as_u16() == 303 || (matches!(status.as_u16(), 301 | 302) && method == Method::POST) {
                method = Method::GET;
                body = None;
            }
            url = next;
            continue;
        }
        let mut reply_headers = BTreeMap::new();
        for (name, value) in response.headers().iter().take(MAX_HEADERS) {
            let value = secrets.redact(&String::from_utf8_lossy(value.as_bytes()));
            reply_headers
                .entry(name.as_str().to_owned())
                .and_modify(|v: &mut String| {
                    v.push_str(", ");
                    v.push_str(&value);
                })
                .or_insert(value);
        }
        let bytes = crate::mcp_client::read_body(&mut response, call.max_response).await.map_err(|e| match e {
            crate::mcp_client::BodyError::TooLarge => format!("a resposta passa de {} bytes (`max_response`)", call.max_response),
            crate::mcp_client::BodyError::Transport(e) => format!("falha ao ler a resposta: {e}"),
        })?;
        let body = secrets.redact(&String::from_utf8_lossy(&bytes));
        return Ok(HttpReply { status: status.as_u16(), headers: reply_headers, body });
    }
    Err(format!("redirecionamentos demais (mais de {MAX_HOPS})"))
}

// ------------------------------------------------------------------------------------------------------ command

async fn command(vault: &Arc<Vault>, call: CommandCall) -> Result<CommandReply, String> {
    let secrets = Revealed::read(vault, call.env.iter().map(|(_, v)| v)).await?;
    let (mut built, program) = build_command(&call, &secrets, std::env::vars_os().map(|(name, _)| name));
    let mut child = av_core::process::spawn(&mut built).map_err(|e| {
        secrets.redact(&format!("não deu para rodar {}: {}", call.program, av_core::process::spawn_error(&program, &e)))
    })?;
    let stdout = child.stdout.take().expect("stdout com pipe");
    let stderr = child.stderr.take().expect("stderr com pipe");
    let max = call.max_output;
    let work = async {
        let ((out, out_cut), (err, err_cut)) = tokio::join!(read_capped(stdout, max), read_capped(stderr, max));
        let status = child.wait().await.map_err(|e| format!("falha ao esperar {}: {e}", call.program))?;
        Ok::<_, String>((status, out, out_cut, err, err_cut))
    };
    let Ok(done) = tokio::time::timeout(call.timeout, work).await else {
        child.terminate(STOP_GRACE).await;
        tracing::info!(program = %call.program, "comando do workflow passou do prazo");
        return Err(format!("o comando {} passou do prazo de {} s", call.program, call.timeout.as_secs()));
    };
    let (status, out, out_cut, err, err_cut) = done.map_err(|e| secrets.redact(&e))?;
    tracing::info!(program = %call.program, code = ?status.code(), "comando do workflow terminou");
    let text = |bytes: &[u8], cut: bool| {
        let text = String::from_utf8_lossy(bytes);
        if cut {
            format!("{}\n[saída cortada em {max} bytes]", secrets.redact_cut(&text))
        } else {
            secrets.redact(&text)
        }
    };
    Ok(CommandReply { exit_code: status.code(), stdout: text(&out, out_cut), stderr: text(&err, err_cut) })
}

/// Se a variável herdada do daemon fica de fora do comando: as `AV_*` e as que parecem segredo.
fn hidden_env(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.strip_prefix("AV").is_some_and(|rest| rest.starts_with('_')) || av_core::process::jail_secret_env(name)
}

/// O processo do passo (sem abrir): o programa (procurado com o `PATHEXT` no Windows; um caminho relativo vale a
/// partir da pasta do passo), os argumentos como vieram, sem shell, e o ambiente limpo mais o do passo.
fn build_command(call: &CommandCall, secrets: &Revealed, inherited: impl Iterator<Item = OsString>) -> (tokio::process::Command, PathBuf) {
    let raw = Path::new(&call.program);
    let raw = if raw.is_relative() && raw.components().count() > 1 { call.cwd.join(raw) } else { raw.to_path_buf() };
    let program = av_core::process::resolve_program(&raw, &call.cwd);
    let mut command = tokio::process::Command::new(&program);
    command
        .args(&call.args)
        .current_dir(&call.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for name in inherited {
        if name.to_str().is_none_or(hidden_env) {
            command.env_remove(name);
        }
    }
    for (name, value) in &call.env {
        command.env(name, secrets.text(value));
    }
    (command, program)
}

/// Lê até `max` bytes e descarta o resto (o processo não trava com o pipe cheio). Diz se cortou.
async fn read_capped(mut reader: impl AsyncRead + Unpin, max: usize) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    let mut cut = false;
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let room = max.saturating_sub(out.len());
                cut |= n > room;
                out.extend_from_slice(&buf[..n.min(room)]);
            }
        }
    }
    (out, cut)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use av_core::manager::{WorkflowOrigin, WorkflowRequest, WorkflowStart};
    use av_core::workflows::{WorkflowRunStatus, WorkflowStepStatus};
    use av_core::{Manager, Store};

    use super::*;
    use crate::dify::fake;

    struct Scene {
        _dir: tempfile::TempDir,
        manager: Manager,
        project: Uuid,
        server: fake::FakeDify,
    }

    async fn scene(workflow: &str) -> Scene {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        let global = dir.path().join("global");
        std::fs::create_dir_all(&global).unwrap();
        std::fs::write(global.join("resumir.yaml"), format!("version: 3\nname: resumir\n{workflow}")).unwrap();
        manager.set_workflows_dir(global);
        let folder = dir.path().join("projeto");
        std::fs::create_dir_all(&folder).unwrap();
        let project = manager.add_project(folder.to_str().unwrap(), Some("projeto".into())).unwrap().id;
        let server = fake::start().await;
        let dify = fake::dify_on(manager.clone(), &fake::config(&server.url), fake::secrets(), None);
        let vault = Arc::new(Vault::new(Arc::new(crate::vault::fake::FakeSecrets::default()), Arc::new(|_: &str| None)));
        manager.set_workflow_steps(Arc::new(DaemonSteps::new(manager.clone(), dify, vault)));
        Scene { _dir: dir, manager, project, server }
    }

    async fn run(s: &Scene, inputs: &[(&str, &str)]) -> av_core::manager::WorkflowRunDetail {
        let inputs: HashMap<String, String> = inputs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let request = WorkflowRequest { project: s.project, name: "resumir".into(), inputs, origin: WorkflowOrigin::User };
        let manager = s.manager.clone();
        let start = tokio::task::spawn_blocking(move || manager.run_workflow(request)).await.unwrap().unwrap();
        let WorkflowStart::Started { run } = start else { panic!("não começou: {start:?}") };
        let (_, detail) = s.manager.wait_workflow_run(run.id, Duration::from_secs(20)).await.unwrap();
        detail
    }

    const WORKFLOW: &str = "inputs:\n  - {id: texto, required: true}\nsteps:\n  - id: resumir\n    type: dify\n    app: app-1\n    inputs: {texto: \"{{ inputs.texto }}\"}\n    outputs:\n      resumo: {type: text, from: outputs.resumo}\n  - {id: juntar, type: reduce, op: template, template: \"resumo: {{ steps.resumir.outputs.resumo }}\"}\n";

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_passo_do_workflow_passa_a_saida_adiante() {
        let s = scene(WORKFLOW).await;
        let detail = run(&s, &[("texto", "olá dify")]).await;
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded, "{detail:?}");
        let resumir = detail.steps.iter().find(|r| r.step == "resumir").unwrap();
        assert_eq!(resumir.outputs.as_ref().unwrap()["resumo"], "OLÁ DIFY");
        assert_eq!(resumir.output_json.as_ref().unwrap()["app_version"], "wf-1");
        let juntar = detail.steps.iter().find(|r| r.step == "juntar").unwrap();
        assert!(juntar.output.as_deref().unwrap().contains("OLÁ DIFY"), "{juntar:?}");
        assert_eq!(s.server.state.runs.lock().unwrap()[0]["inputs"]["texto"], "olá dify");

        // O app republicado: sem `app_version`, só aviso.
        *s.server.state.workflow_id.lock().unwrap() = "wf-2".into();
        let detail = run(&s, &[("texto", "de novo")]).await;
        assert_eq!(detail.run.status, WorkflowRunStatus::Succeeded, "{detail:?}");
        let resumir = detail.steps.iter().find(|r| r.step == "resumir").unwrap();
        assert!(resumir.error.as_deref().unwrap_or_default().contains("republicado"), "{resumir:?}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_app_version_diferente_falha_o_passo() {
        let workflow = WORKFLOW.replace("    app: app-1\n", "    app: app-1\n    app_version: wf-9\n");
        let s = scene(&workflow).await;
        let detail = run(&s, &[("texto", "x")]).await;
        assert_eq!(detail.run.status, WorkflowRunStatus::Failed, "{detail:?}");
        let resumir = detail.steps.iter().find(|r| r.step == "resumir").unwrap();
        assert_eq!(resumir.status, WorkflowStepStatus::Failed);
        assert!(resumir.error.as_deref().unwrap().contains("mudou de versão"), "{resumir:?}");
        assert!(detail.run.error.as_deref().unwrap().contains("wf-9"), "{detail:?}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dify_falha_do_app_falha_o_passo_sem_chave_na_mensagem() {
        let s = scene(WORKFLOW).await;
        *s.server.state.run_mode.lock().unwrap() = fake::RunMode::EchoKey;
        let detail = run(&s, &[("texto", "x")]).await;
        assert_eq!(detail.run.status, WorkflowRunStatus::Failed, "{detail:?}");
        let text = format!("{detail:?}");
        assert!(!text.contains(fake::KEY), "{text}");
    }
}

#[cfg(test)]
mod call_tests {
    use std::sync::Mutex;

    use av_core::workflows::{Context, Template};
    use tokio::io::AsyncWriteExt;

    use super::*;
    use crate::vault::fake::FakeSecrets;

    const VALOR: &str = "s3cr3t-\"valor\"-123";

    fn vault() -> Arc<Vault> {
        Arc::new(Vault::new(Arc::new(FakeSecrets::with("tok", VALOR)), Arc::new(|_: &str| None)))
    }

    fn secret_text(src: &str) -> SecretText {
        Template::parse(src).unwrap().render_secret(&Context::new("r", PathBuf::new())).unwrap()
    }

    #[test]
    fn comando_com_espaco_e_aspas_nao_passa_por_shell_e_o_segredo_so_vai_no_ambiente() {
        let call = CommandCall {
            program: "git".into(),
            args: vec!["log".into(), "--format=%s %b".into(), "a \"b\" 'c'; rm -rf /".into(), "$(whoami)".into()],
            cwd: std::env::temp_dir(),
            env: vec![("TOKEN".into(), secret_text("x {{ secrets.tok }}"))],
            timeout: Duration::from_secs(5),
            max_output: 1024,
        };
        let secrets = Revealed { secrets: vec![("tok".into(), Secret::new(VALOR))] };
        let inherited = ["PATH", "AV_TOKEN", "AV_VAULT_TOK", "GH_TOKEN", "HOME"].map(OsString::from);
        let (command, _) = build_command(&call, &secrets, inherited.into_iter());
        let std = command.as_std();
        let program = Path::new(std.get_program()).file_stem().unwrap().to_string_lossy().to_lowercase();
        assert_eq!(program, "git", "o programa é o do argv, nunca um shell");
        let args: Vec<&std::ffi::OsStr> = std.get_args().collect();
        assert_eq!(args, ["log", "--format=%s %b", "a \"b\" 'c'; rm -rf /", "$(whoami)"]);
        let envs: BTreeMap<String, Option<String>> = std
            .get_envs()
            .map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|v| v.to_string_lossy().into_owned())))
            .collect();
        assert_eq!(envs["TOKEN"].as_deref(), Some(format!("x {VALOR}").as_str()));
        for removed in ["AV_TOKEN", "AV_VAULT_TOK", "GH_TOKEN"] {
            assert_eq!(envs.get(removed), Some(&None), "{removed} sai do ambiente herdado");
        }
        assert!(!envs.contains_key("PATH") && !envs.contains_key("HOME"));
        assert!(!format!("{:?}", call).contains(VALOR), "o pedido só tem a marca");
    }

    #[test]
    fn resposta_perde_o_valor_do_segredo() {
        let secrets = Revealed { secrets: vec![("tok".into(), Secret::new(VALOR))] };
        let json = serde_json::json!({ "eco": VALOR }).to_string();
        assert_eq!(secrets.redact(&format!("a {VALOR} b")), "a [segredo oculto: tok] b");
        assert!(!secrets.redact(&json).contains("s3cr3t"), "{}", secrets.redact(&json));
        assert_eq!(secrets.redact_cut("saída s3cr3t-\"va"), "saída ");
    }

    /// Um servidor HTTP de uma resposta por conexão: `respond` recebe o pedido inteiro e devolve a resposta crua.
    async fn server(respond: impl Fn(&str) -> String + Send + Sync + 'static) -> SocketAddr {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let respond = Arc::new(respond);
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let respond = respond.clone();
                tokio::spawn(async move {
                    let mut request = Vec::new();
                    let mut buf = [0u8; 4096];
                    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                        match socket.read(&mut buf).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => request.extend_from_slice(&buf[..n]),
                        }
                    }
                    let reply = respond(&String::from_utf8_lossy(&request));
                    let _ = socket.write_all(reply.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        addr
    }

    fn reply(status: &str, extra: &str, body: &str) -> String {
        format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n{extra}\r\n{body}", body.len())
    }

    fn call(addr: SocketAddr, path: &str) -> HttpCall {
        HttpCall {
            method: "GET".into(),
            url: format!("http://{addr}{path}"),
            host: addr.ip().to_string(),
            headers: vec![("Authorization".into(), secret_text("Bearer {{ secrets.tok }}"))],
            body: None,
            json: false,
            timeout: Duration::from_secs(10),
            max_response: 1024,
            allow_private: true,
        }
    }

    /// Guarda todo campo de todo evento e span, em qualquer nível.
    struct Capture(Arc<Mutex<String>>);

    struct Fields(Arc<Mutex<String>>);

    impl tracing::field::Visit for Fields {
        fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
            let mut log = self.0.lock().unwrap();
            log.push_str(&format!("{}={value:?} ", field.name()));
        }
    }

    impl tracing::Subscriber for Capture {
        fn enabled(&self, _: &tracing::Metadata<'_>) -> bool {
            true
        }
        fn new_span(&self, span: &tracing::span::Attributes<'_>) -> tracing::span::Id {
            span.record(&mut Fields(self.0.clone()));
            tracing::span::Id::from_u64(1)
        }
        fn record(&self, _: &tracing::span::Id, values: &tracing::span::Record<'_>) {
            values.record(&mut Fields(self.0.clone()));
        }
        fn record_follows_from(&self, _: &tracing::span::Id, _: &tracing::span::Id) {}
        fn event(&self, event: &tracing::Event<'_>) {
            event.record(&mut Fields(self.0.clone()));
        }
        fn enter(&self, _: &tracing::span::Id) {}
        fn exit(&self, _: &tracing::span::Id) {}
    }

    /// Os testes que chamam o `http` rodam um por vez. O `tracing` guarda, por linha de log, se alguém a escuta;
    /// outro teste registrando a mesma linha ao mesmo tempo, sem captura, pode gravar «ninguém escuta» depois de o
    /// teste do log ter refeito o cache, e o aviso sumiria da captura.
    static HTTP_TESTS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test]
    async fn http_resolve_o_segredo_so_no_cabecalho_e_nao_o_devolve_nem_loga() {
        let _one_at_a_time = HTTP_TESTS.lock().await;
        let log = Arc::new(Mutex::new(String::new()));
        let _guard = tracing::subscriber::set_default(Capture(log.clone()));
        tracing::callsite::rebuild_interest_cache();
        // O servidor ecoa o pedido inteiro (com o cabeçalho) no corpo e num cabeçalho da resposta.
        let addr = server(|request| {
            let auth = request.lines().find(|l| l.to_ascii_lowercase().starts_with("authorization")).unwrap_or("").to_owned();
            reply("200 OK", &format!("x-eco: {auth}\r\n"), &format!("{{\"pedido\": {}}}", serde_json::json!(request)))
        })
        .await;
        let reply = http(&vault(), call(addr, "/eco")).await.unwrap();
        assert_eq!(reply.status, 200);
        assert!(reply.body.contains("Bearer [segredo oculto: tok]"), "{}", reply.body);
        assert!(!reply.body.contains("s3cr3t") && !reply.headers["x-eco"].contains("s3cr3t"), "{reply:?}");
        assert!(reply.headers["x-eco"].contains("[segredo oculto: tok]"));
        let log = log.lock().unwrap().clone();
        assert!(log.contains("chamada http do workflow terminou"), "{log}");
        assert!(!log.contains("s3cr3t"), "o valor foi para o log: {log}");
    }

    #[tokio::test]
    async fn http_segue_so_o_mesmo_host_e_tem_teto_e_endereco_publico() {
        let _one_at_a_time = HTTP_TESTS.lock().await;
        let addr = server(|request| {
            if request.starts_with("GET /fora") {
                reply("302 Found", "location: https://exemplo.com/x\r\n", "")
            } else if request.starts_with("GET /aqui") {
                reply("301 Moved", "location: /fim\r\n", "")
            } else if request.starts_with("GET /grande") {
                reply("200 OK", "", &"x".repeat(4096))
            } else {
                reply("200 OK", "", "fim")
            }
        })
        .await;
        let err = http(&vault(), call(addr, "/fora")).await.unwrap_err();
        assert!(err.contains("outro host (exemplo.com)"), "{err}");
        assert_eq!(http(&vault(), call(addr, "/aqui")).await.unwrap().body, "fim");
        let err = http(&vault(), call(addr, "/grande")).await.unwrap_err();
        assert!(err.contains("passa de 1024 bytes"), "{err}");
        // Sem `allow_private`, o endereço local é recusado antes de conectar; e a URL não troca de host.
        let fechado = HttpCall { allow_private: false, url: "https://127.0.0.1/x".into(), host: "127.0.0.1".into(), ..call(addr, "/") };
        let err = http(&vault(), fechado).await.unwrap_err();
        assert!(err.contains("não é um endereço público"), "{err}");
        let outro = HttpCall { url: "http://127.0.0.2/x".into(), ..call(addr, "/") };
        assert!(http(&vault(), outro).await.unwrap_err().contains("não para o host escrito"));
        // Segredo que não existe: o erro diz o nome, sem chamar.
        let falta = HttpCall { headers: vec![("X".into(), secret_text("{{ secrets.nada }}"))], ..call(addr, "/") };
        assert!(http(&vault(), falta).await.unwrap_err().contains("`nada`"));
    }
}
