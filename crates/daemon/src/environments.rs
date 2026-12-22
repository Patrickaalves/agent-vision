//! Deploy e ambientes (ADR 0060): roda as CLIs dos conectores (`argocd`, `aws`, `postman` e o `gh` das integrações) e
//! fala com o OpenSearch. Os pedidos e a leitura das respostas são do core (`av_core::environments`).
//!
//! - **Só leitura, por construção.** Cada chamada é uma lista fixa de argumentos: `argocd app list|logs|…`,
//!   `aws logs describe-log-groups|filter-log-events` e `sts get-caller-identity`, e no OpenSearch só `_search` e
//!   `_cat`. O login dessas CLIs costuma poder muito mais, e nada que venha da tela ou de um agent escolhe o comando.
//! - **As três exceções são cliques do usuário**: gerar a snapshot, enviar a um ambiente ([`Environments::snapshot`] e
//!   [`Environments::deploy`], que recusa produção) e rodar uma coleção ([`Environments::postman`]). Nenhuma existe
//!   como ferramenta de agent ([`EnvironmentsSource`]).
//! - **O daemon não guarda credencial**: cada CLI usa o próprio login. O token do Postman vem do cofre, vai num arquivo
//!   de uma pasta só do dono, apagada no fim, e nunca no argv, no relatório ou no log.
//! - **Cada conector é uma ponte** (`plugins::bridges`): ArgoCD, AWS, OpenSearch e Postman só rodam com o plugin
//!   oficial de cada um aprovado (no Linux), e o `gh` da esteira com o do GitHub. A checagem é aqui, na saída
//!   para a CLI ou para a rede ([`Environments::allow`]), e vale para a tela e para as ferramentas dos agents.
//! - A lista de apps do ArgoCD passa de 20 MB e leva uns 12 s, quase o mesmo para um projeto ou vários: os projetos de
//!   todos os ambientes vão num pedido só, e o resultado fica [`APPS_TTL`] em memória, reduzido ao que a tela mostra.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use av_core::Manager;
use av_core::cases::CaseRunKind;
use av_core::environments::{
    self as env, ArgoApp, Builds, CaseService, Connector, Environment, EnvironmentSettings, EnvironmentVersions, LogPage, LogQuery,
    LogSource, PipelineRun, PostmanReport, VersionSource,
};
use av_core::orchestration::{ENVIRONMENT_INSTRUCTIONS, ENVIRONMENT_TOOLS, input_schema};
use chrono::Utc;
use futures_util::StreamExt;
use futures_util::future::BoxFuture;
use serde::Serialize;
use serde_json::{Value, json};
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use crate::ai_memory::spawn_when_not_busy;
use crate::routes::blocking;
use crate::tool_sources::{SourceCatalog, ToolSource, text_result};

/// Quanto a lista de apps de um projeto vale sem ser relida.
const APPS_TTL: Duration = Duration::from_secs(90);
/// Ambientes consultados ao mesmo tempo.
const PARALLEL: usize = 4;
const TIMEOUT: Duration = Duration::from_secs(60);
const POSTMAN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const MAX_OUTPUT: u64 = 96 * 1024 * 1024;
/// Teto das respostas que viram texto na tela.
const MAX_TEXT: u64 = 16 * 1024 * 1024;
const RUNS: &str = "10";

type Apps = Arc<tokio::sync::Mutex<Option<(Instant, Arc<Vec<ArgoApp>>)>>>;

#[derive(Default)]
pub(crate) struct Environments {
    apps: Mutex<HashMap<String, Apps>>,
    /// A tag de cada execução da esteira que já terminou: ela não muda mais.
    tags: Mutex<HashMap<u64, Option<String>>>,
    /// Troca o executável (testes).
    binaries: HashMap<&'static str, PathBuf>,
    /// As pontes ligadas; sem ele (testes) todas valem.
    gate: Option<crate::plugins::bridges::Gate>,
}

/// O estado de um conector para a tela.
#[derive(Debug, Serialize)]
pub(crate) struct ConnectorStatus {
    connector: Connector,
    /// O plugin oficial do conector, e se ele está ligado (`plugins::bridges`).
    plugin: &'static str,
    enabled: bool,
    binary: Option<&'static str>,
    path: Option<String>,
}

/// O que a CLI devolveu. `ok` falso só chega a quem pediu para ver a saída mesmo assim.
struct Output {
    ok: bool,
    stdout: Vec<u8>,
    stderr: String,
}

/// Roda a CLI sem shell, com a entrada fechada, até o prazo, o teto de saída ou `stop`.
async fn run(bin: &Path, cwd: &Path, args: &[String], limit: Duration, max: u64, stop: impl Fn() -> bool) -> Result<Output, String> {
    let name = bin.file_stem().unwrap_or(bin.as_os_str()).to_string_lossy().into_owned();
    let program = av_core::process::resolve_program(bin, cwd);
    let mut command = tokio::process::Command::new(&program);
    command.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    // Sem paginador nem pergunta: ninguém vê o terminal destas CLIs.
    command.env("AWS_PAGER", "").env("GH_PROMPT_DISABLED", "1").env("NO_COLOR", "1");
    let mut child = spawn_when_not_busy(&mut command)
        .await
        .map_err(|e| format!("não deu para rodar o {name}: {}", av_core::process::spawn_error(&program, &e)))?;
    let mut stdout = child.stdout.take().expect("stdout").take(max + 1);
    let mut stderr = child.stderr.take().expect("stderr").take(64 * 1024);
    let outcome = {
        let work = async {
            let mut err = Vec::new();
            // Dono do pipe: no teto ele fecha, e a CLI sai em vez de travar escrevendo.
            let read_out = async move {
                let mut out = Vec::new();
                stdout.read_to_end(&mut out).await.map(|_| out)
            };
            let (out, read) = tokio::join!(read_out, stderr.read_to_end(&mut err));
            let out = out.and_then(|out| read.map(|_| out)).map_err(|e| format!("falha ao ler a saída do {name}: {e}"))?;
            let status = child.wait().await.map_err(|e| format!("falha ao esperar o {name}: {e}"))?;
            Ok::<_, String>(Output { ok: status.success(), stdout: out, stderr: String::from_utf8_lossy(&err).into_owned() })
        };
        let stopped = async {
            while !stop() {
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        };
        tokio::select! {
            done = tokio::time::timeout(limit, work) => done.map_err(|_| format!("o {name} não respondeu em {} s", limit.as_secs())),
            () = stopped => Err("cancelado".into()),
        }
    };
    match outcome {
        Ok(Ok(out)) if out.stdout.len() as u64 > max => Err(format!("a resposta do {name} passou de {} MiB", max >> 20)),
        Ok(done) => done,
        Err(e) => {
            child.terminate(Duration::from_secs(2)).await;
            Err(e)
        }
    }
}

fn args<const N: usize>(list: [&str; N]) -> Vec<String> {
    list.map(str::to_owned).to_vec()
}

/// O erro da CLI em uma linha, com o comando de login quando a sessão acabou.
fn cli_error(name: &str, stderr: &str, login: &str) -> String {
    let lower = stderr.to_lowercase();
    let expired = [
        "unauthenticated", "invalid session", "token is expired", "token has expired", "error loading sso token", "expiredtoken", "not logged in",
        "gh auth login", "unable to locate credentials", "http 401", "no session information", "server address unspecified", "postman login",
    ];
    if expired.iter().any(|sign| lower.contains(sign)) {
        return format!("sem sessão no {name}. Rode num terminal: {login}");
    }
    let text = stderr.lines().rev().map(str::trim).find(|l| !l.is_empty()).unwrap_or("saiu com erro, sem dizer o motivo");
    let text: String = text.chars().filter(|c| !c.is_control()).take(400).collect();
    format!("{name}: {}", av_core::redaction::redact(&text))
}

type AppList = Result<Arc<Vec<ArgoApp>>, String>;

/// De onde sai a versão de um ambiente: do ArgoCD, se ele o alcança; senão, do log.
fn version_source(settings: &EnvironmentSettings, environment: &Environment) -> VersionSource {
    if settings.argocd && !environment.argocd_project.is_empty() {
        VersionSource::Argocd
    } else if settings.opensearch && !environment.log_index.is_empty() {
        VersionSource::Logs
    } else {
        VersionSource::None
    }
}

fn argocd_login(settings: &EnvironmentSettings) -> String {
    let server = &settings.argocd_server;
    format!("argocd login {} --grpc-web --sso", if server.is_empty() { "<servidor>" } else { server })
}

impl Environments {
    pub(crate) fn new(gate: crate::plugins::bridges::Gate) -> Self {
        Self { gate: Some(gate), ..Self::default() }
    }

    /// O conector (ou o `gh` da esteira) pode rodar: o plugin oficial dele está ligado.
    fn allow(&self, bridge: &str) -> Result<(), String> {
        match &self.gate {
            Some(gate) if !gate.enabled(bridge) => Err(crate::plugins::bridges::disabled(bridge)),
            _ => Ok(()),
        }
    }

    /// O conector está ligado pelo plugin dele (a tela e o `case_ready` perguntam).
    pub(crate) fn connector_enabled(&self, connector: Connector) -> bool {
        self.allow(crate::plugins::bridges::connector(connector)).is_ok()
    }

    #[cfg(test)]
    pub(crate) fn with_binaries(binaries: HashMap<&'static str, PathBuf>) -> Self {
        Self { binaries, ..Self::default() }
    }

    /// O executável da CLI: a variável do ambiente do daemon, senão o do PATH.
    fn binary(&self, name: &'static str) -> Option<PathBuf> {
        if let Some(bin) = self.binaries.get(name) {
            return Some(bin.clone());
        }
        if name == "gh" {
            return which::which(av_core::bots::pr::gh_program()).ok();
        }
        let var = Connector::ALL.iter().filter_map(|c| c.cli()).find(|(cli, _)| *cli == name).map(|(_, var)| var)?;
        let configured = std::env::var_os(var).filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| name.into());
        which::which(configured).ok()
    }

    pub(crate) fn status(&self) -> Vec<ConnectorStatus> {
        Connector::ALL
            .iter()
            .map(|&connector| {
                let binary = connector.cli().map(|(name, _)| name);
                ConnectorStatus {
                    connector,
                    plugin: crate::plugins::bridges::connector(connector),
                    enabled: self.connector_enabled(connector),
                    binary,
                    path: binary.and_then(|name| self.binary(name)).map(|p| p.display().to_string()),
                }
            })
            .collect()
    }

    async fn cli(&self, name: &'static str, list: Vec<String>, max: u64, login: &str) -> Result<Vec<u8>, String> {
        use crate::plugins::bridges::id;
        self.allow(match name {
            "argocd" => id::ARGOCD,
            "aws" => id::AWS_LOGS,
            "postman" => id::POSTMAN,
            "gh" => id::GITHUB,
            _ => return Err(format!("CLI fora dos conectores: {name}")),
        })?;
        let bin = self.binary(name).ok_or_else(|| format!("a CLI `{name}` não foi encontrada"))?;
        let out = run(&bin, &std::env::temp_dir(), &list, TIMEOUT, max, || false).await?;
        if out.ok { Ok(out.stdout) } else { Err(cli_error(name, &out.stderr, login)) }
    }

    async fn argocd(&self, settings: &EnvironmentSettings, mut list: Vec<String>, max: u64) -> Result<Vec<u8>, String> {
        let server = &settings.argocd_server;
        list.push("--grpc-web".into());
        if !server.is_empty() {
            list.push(format!("--server={server}"));
        }
        self.cli("argocd", list, max, &argocd_login(settings)).await
    }

    async fn aws(&self, profile: &str, region: &str, mut list: Vec<String>) -> Result<String, String> {
        if profile.is_empty() {
            return Err("falta o perfil da AWS neste ambiente".into());
        }
        list.extend([format!("--profile={profile}"), "--output=json".into()]);
        if !region.is_empty() {
            list.push(format!("--region={region}"));
        }
        let out = self.cli("aws", list, MAX_TEXT, &format!("aws sso login --profile {profile}")).await?;
        Ok(String::from_utf8_lossy(&out).into_owned())
    }

    /// Os perfis que a CLI da AWS já tem nesta máquina: só os nomes, para o usuário escolher em vez de digitar.
    pub(crate) async fn aws_profiles(&self) -> Result<Vec<String>, String> {
        let out = self.cli("aws", args(["configure", "list-profiles"]), MAX_TEXT, "aws configure sso").await?;
        let mut names: Vec<String> = String::from_utf8_lossy(&out).lines().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()).collect();
        names.sort_unstable();
        names.dedup();
        Ok(names)
    }

    async fn gh(&self, list: Vec<String>, max: u64) -> Result<String, String> {
        let out = self.cli("gh", list, max, "gh auth login -h github.com").await?;
        Ok(String::from_utf8_lossy(&out).into_owned())
    }

    /// Uma consulta ao OpenSearch pelo proxy do Dashboards. `path` é montado aqui, nunca pelo usuário.
    async fn opensearch(&self, settings: &EnvironmentSettings, path: &str, method: &str, body: Option<&Value>) -> Result<Vec<u8>, String> {
        self.allow(crate::plugins::bridges::id::OPENSEARCH)?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(40))
            .build()
            .map_err(|e| e.to_string())?;
        let url = reqwest::Url::parse_with_params(
            &format!("{}/api/console/proxy", settings.opensearch_url),
            [("path", path), ("method", method)],
        )
        .map_err(|e| format!("endereço do OpenSearch inválido: {e}"))?;
        let mut request = client.post(url).header("osd-xsrf", "true").header("kbn-xsrf", "true");
        if let Some(body) = body {
            request = request.json(body);
        }
        // O erro do reqwest leva a URL; a causa basta e cabe na tela.
        let failed = |e: reqwest::Error| {
            let why = if e.is_timeout() { "não respondeu no prazo" } else { "não respondeu" };
            format!("o OpenSearch {why}; confira o endereço e a VPN")
        };
        let mut response = request.send().await.map_err(failed)?;
        let status = response.status();
        let mut out = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(failed)? {
            out.extend_from_slice(&chunk);
            if out.len() as u64 > MAX_TEXT {
                return Err("a resposta do OpenSearch passou do limite; diminua o período ou as linhas".into());
            }
        }
        // O `_search` recusado responde JSON com o motivo, que o core lê.
        if status.is_success() || out.starts_with(b"{") { Ok(out) } else { Err(format!("o OpenSearch respondeu {status}")) }
    }

    async fn search(&self, settings: &EnvironmentSettings, index: &str, body: &Value) -> Result<Value, String> {
        let out = self.opensearch(settings, &format!("{index}/_search"), "POST", Some(body)).await?;
        serde_json::from_slice(&out).map_err(|_| "resposta inesperada do OpenSearch".into())
    }

    /// Testa um conector com a configuração da tela, ainda não salva. Devolve com quem ele falou.
    pub(crate) async fn test(&self, connector: Connector, settings: &EnvironmentSettings) -> Result<String, String> {
        match connector {
            Connector::Argocd => {
                let out = self.argocd(settings, args(["account", "get-user-info", "-o", "json"]), MAX_TEXT).await?;
                let info: Value = serde_json::from_slice(&out).map_err(|_| "resposta inesperada do argocd")?;
                if info["loggedIn"] != true {
                    return Err(cli_error("argocd", "Unauthenticated", &argocd_login(settings)));
                }
                Ok(info["username"].as_str().unwrap_or_default().to_owned())
            }
            Connector::Aws => {
                let mut profiles: Vec<(&str, &str)> = settings.environments.iter().map(|e| (e.aws_profile.as_str(), e.aws_region.as_str())).collect();
                profiles.retain(|(profile, _)| !profile.is_empty());
                profiles.sort_unstable();
                profiles.dedup_by_key(|(profile, _)| *profile);
                if profiles.is_empty() {
                    let found = self.aws_profiles().await?;
                    return Err(if found.is_empty() {
                        "a CLI da AWS não tem nenhum perfil: crie um com `aws configure sso`".into()
                    } else {
                        format!("a CLI tem os perfis {}, mas nenhum ambiente usa um: escolha em Ambientes, no campo Perfil da AWS", found.join(", "))
                    });
                }
                let mut accounts = Vec::new();
                for (profile, region) in profiles {
                    let text = self.aws(profile, region, args(["sts", "get-caller-identity"])).await?;
                    let info: Value = serde_json::from_str(&text).map_err(|_| "resposta inesperada da AWS")?;
                    accounts.push(format!("{profile} ({})", info["Account"].as_str().unwrap_or("?")));
                }
                Ok(accounts.join(", "))
            }
            Connector::Opensearch => {
                let out = self.opensearch(settings, "_cat/health?h=cluster", "GET", None).await?;
                let text = String::from_utf8_lossy(&out).trim().to_owned();
                if text.starts_with(['{', '<']) { Err("o endereço não respondeu como um OpenSearch Dashboards".into()) } else { Ok(text) }
            }
            Connector::Postman => {
                let out = self.cli("postman", args(["--version"]), MAX_TEXT, "postman login").await?;
                Ok(String::from_utf8_lossy(&out).trim().to_owned())
            }
        }
    }

    /// Sugere os ambientes pelo que os conectores ligados mostram (`env::suggest_environments`). Só lê, e nada é salvo.
    pub(crate) async fn detect(&self, settings: &EnvironmentSettings) -> Result<env::DetectedEnvironments, String> {
        if !settings.argocd && !settings.aws && !settings.opensearch {
            return Err("ligue o ArgoCD, a AWS ou o OpenSearch para detectar os ambientes".into());
        }
        let names = |out: Vec<u8>| String::from_utf8_lossy(&out).lines().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()).collect::<Vec<_>>();
        let projects = async { if settings.argocd { self.argocd(settings, args(["proj", "list", "-o", "name"]), MAX_TEXT).await.map(names) } else { Ok(Vec::new()) } };
        let profiles = async { if settings.aws { self.aws_profiles().await } else { Ok(Vec::new()) } };
        let indices = async { if settings.opensearch { self.opensearch(settings, "_cat/indices?h=index", "GET", None).await.map(names) } else { Ok(Vec::new()) } };
        let (projects, profiles, indices) = tokio::join!(projects, profiles, indices);
        let mut errors = Vec::new();
        let mut take = |found: Result<Vec<String>, String>| found.unwrap_or_else(|e| { errors.push(e); Vec::new() });
        let (projects, profiles, indices) = (take(projects), take(profiles), take(indices));
        Ok(env::DetectedEnvironments { environments: env::suggest_environments(&projects, &profiles, &indices), errors })
    }

    // --------------------------------------------------------- sugestões do cadastro

    /// As branches de um repositório pelo GitHub (`gh api`, só leitura), para quem não tem o projeto nesta máquina.
    pub(crate) async fn remote_branches(&self, repo: &str) -> av_core::case_services::RemoteBranches {
        let path = format!("repos/{repo}/branches?per_page=100");
        match self.gh(args(["api", &path, "--jq", ".[].name"]), MAX_TEXT).await {
            Ok(out) => {
                let names = out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_owned).collect();
                av_core::case_services::RemoteBranches { branches: av_core::case_services::order_branches(names, None), error: None }
            }
            Err(e) => av_core::case_services::RemoteBranches { branches: Vec::new(), error: Some(e) },
        }
    }

    /// As imagens dos apps do ArgoCD que parecem ser de `repo`, com o produto de cada uma
    /// (`av_core::case_services::suggest_images`). Lê os projetos de um ambiente só; a lista de apps entra no cache
    /// de [`Self::apps`].
    pub(crate) async fn image_suggestions(&self, settings: &EnvironmentSettings, repo: &str) -> av_core::case_services::ImageSuggestions {
        use av_core::case_services as cs;
        let login = Some(argocd_login(settings));
        let failed = |error: String| {
            let login = error.contains("sem sessão").then(|| login.clone()).flatten();
            cs::ImageSuggestions { images: Vec::new(), error: Some(error), login }
        };
        if !settings.argocd {
            return failed("o ArgoCD está desligado em Configurações → Deploy e ambientes".into());
        }
        let projects = match self.argocd(settings, args(["proj", "list", "-o", "name"]), MAX_TEXT).await {
            Ok(out) => String::from_utf8_lossy(&out).lines().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()).collect::<Vec<_>>(),
            Err(e) => return failed(e),
        };
        let Some((environment, found)) = cs::pick_environment(&settings.environments, &projects) else {
            return failed("nenhum projeto do ArgoCD casa com o padrão dos ambientes (ex.: arq-{product})".into());
        };
        let names: Vec<String> = found.iter().map(|(project, _)| project.clone()).collect();
        match self.apps(settings, &names, false).await {
            Ok(apps) => cs::ImageSuggestions { images: cs::suggest_images(&apps, &environment.name, &found, repo), error: None, login: None },
            Err(e) => failed(e),
        }
    }

    // --------------------------------------------------------------- esteira

    async fn runs(&self, service: &CaseService, workflow: &str) -> Result<Vec<PipelineRun>, String> {
        if workflow.is_empty() {
            return Ok(Vec::new());
        }
        let list = args(["run", "list", "-R", &service.repo, "--workflow", workflow, "--branch", &service.branch, "-L", RUNS, "--json",
            "databaseId,displayTitle,status,conclusion,headSha,url,createdAt"]);
        env::parse_runs(&self.gh(list, MAX_TEXT).await?)
    }

    pub(crate) async fn builds(&self, settings: &EnvironmentSettings, service: &CaseService) -> Builds {
        // O `#` de um branch seria o fragmento do endereço.
        let path = format!("repos/{}/commits/{}", service.repo, service.branch.replace('#', "%23").replace('+', "%2B"));
        let (snapshots, deploys, head) = tokio::join!(
            self.runs(service, &settings.pipeline.snapshot_workflow),
            self.runs(service, &settings.pipeline.deploy_workflow),
            self.gh(args(["api", &path, "--jq", ".sha"]), MAX_TEXT),
        );
        let mut errors = Vec::new();
        let mut take = |found: Result<Vec<PipelineRun>, String>| {
            found.unwrap_or_else(|e| {
                if !errors.contains(&e) {
                    errors.push(e);
                }
                Vec::new()
            })
        };
        let (mut snapshots, deploys) = (take(snapshots), take(deploys));
        if let Some(run) = snapshots.iter_mut().find(|run| run.conclusion == "success") {
            run.tag = self.tag(service, run).await;
        }
        let head = match head {
            Ok(sha) => Some(sha.trim().to_owned()).filter(|sha| !sha.is_empty()),
            Err(e) => {
                let gone = e.contains("No commit found") || e.contains("HTTP 404");
                let e = if gone { format!("o branch {} não está no GitHub: já foi apagado ou ainda não foi enviado", service.branch) } else { e };
                if !errors.contains(&e) {
                    errors.push(e);
                }
                None
            }
        };
        Builds { snapshots, deploys, head, errors }
    }

    /// A tag que a execução gerou, pelo log dela. Sem achar, a tela mostra só o commit.
    async fn tag(&self, service: &CaseService, run: &PipelineRun) -> Option<String> {
        if service.image.is_empty() {
            return None;
        }
        if let Some(tag) = self.tags.lock().unwrap().get(&run.id) {
            return tag.clone();
        }
        let log = self.gh(args(["run", "view", &run.id.to_string(), "-R", &service.repo, "--log"]), MAX_OUTPUT).await.ok()?;
        let tag = env::tag_in_log(&log, &service.image, &run.sha);
        self.tags.lock().unwrap().insert(run.id, tag.clone());
        tag
    }

    /// Pede à esteira uma snapshot do branch.
    pub(crate) async fn snapshot(&self, settings: &EnvironmentSettings, service: &CaseService) -> Result<(), String> {
        let workflow = &settings.pipeline.snapshot_workflow;
        if workflow.is_empty() {
            return Err("falta configurar o workflow que gera a snapshot".into());
        }
        self.gh(args(["workflow", "run", workflow, "-R", &service.repo, "--ref", &service.branch]), MAX_TEXT).await.map(drop)
    }

    /// Pede à esteira o envio do branch ao ambiente. Produção é recusada.
    pub(crate) async fn deploy(&self, settings: &EnvironmentSettings, service: &CaseService, environment: &str) -> Result<(), String> {
        let value = env::deploy_target(settings, environment)?;
        let input = format!("{}={value}", settings.pipeline.deploy_input);
        let workflow = &settings.pipeline.deploy_workflow;
        self.gh(args(["workflow", "run", workflow, "-R", &service.repo, "--ref", &service.branch, "-f", &input]), MAX_TEXT).await.map(drop)
    }

    // --------------------------------------------------------------- versões

    /// Os apps de `projects` (em ordem e sem repetir).
    async fn apps(&self, settings: &EnvironmentSettings, projects: &[String], fresh: bool) -> Result<Arc<Vec<ArgoApp>>, String> {
        let key = format!("{}\n{}", settings.argocd_server, projects.join("\n"));
        let slot = self.apps.lock().unwrap().entry(key).or_default().clone();
        let asked = Instant::now();
        let mut slot = slot.lock().await;
        if let Some((at, apps)) = slot.as_ref()
            // Quem pediu para reler aceita o que chegou enquanto esperava.
            && (if fresh { *at >= asked } else { at.elapsed() < APPS_TTL })
        {
            return Ok(apps.clone());
        }
        let mut list = args(["app", "list", "-o", "json"]);
        list.extend(projects.iter().map(|project| format!("--project={project}")));
        let out = self.argocd(settings, list, MAX_OUTPUT).await?;
        let apps = Arc::new(tokio::task::spawn_blocking(move || env::parse_argo_apps(&out)).await.map_err(|e| e.to_string())??);
        *slot = Some((Instant::now(), apps.clone()));
        Ok(apps)
    }

    async fn version(&self, settings: &EnvironmentSettings, environment: &Environment, service: &CaseService, argocd: &AppList) -> EnvironmentVersions {
        let source = version_source(settings, environment);
        let found = async {
            if service.image.is_empty() && source != VersionSource::None {
                return Err("falta a imagem do serviço".into());
            }
            match source {
                VersionSource::Argocd => {
                    let project = env::expand(&environment.argocd_project, service)?;
                    Ok(env::running_apps(argocd.as_ref().map_err(Clone::clone)?, &project, &service.image))
                }
                VersionSource::Logs => {
                    let index = env::expand(&environment.log_index, service)?;
                    env::parse_versions(&self.search(settings, &index, &env::versions_body(&service.image)).await?, &service.image)
                }
                VersionSource::None => Ok(Vec::new()),
            }
        }
        .await;
        let (apps, error) = match found {
            Ok(apps) => (apps, None),
            Err(e) => (Vec::new(), Some(e)),
        };
        EnvironmentVersions {
            environment: environment.name.clone(),
            production: environment.production,
            can_deploy: env::deploy_target(settings, &environment.name).is_ok(),
            source,
            apps,
            error,
            read_at: Utc::now(),
        }
    }

    /// O que está no ar em cada ambiente. A falha de um não esconde os outros.
    pub(crate) async fn versions(&self, settings: &EnvironmentSettings, service: &CaseService, fresh: bool) -> Vec<EnvironmentVersions> {
        let mut projects: Vec<String> = settings
            .environments
            .iter()
            .filter(|e| version_source(settings, e) == VersionSource::Argocd && !service.image.is_empty())
            .filter_map(|e| env::expand(&e.argocd_project, service).ok())
            .collect();
        projects.sort();
        projects.dedup();
        let argocd = if projects.is_empty() { Ok(Arc::default()) } else { self.apps(settings, &projects, fresh).await };
        let pending: Vec<_> = settings.environments.iter().map(|e| self.version(settings, e, service, &argocd)).collect();
        futures_util::stream::iter(pending).buffered(PARALLEL).collect().await
    }

    // --------------------------------------------------------------- logs

    pub(crate) async fn logs(&self, settings: &EnvironmentSettings, service: &CaseService, query: LogQuery) -> Result<LogPage, String> {
        let query = query.normalized()?;
        let environment = settings.environment(&query.environment)?;
        let limit = query.limit as usize;
        let on = |connector: Connector, name: &str| if settings.on(connector) { Ok(()) } else { Err(format!("o {name} está desligado nas integrações")) };
        match query.source {
            LogSource::Argocd => {
                on(Connector::Argocd, "ArgoCD")?;
                let mut list = args(["app", "logs", &query.app]);
                list.push(format!("--tail={limit}"));
                list.push(format!("--since-seconds={}", u64::from(query.minutes) * 60));
                if !query.text.is_empty() {
                    list.push(format!("--filter={}", query.text));
                }
                let command = shown("argocd", &list);
                let out = self.argocd(settings, list, MAX_TEXT).await?;
                let (lines, more) = env::parse_argo_logs(&String::from_utf8_lossy(&out), limit);
                Ok(LogPage { lines, more, command })
            }
            LogSource::Opensearch => {
                on(Connector::Opensearch, "OpenSearch")?;
                if environment.log_index.is_empty() || service.image.is_empty() {
                    return Err("falta o índice do ambiente ou a imagem do serviço".into());
                }
                let index = env::expand(&environment.log_index, service)?;
                let body = env::search_body(&query, &service.image);
                let (lines, more) = env::parse_search(&self.search(settings, &index, &body).await?, limit)?;
                Ok(LogPage { lines, more, command: format!("POST {index}/_search\n{body}") })
            }
            LogSource::Aws => {
                on(Connector::Aws, "conector da AWS")?;
                let start = (Utc::now() - chrono::Duration::minutes(query.minutes.into())).timestamp_millis();
                let mut list = args(["logs", "filter-log-events", "--log-group-name", &query.group]);
                list.extend([format!("--start-time={start}"), format!("--max-items={limit}")]);
                if !query.text.is_empty() {
                    list.push(format!("--filter-pattern={}", env::aws_pattern(&query.text)));
                }
                let command = format!("{} --profile {}", shown("aws", &list), environment.aws_profile);
                let text = self.aws(&environment.aws_profile, &environment.aws_region, list).await?;
                let (lines, more) = env::parse_aws_events(&text)?;
                Ok(LogPage { lines, more, command })
            }
        }
    }

    pub(crate) async fn log_groups(&self, settings: &EnvironmentSettings, environment: &str) -> Result<Vec<String>, String> {
        if !settings.aws {
            return Err("o conector da AWS está desligado nas integrações".into());
        }
        let environment = settings.environment(environment)?;
        let list = args(["logs", "describe-log-groups", "--max-items=1000"]);
        env::parse_aws_groups(&self.aws(&environment.aws_profile, &environment.aws_region, list).await?)
    }

    // --------------------------------------------------------------- Postman

    /// Roda a coleção numa pasta temporária só do dono. Teste que falha é resultado, não erro.
    pub(crate) async fn postman(&self, run_of: PostmanRun, stop: impl Fn() -> bool) -> Result<PostmanReport, String> {
        let bin = self.binary("postman").ok_or("a CLI `postman` não foi encontrada")?;
        let dir = tempfile::Builder::new().prefix("av-postman-").tempdir().map_err(|e| format!("pasta temporária: {e}"))?;
        let secret = run_of.secret.as_ref().map(|(name, value)| (name.as_str(), value.expose()));
        let write = |name: &str, text: &str| {
            let path = dir.path().join(name);
            private_file(&path, text).map_err(|e| format!("pasta temporária: {e}"))?;
            Ok::<_, String>(path.display().to_string())
        };
        let collection = write("collection.json", &run_of.collection)?;
        let environment = write("environment.json", &env::postman_environment(run_of.environment.as_deref(), secret)?)?;
        let report = dir.path().join("report.json");
        let list = args(["collection", "run", &collection, "-e", &environment, "-r", "json", "--reporter-json-export", &report.display().to_string(),
            "--no-report-events", "--no-upload-all-headers-and-bodies", "--timeout-request", "60000", "--color", "off"]);
        let out = run(&bin, dir.path(), &list, POSTMAN_TIMEOUT, MAX_TEXT, stop).await?;
        match std::fs::read_to_string(&report) {
            Ok(text) => env::postman_report(&text, &run_of.title, secret.map(|(_, value)| value)),
            Err(_) => {
                let text = if out.stderr.trim().is_empty() { String::from_utf8_lossy(&out.stdout).into_owned() } else { out.stderr };
                let text = match secret.filter(|(_, value)| !value.is_empty()) {
                    Some((_, value)) => text.replace(value, "***"),
                    None => text,
                };
                Err(cli_error("postman", &text, "postman login"))
            }
        }
    }
}

/// O que [`Environments::postman`] roda, já lido da pasta do chamado e do cofre.
pub(crate) struct PostmanRun {
    pub title: String,
    pub collection: String,
    pub environment: Option<String>,
    /// A variável da coleção que recebe o segredo, e ele.
    pub secret: Option<(String, crate::vault::Secret)>,
}

fn private_file(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(text.as_bytes())
}

/// O comando como se digita, para a tela.
fn shown(name: &str, list: &[String]) -> String {
    let quote = |arg: &String| {
        if arg.chars().all(|c| c.is_ascii_alphanumeric() || "-_./=:".contains(c)) { arg.clone() } else { format!("'{}'", arg.replace('\'', r"'\''")) }
    };
    format!("{name} {}", list.iter().map(quote).collect::<Vec<_>>().join(" "))
}

/// Grava no chamado que o pedido foi feito. A falha não desfaz o pedido: só vai para o log.
pub(crate) async fn record(manager: &Manager, case: Uuid, kind: CaseRunKind, target: String, title: String, output: String) {
    if let Err(e) = blocking(manager, move |m| m.record_case_run(case, kind, target, title, output)).await {
        tracing::warn!(%case, "histórico do chamado: {e}");
    }
}

// ------------------------------------------------------------------- ferramentas dos agents

/// As consultas, para as conversas de um chamado com serviços. Nada aqui envia, gera ou roda.
pub(crate) struct EnvironmentsSource {
    pub environments: Arc<Environments>,
    pub manager: Manager,
    pub case: Uuid,
}

/// Se a conversa deste chamado recebe as ferramentas.
pub(crate) fn case_ready(manager: &Manager, environments: &Environments, case: Uuid) -> bool {
    let on = |s: &EnvironmentSettings, c: Connector| s.on(c) && environments.connector_enabled(c);
    manager.environment_settings().is_ok_and(|s| {
        !s.environments.is_empty() && (on(&s, Connector::Argocd) || on(&s, Connector::Aws) || on(&s, Connector::Opensearch))
    })
        && manager.case(case).is_ok_and(|view| !view.case.services.is_empty())
}

impl EnvironmentsSource {
    async fn read(&self, repo: Option<&str>) -> Result<(EnvironmentSettings, CaseService), String> {
        let case = self.case;
        let (settings, view) = blocking(&self.manager, move |m| Ok((m.environment_settings()?, m.case(case)?))).await.map_err(|e| e.to_string())?;
        let services = view.case.services;
        let names = services.iter().map(|s| s.repo.as_str()).collect::<Vec<_>>().join(", ");
        let service = match repo.map(str::trim).filter(|r| !r.is_empty()) {
            Some(repo) => services.iter().find(|s| s.repo.eq_ignore_ascii_case(repo)).ok_or_else(|| format!("o chamado tem só: {names}"))?,
            None if services.len() == 1 => &services[0],
            None => return Err(format!("diga o `repo`; o chamado tem: {names}")),
        };
        Ok((settings, service.clone()))
    }

    async fn answer(&self, tool: &str, arguments: &Value) -> Result<String, String> {
        let (settings, service) = self.read(arguments["repo"].as_str()).await?;
        let pretty = |value: &Value| serde_json::to_string_pretty(value).unwrap_or_default();
        match tool {
            "environment_versions" => {
                let (versions, builds) =
                    tokio::join!(self.environments.versions(&settings, &service, false), self.environments.builds(&settings, &service));
                let list: Vec<Value> = versions
                    .iter()
                    .map(|v| {
                        let apps: Vec<Value> = v
                            .apps
                            .iter()
                            .map(|app| {
                                let mut value = json!(app);
                                value["from_branch_head"] = json!(builds.head.as_deref().map(|sha| env::has_commit(&app.version, sha)));
                                value
                            })
                            .collect();
                        json!({ "environment": v.environment, "production": v.production, "source": v.source, "apps": apps, "error": v.error })
                    })
                    .collect();
                Ok(pretty(&json!({ "repo": service.repo, "branch": service.branch, "head": builds.head, "environments": list })))
            }
            "environment_builds" => Ok(pretty(&json!(self.environments.builds(&settings, &service).await))),
            "environment_logs" => {
                let mut query = arguments.clone();
                query.as_object_mut().ok_or("argumentos inválidos")?.remove("repo");
                query["minutes"] = json!(arguments["minutes"].as_u64().unwrap_or(60).min(env::MAX_LOG_MINUTES.into()));
                query["limit"] = json!(arguments["limit"].as_u64().unwrap_or(100).min(env::MAX_LOG_LINES as u64));
                let query: LogQuery = serde_json::from_value(query).map_err(|e| format!("argumentos inválidos: {e}"))?;
                let page = self.environments.logs(&settings, &service, query).await?;
                if page.lines.is_empty() {
                    return Ok("nenhuma linha no período".into());
                }
                let lines = page.lines.iter().map(|l| {
                    let at = l.at.map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)).unwrap_or_default();
                    [at.as_str(), &l.level, &l.origin, &l.text].into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ")
                });
                let more = if page.more { "\n(há mais linhas; estreite o período ou o texto)" } else { "" };
                Ok(lines.collect::<Vec<_>>().join("\n") + more)
            }
            other => Err(format!("ferramenta desconhecida: {other}")),
        }
    }
}

impl ToolSource for EnvironmentsSource {
    fn id(&self) -> String {
        "environments".into()
    }

    fn trusted(&self) -> bool {
        true
    }

    fn catalog(&self) -> BoxFuture<'_, Result<SourceCatalog, String>> {
        Box::pin(async {
            let tools = ENVIRONMENT_TOOLS
                .iter()
                .map(|tool| json!({ "name": tool.name, "description": tool.doc, "inputSchema": input_schema(tool) }))
                .collect();
            Ok(SourceCatalog { instructions: Some(ENVIRONMENT_INSTRUCTIONS.to_owned()), tools, ..Default::default() })
        })
    }

    fn call<'a>(&'a self, tool: &'a str, arguments: &'a Value) -> BoxFuture<'a, Result<Value, String>> {
        Box::pin(async move {
            let outcome = self.answer(tool, arguments).await;
            let is_error = outcome.is_err();
            Ok(text_result(outcome.unwrap_or_else(|e| e), is_error))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> EnvironmentSettings {
        let env = |name: &str, production: bool| Environment {
            name: name.into(),
            production,
            argocd_project: format!("{name}-{{product}}"),
            deploy_value: name.into(),
            aws_profile: "perfil".into(),
            ..Environment::default()
        };
        EnvironmentSettings { argocd: true, aws: true, environments: vec![env("teste", false), env("prod", true)], ..EnvironmentSettings::default() }
    }

    fn service() -> CaseService {
        CaseService { repo: "org/app".into(), branch: "bugfix/ab-1".into(), image: "org/app".into(), product: "loja".into() }
    }

    /// Uma CLI falsa que anota cada chamada em `calls` e responde com `body`.
    fn fake(dir: &Path, name: &'static str, body: &str) -> (Environments, PathBuf) {
        let calls = dir.join("calls");
        let bin = av_fake_cli::sh(&dir.join(name), &format!("echo \"$*\" >> '{}'\n{body}", av_fake_cli::sh_path(&calls)));
        (Environments::with_binaries(HashMap::from([(name, av_fake_cli::program(&bin))])), calls)
    }

    #[tokio::test]
    async fn imagens_do_argocd_parecidas_com_o_repositorio_vem_com_o_produto() {
        let dir = tempfile::tempdir().unwrap();
        let apps = r#"[{"metadata":{"name":"app-teste"},"spec":{"project":"teste-loja"},"status":{"summary":{"images":["reg.io/org/app:1-8a8baa59"]}}},{"metadata":{"name":"outro"},"spec":{"project":"teste-rh"},"status":{"summary":{"images":["reg.io/rh/folha:2"]}}}]"#;
        let body = format!("case \"$1 $2\" in\n  'proj list') printf 'teste-loja\\nteste-rh\\nprod-loja\\n' ;;\n  *) echo '{apps}' ;;\nesac");
        let (envs, calls) = fake(dir.path(), "argocd", &body);
        let found = envs.image_suggestions(&settings(), "dono/app").await;
        assert_eq!(found.error, None);
        assert_eq!(found.images.len(), 1, "{:?}", found.images);
        let image = &found.images[0];
        assert_eq!((image.image.as_str(), image.product.as_str(), image.environment.as_str(), image.exact), ("org/app", "loja", "teste", true));
        // Só os projetos do ambiente escolhido vão no pedido dos apps.
        let lines = std::fs::read_to_string(&calls).unwrap();
        assert!(lines.contains("--project=teste-loja --project=teste-rh") && !lines.contains("--project=prod-loja"), "{lines}");

        let dir = tempfile::tempdir().unwrap();
        let (envs, _) = fake(dir.path(), "argocd", "echo 'code = Unauthenticated desc = invalid session' >&2; exit 20");
        let found = envs.image_suggestions(&settings(), "dono/app").await;
        assert!(found.images.is_empty() && found.login.as_deref().is_some_and(|l| l.starts_with("argocd login")), "{found:?}");
        let off = EnvironmentSettings { argocd: false, ..settings() };
        assert!(envs.image_suggestions(&off, "dono/app").await.error.is_some_and(|e| e.contains("desligado")));
    }

    #[tokio::test]
    async fn branches_do_github_so_leem() {
        let dir = tempfile::tempdir().unwrap();
        let (envs, calls) = fake(dir.path(), "gh", "printf 'feat/x\\nmain\\n'");
        let found = envs.remote_branches("dono/app").await;
        assert_eq!(found.branches, ["main", "feat/x"]);
        assert!(std::fs::read_to_string(&calls).unwrap().starts_with("api repos/dono/app/branches"));
    }

    #[tokio::test]
    async fn lista_do_argocd_fica_em_memoria_e_reler_busca_de_novo() {
        let dir = tempfile::tempdir().unwrap();
        let (envs, calls) = fake(dir.path(), "argocd", r#"echo '[{"metadata":{"name":"app-teste"},"spec":{"project":"teste-loja"},"status":{"summary":{"images":["x/org/app:1-8a8baa59"]},"health":{"status":"Healthy"}}}]'"#);
        let found = envs.versions(&settings(), &service(), false).await;
        assert_eq!((found[0].apps[0].version.as_str(), found[0].can_deploy), ("1-8a8baa59", true));
        assert!(found[1].apps.is_empty() && found[1].error.is_none() && !found[1].can_deploy);
        envs.versions(&settings(), &service(), false).await;
        // Os projetos de todos os ambientes vão num pedido só.
        let lines = || std::fs::read_to_string(&calls).unwrap().lines().map(str::to_owned).collect::<Vec<_>>();
        assert!(lines().len() == 1 && lines()[0].contains("--project=prod-loja --project=teste-loja"), "{:?}", lines());
        envs.versions(&settings(), &service(), true).await;
        assert_eq!(lines().len(), 2);
        let dir = tempfile::tempdir().unwrap();
        let (envs, _) = fake(dir.path(), "argocd", "echo 'code = Unauthenticated desc = invalid session' >&2; exit 20");
        let found = envs.versions(&settings(), &service(), false).await;
        assert!(found[0].error.as_ref().unwrap().contains("argocd login"), "{:?}", found[0].error);
    }

    #[tokio::test]
    async fn envio_vai_com_o_branch_e_producao_nunca_chega_a_cli() {
        let dir = tempfile::tempdir().unwrap();
        let (envs, calls) = fake(dir.path(), "gh", "exit 0");
        envs.deploy(&settings(), &service(), "teste").await.unwrap();
        envs.snapshot(&settings(), &service()).await.unwrap();
        assert!(envs.deploy(&settings(), &service(), "prod").await.unwrap_err().contains("produção"));
        assert_eq!(
            std::fs::read_to_string(&calls).unwrap().lines().collect::<Vec<_>>(),
            ["workflow run cd.yaml -R org/app --ref bugfix/ab-1 -f environment=teste", "workflow run package.yaml -R org/app --ref bugfix/ab-1"]
        );
    }

    #[tokio::test]
    async fn detectar_sugere_pelos_projetos_e_diz_o_que_falhou() {
        let dir = tempfile::tempdir().unwrap();
        let (envs, calls) = fake(dir.path(), "argocd", "printf 'teste-loja\\nteste-pagamentos\\n'");
        let on = EnvironmentSettings { argocd: true, aws: false, opensearch: false, ..settings() };
        let found = envs.detect(&on).await.unwrap();
        assert_eq!((found.environments.len(), found.environments[0].argocd_project.as_str(), found.errors.len()), (1, "teste-{product}", 0));
        assert!(std::fs::read_to_string(&calls).unwrap().starts_with("proj list -o name"));
        assert!(envs.detect(&EnvironmentSettings { argocd: false, ..on.clone() }).await.is_err());
        let dir = tempfile::tempdir().unwrap();
        let (envs, _) = fake(dir.path(), "argocd", "echo 'code = Unauthenticated' >&2; exit 20");
        let found = envs.detect(&on).await.unwrap();
        assert!(found.environments.is_empty() && found.errors[0].contains("argocd login"), "{found:?}");
    }

    #[tokio::test]
    async fn teste_da_aws_sem_perfil_escolhido_diz_os_que_existem() {
        let dir = tempfile::tempdir().unwrap();
        let (envs, calls) = fake(dir.path(), "aws", "printf 'time-prod\\ntime-dev\\n\\n'");
        assert_eq!(envs.aws_profiles().await.unwrap(), ["time-dev", "time-prod"]);
        let mut settings = settings();
        settings.environments.iter_mut().for_each(|e| e.aws_profile.clear());
        let error = envs.test(Connector::Aws, &settings).await.unwrap_err();
        assert!(error.contains("time-dev, time-prod") && error.contains("Perfil da AWS"), "{error}");
        assert!(std::fs::read_to_string(&calls).unwrap().lines().all(|l| l == "configure list-profiles"));
    }

    #[tokio::test]
    async fn logs_da_aws_so_usam_a_leitura() {
        let dir = tempfile::tempdir().unwrap();
        let (envs, calls) = fake(dir.path(), "aws", r#"echo '{"events":[{"timestamp":1,"message":"erro","logStreamName":"s"}]}'"#);
        let query = |group: &str| LogQuery {
            source: LogSource::Aws, environment: "teste".into(), text: "erro".into(), minutes: 5, limit: 10, errors_only: false, app: String::new(), group: group.into(),
        };
        let page = envs.logs(&settings(), &service(), query("/aws/lambda/a")).await.unwrap();
        assert!(page.lines[0].text == "erro" && page.command.contains("--profile perfil"), "{}", page.command);
        assert!(envs.logs(&settings(), &service(), query("--endpoint-url=x")).await.is_err());
        let text = std::fs::read_to_string(&calls).unwrap();
        assert!(text.starts_with("logs filter-log-events --log-group-name /aws/lambda/a") && text.lines().count() == 1, "{text}");
    }

    #[tokio::test]
    async fn postman_roda_com_o_segredo_fora_do_argv_e_do_relatorio() {
        let dir = tempfile::tempdir().unwrap();
        // Como o de verdade: sai com 1 quando um teste falha, e grava o relatório com o token nos cabeçalhos.
        let (envs, calls) = fake(dir.path(), "postman", r#"grep -q s3gr3do "$5" || exit 9
printf '%s' '{"run":{"executions":[{"requestExecuted":{"name":"CT-01","method":"GET","headers":[{"value":"s3gr3do"}],"url":{"protocol":"http","host":["h"],"path":["p"]}},"response":{"code":500},"tests":[{"name":"200","status":"failed","error":{"message":"veio s3gr3do"}}]}]}}' > "$9"
exit 1"#);
        let run = |secret: &str| PostmanRun {
            title: "Itens".into(),
            collection: r#"{"info":{},"item":[]}"#.into(),
            environment: None,
            secret: Some(("token".into(), crate::vault::Secret::new(secret))),
        };
        let report = envs.postman(run("s3gr3do"), || false).await.unwrap();
        assert_eq!((report.failed, report.requests[0].tests[0].error.as_deref()), (1, Some("veio ***")));
        let text = std::fs::read_to_string(&calls).unwrap();
        assert!(!text.contains("s3gr3do"));
        // A pasta com o token não fica para trás, nem com a coleção cancelada.
        let used = PathBuf::from(text.split(' ').nth(2).unwrap());
        assert!(!used.exists());
        assert_eq!(envs.postman(run("s3gr3do"), || true).await.unwrap_err(), "cancelado");
    }
}
