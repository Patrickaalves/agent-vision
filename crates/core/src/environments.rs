//! Deploy e ambientes (ADR 0056): a configuração dos conectores (ArgoCD, AWS, OpenSearch e Postman), os pedidos que
//! vão para cada um e a leitura do que devolvem. Puro: quem abre processo e fala com a rede é o `environments.rs` do
//! daemon.
//!
//! - **Nada vem preenchido.** Nome de ambiente, projeto, índice, perfil e endereço são do usuário e ficam só em
//!   `settings` (`environments`); nenhum entra no código. O que muda por produto usa a marca `{product}`.
//! - **O que vai para o argv é conferido aqui**, na gravação: nada começa por `-` nem tem espaço ou sintaxe de shell.
//! - **Pedido não é entrega.** O deploy que o usuário pede é uma execução na esteira; a versão que está no ar é só a
//!   que o ArgoCD (ou o log do ambiente) mostra, e é ligada ao commit pelo SHA dentro da tag ([`has_commit`]).
//! - **Ambiente de produção é só consulta**: [`deploy_target`] o recusa.
//! - O relatório do Postman perde cabeçalhos, corpos e query string ([`postman_report`]): é neles que moram os segredos.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use chrono::{DateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const SETTINGS_KEY: &str = "environments";
pub const MAX_SERVICES: usize = 20;
const MAX_ENVIRONMENTS: usize = 60;
const MAX_FIELD: usize = 200;
/// Linhas de log por consulta.
pub const MAX_LOG_LINES: usize = 500;
/// O período máximo de uma consulta de log, em minutos (7 dias).
pub const MAX_LOG_MINUTES: u32 = 7 * 24 * 60;
/// Caracteres guardados de cada linha de log.
const MAX_LINE: usize = 4_000;
pub(crate) const PRODUCT: &str = "{product}";

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum Connector {
    Argocd,
    Aws,
    Opensearch,
    Postman,
}

impl Connector {
    pub const ALL: [Self; 4] = [Self::Argocd, Self::Aws, Self::Opensearch, Self::Postman];

    /// A CLI e a variável que troca o caminho dela; o OpenSearch é só um endereço.
    pub fn cli(self) -> Option<(&'static str, &'static str)> {
        match self {
            Self::Argocd => Some(("argocd", "AV_ARGOCD_BIN")),
            Self::Aws => Some(("aws", "AV_AWS_BIN")),
            Self::Postman => Some(("postman", "AV_POSTMAN_BIN")),
            Self::Opensearch => None,
        }
    }
}

// ------------------------------------------------------------------- configuração

/// A configuração dos conectores, dos ambientes e da esteira. Tudo desligado e vazio até o usuário preencher.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(default)]
pub struct EnvironmentSettings {
    pub argocd: bool,
    /// Servidor do ArgoCD; vazio, vale o contexto atual da CLI.
    pub argocd_server: String,
    pub aws: bool,
    pub opensearch: bool,
    /// Endereço do OpenSearch Dashboards (ou Kibana).
    pub opensearch_url: String,
    pub postman: bool,
    pub environments: Vec<Environment>,
    pub pipeline: Pipeline,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(default)]
pub struct Environment {
    pub name: String,
    /// Produção só se consulta: o envio é recusado.
    pub production: bool,
    /// O projeto do ArgoCD que guarda os apps deste ambiente; aceita `{product}`.
    pub argocd_project: String,
    /// O valor que a esteira recebe para enviar a este ambiente; vazio, não dá para enviar.
    pub deploy_value: String,
    /// O índice dos logs no OpenSearch; aceita `{product}` e `*`.
    pub log_index: String,
    pub aws_profile: String,
    /// Vazia: a do perfil.
    pub aws_region: String,
}

/// Os workflows do GitHub Actions que geram a imagem e a enviam.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(default)]
pub struct Pipeline {
    pub snapshot_workflow: String,
    pub deploy_workflow: String,
    /// O nome da entrada do workflow de envio que recebe o ambiente.
    pub deploy_input: String,
}

impl Default for Pipeline {
    fn default() -> Self {
        Self { snapshot_workflow: "package.yaml".into(), deploy_workflow: "cd.yaml".into(), deploy_input: "environment".into() }
    }
}

/// Um serviço que o chamado mexe: de onde a imagem sai e como achá-la nos ambientes.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(default)]
pub struct CaseService {
    /// `dono/repositório` no GitHub.
    pub repo: String,
    pub branch: String,
    /// A imagem sem a tag (`org/nome`).
    pub image: String,
    /// O que entra em `{product}` na configuração dos ambientes.
    pub product: String,
}

fn word(text: &str, extra: &str) -> bool {
    !text.starts_with('-') && text.chars().count() <= MAX_FIELD && text.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

/// Confere um campo opcional: vazio passa.
fn field(text: &mut String, what: &str, extra: &str) -> Result<(), String> {
    *text = text.trim().to_owned();
    let probe = text.replace(PRODUCT, "x");
    if probe.is_empty() || word(&probe, extra) { Ok(()) } else { Err(format!("{what} inválido: {text}")) }
}

impl EnvironmentSettings {
    pub fn normalized(mut self) -> Result<Self, String> {
        field(&mut self.argocd_server, "servidor do ArgoCD", ".-_:/")?;
        self.opensearch_url = self.opensearch_url.trim().trim_end_matches('/').to_owned();
        let url = &self.opensearch_url;
        // O endereço só pode ser a raiz: caminho e consulta são montados aqui, e usuário no endereço seria segredo.
        let host = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"));
        if !url.is_empty() && !host.is_some_and(|host| !host.is_empty() && word(host, ".-:/_")) {
            return Err("o endereço do OpenSearch precisa começar com https:// ou http://, sem usuário, consulta ou espaço".into());
        }
        if self.opensearch && url.is_empty() {
            return Err("informe o endereço do OpenSearch".into());
        }
        if self.environments.len() > MAX_ENVIRONMENTS {
            return Err(format!("no máximo {MAX_ENVIRONMENTS} ambientes"));
        }
        let mut names = HashSet::new();
        for env in &mut self.environments {
            env.name = env.name.trim().to_owned();
            if env.name.is_empty() || env.name.chars().count() > 60 || env.name.chars().any(char::is_control) {
                return Err("todo ambiente precisa de um nome de até 60 caracteres".into());
            }
            if !names.insert(env.name.to_lowercase()) {
                return Err(format!("há dois ambientes com o nome {}", env.name));
            }
            field(&mut env.argocd_project, "projeto do ArgoCD", "-_.")?;
            field(&mut env.deploy_value, "valor do envio", "-_./")?;
            field(&mut env.log_index, "índice", "-_.*,")?;
            field(&mut env.aws_profile, "perfil da AWS", "-_.@")?;
            field(&mut env.aws_region, "região da AWS", "-")?;
            // Um índice só de curingas varreria o servidor inteiro.
            if env.log_index.split(',').any(|index| !index.is_empty() && !index.chars().any(|c| c.is_ascii_alphanumeric())) {
                return Err(format!("o índice de {} é amplo demais", env.name));
            }
        }
        let pipeline = &mut self.pipeline;
        for (text, what) in [(&mut pipeline.snapshot_workflow, "workflow da snapshot"), (&mut pipeline.deploy_workflow, "workflow do envio")] {
            field(text, what, "-_.")?;
            if !text.is_empty() && !text.ends_with(".yml") && !text.ends_with(".yaml") {
                return Err(format!("o {what} é o nome do arquivo, como package.yaml"));
            }
        }
        field(&mut pipeline.deploy_input, "nome da entrada do envio", "-_")?;
        Ok(self)
    }

    pub fn on(&self, connector: Connector) -> bool {
        match connector {
            Connector::Argocd => self.argocd,
            Connector::Aws => self.aws,
            Connector::Opensearch => self.opensearch,
            Connector::Postman => self.postman,
        }
    }

    pub fn environment(&self, name: &str) -> Result<&Environment, String> {
        self.environments.iter().find(|env| env.name == name).ok_or_else(|| format!("o ambiente {name} não está na configuração"))
    }
}

/// O ambiente para onde o usuário pode enviar, com o valor que a esteira recebe.
pub fn deploy_target<'a>(settings: &'a EnvironmentSettings, name: &str) -> Result<&'a str, String> {
    let env = settings.environment(name)?;
    if env.production {
        return Err(format!("{name} é produção: por aqui só dá para consultar"));
    }
    if env.deploy_value.is_empty() || settings.pipeline.deploy_workflow.is_empty() || settings.pipeline.deploy_input.is_empty() {
        return Err(format!("falta configurar como a esteira envia para {name}"));
    }
    Ok(&env.deploy_value)
}

/// O nome é de produção: marcado assim, o ambiente só se consulta.
fn is_production(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("prod") || matches!(name.as_str(), "prd" | "live")
}

/// O padrão dos índices de log, quando vários produtos seguem `<prefixo>-<produto>-<data>`.
fn log_pattern(indices: &[String]) -> Option<String> {
    let mut prefixes: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for index in indices {
        let Some(date) = index.match_indices("-2").map(|(at, _)| at).find(|at| index[at + 1..].bytes().take(4).filter(u8::is_ascii_digit).count() == 4) else { continue };
        if let Some((prefix, product)) = index[..date].split_once('-')
            && !prefix.is_empty()
            && !product.is_empty()
        {
            prefixes.entry(prefix).or_default().insert(product);
        }
    }
    let (prefix, products) = prefixes.into_iter().max_by_key(|(_, products)| products.len())?;
    (products.len() >= 3).then(|| format!("{prefix}-{PRODUCT}-*"))
}

/// Os ambientes que os nomes de fora sugerem, para o usuário revisar: os projetos do ArgoCD no formato
/// `<ambiente>-<produto>`, o perfil da AWS com um pedaço que começa pelo nome do ambiente e os índices de log, que entram
/// no de produção. O valor da esteira fica vazio de propósito: só o workflow sabe qual é, e sem ele não há envio.
pub fn suggest_environments(projects: &[String], profiles: &[String], indices: &[String]) -> Vec<Environment> {
    let groups: BTreeSet<&str> = projects.iter().filter_map(|p| p.split_once('-')).filter(|(env, product)| !env.is_empty() && !product.is_empty()).map(|(env, _)| env).collect();
    let mut found: Vec<Environment> = groups
        .into_iter()
        .map(|env| Environment { name: env.into(), production: is_production(env), argocd_project: format!("{env}-{PRODUCT}"), ..Environment::default() })
        .collect();
    let logs = log_pattern(indices);
    let pieces = |profile: &str| profile.split(['-', '_', '.', '@']).map(str::to_ascii_lowercase).collect::<Vec<_>>();
    if !found.iter().any(|e| e.production) && (logs.is_some() || profiles.iter().any(|p| pieces(p).iter().any(|w| is_production(w)))) {
        found.push(Environment { name: "prod".into(), production: true, ..Environment::default() });
    }
    for env in &mut found {
        let name = env.name.to_ascii_lowercase();
        let mut matching = profiles.iter().filter(|p| name.len() >= 3 && pieces(p).iter().any(|w| w.starts_with(&name)));
        // Dois perfis para o mesmo nome: quem escolhe é o usuário.
        if let (Some(profile), None) = (matching.next(), matching.next()) {
            env.aws_profile = profile.clone();
        }
        if env.production {
            env.log_index = logs.clone().unwrap_or_default();
        }
    }
    found.truncate(MAX_ENVIRONMENTS);
    found
}

/// O que deu para descobrir, e o motivo de cada fonte que não respondeu.
#[derive(Clone, Debug, Default, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct DetectedEnvironments {
    pub environments: Vec<Environment>,
    pub errors: Vec<String>,
}

/// Troca `{product}` pelo produto do serviço.
pub fn expand(text: &str, service: &CaseService) -> Result<String, String> {
    if text.contains(PRODUCT) && service.product.is_empty() {
        return Err("falta o produto do serviço, que a configuração deste ambiente pede".into());
    }
    Ok(text.replace(PRODUCT, &service.product))
}

pub fn clean_services(services: Vec<CaseService>) -> Result<Vec<CaseService>, String> {
    if services.len() > MAX_SERVICES {
        return Err(format!("no máximo {MAX_SERVICES} serviços por chamado"));
    }
    let mut out: Vec<CaseService> = Vec::new();
    for mut service in services {
        let repo = service.repo.trim().trim_start_matches("https://github.com/").trim_end_matches('/').trim_end_matches(".git").to_owned();
        let valid = repo.split_once('/').is_some_and(|(owner, name)| {
            !owner.is_empty() && word(owner, "-_") && word(name, "-_.") && !matches!(name, "" | "." | "..")
        });
        if !valid {
            return Err(format!("repositório inválido: {repo} (use dono/repositório)"));
        }
        service.repo = repo;
        service.branch = service.branch.trim().to_owned();
        if !valid_branch(&service.branch) {
            return Err(format!("branch inválido: {}", service.branch));
        }
        field(&mut service.image, "imagem", "-_./")?;
        field(&mut service.product, "produto", "-_")?;
        if out.iter().any(|s| s.repo == service.repo && s.branch == service.branch && s.image == service.image) {
            return Err(format!("{} está repetido", service.repo));
        }
        out.push(service);
    }
    Ok(out)
}

fn valid_branch(name: &str) -> bool {
    !name.is_empty() && word(name, "-_./+#") && !name.starts_with('/') && !name.ends_with('/') && !name.contains("..")
}

// ------------------------------------------------------------------- esteira

/// Uma execução da esteira.
#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PipelineRun {
    #[ts(type = "number")]
    pub id: u64,
    pub title: String,
    /// `queued`, `in_progress`, `completed`...
    pub status: String,
    /// `success`, `failure`...; vazio enquanto roda.
    pub conclusion: String,
    pub sha: String,
    pub url: String,
    pub created_at: Option<DateTime<Utc>>,
    /// A tag da imagem que a execução gerou, quando o log dela diz.
    pub tag: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct Builds {
    pub snapshots: Vec<PipelineRun>,
    pub deploys: Vec<PipelineRun>,
    /// O último commit do branch no GitHub.
    pub head: Option<String>,
    /// Por que uma das listas não veio.
    pub errors: Vec<String>,
}

/// A saída de `gh run list --json databaseId,displayTitle,status,conclusion,headSha,url,createdAt`.
pub fn parse_runs(json: &str) -> Result<Vec<PipelineRun>, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Raw {
        database_id: u64,
        #[serde(default)]
        display_title: String,
        #[serde(default)]
        status: String,
        #[serde(default)]
        conclusion: Option<String>,
        #[serde(default)]
        head_sha: String,
        #[serde(default)]
        url: String,
        created_at: Option<DateTime<Utc>>,
    }
    let raw: Vec<Raw> = serde_json::from_str(json).map_err(|e| format!("resposta inesperada do gh: {e}"))?;
    Ok(raw
        .into_iter()
        .map(|run| PipelineRun {
            id: run.database_id,
            title: clip(&run.display_title, MAX_FIELD),
            status: run.status,
            conclusion: run.conclusion.unwrap_or_default(),
            sha: run.head_sha,
            // Só o endereço do GitHub vira link na tela.
            url: if run.url.starts_with("https://") { run.url } else { String::new() },
            created_at: run.created_at,
            tag: None,
        })
        .collect())
}

/// A tag que o log da esteira diz ter gerado para o commit: `<imagem>:<tag com o SHA>`.
pub fn tag_in_log(log: &str, image: &str, sha: &str) -> Option<String> {
    let start = format!("{image}:");
    log.lines().rev().find_map(|line| {
        let (_, rest) = line.split_once(&start)?;
        let tag: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || "-_.".contains(*c)).take(128).collect();
        has_commit(&tag, sha).then_some(tag)
    })
}

/// Se a tag foi gerada pelo commit: um pedaço dela, de 7 letras ou mais, é o começo do SHA.
pub fn has_commit(tag: &str, sha: &str) -> bool {
    tag.split(['-', '_', '.', '+']).any(|part| part.len() >= 7 && part.len() <= sha.len() && sha.as_bytes()[..part.len()].eq_ignore_ascii_case(part.as_bytes()))
}

// ------------------------------------------------------------------- versões

/// Um app que roda a imagem num ambiente.
#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct RunningApp {
    /// O app do ArgoCD; vazio quando a versão saiu do log.
    pub name: String,
    pub namespace: String,
    pub version: String,
    pub sync: String,
    pub health: String,
    pub deployed_at: Option<DateTime<Utc>>,
    /// Pods com esta versão, quando a fonte é o log.
    #[ts(type = "number | null")]
    pub pods: Option<u64>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum VersionSource {
    Argocd,
    /// O que escreveu log nos últimos minutos. Não mostra saúde nem data do envio.
    Logs,
    /// Nada configurado para saber.
    None,
}

#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct EnvironmentVersions {
    pub environment: String,
    pub production: bool,
    /// Se dá para enviar por aqui.
    pub can_deploy: bool,
    pub source: VersionSource,
    pub apps: Vec<RunningApp>,
    pub error: Option<String>,
    pub read_at: DateTime<Utc>,
}

/// O que fica em memória de cada app do ArgoCD: a lista de um projeto passa de 10 MB, e isto é quase nada dela.
#[derive(Clone, Debug, PartialEq)]
pub struct ArgoApp {
    pub name: String,
    pub project: String,
    pub namespace: String,
    pub images: Vec<String>,
    pub sync: String,
    pub health: String,
    pub deployed_at: Option<DateTime<Utc>>,
}

/// A saída de `argocd app list -o json`.
pub fn parse_argo_apps(json: &[u8]) -> Result<Vec<ArgoApp>, String> {
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct App {
        metadata: Meta,
        spec: Spec,
        status: Status,
    }
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Meta {
        name: String,
    }
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Spec {
        project: String,
        destination: Destination,
    }
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Destination {
        namespace: String,
    }
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Status {
        summary: Summary,
        sync: State,
        health: State,
        history: Vec<Entry>,
    }
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Summary {
        images: Vec<String>,
    }
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct State {
        status: String,
    }
    #[derive(Default, Deserialize)]
    #[serde(default, rename_all = "camelCase")]
    struct Entry {
        deployed_at: Option<DateTime<Utc>>,
    }
    let apps: Option<Vec<App>> = serde_json::from_slice(json).map_err(|e| format!("resposta inesperada do argocd: {e}"))?;
    Ok(apps
        .unwrap_or_default()
        .into_iter()
        .map(|app| ArgoApp {
            name: app.metadata.name,
            project: app.spec.project,
            namespace: app.spec.destination.namespace,
            images: app.status.summary.images,
            sync: app.status.sync.status,
            health: app.status.health.status,
            deployed_at: app.status.history.iter().filter_map(|h| h.deployed_at).max(),
        })
        .collect())
}

/// A tag de `reference` (`registro/org/nome:tag`), se ela for da imagem `image`.
fn tag_of<'a>(reference: &'a str, image: &str) -> Option<&'a str> {
    let reference = reference.split('@').next().unwrap_or(reference);
    let name_at = reference.rfind('/').map_or(0, |at| at + 1);
    let colon = name_at + reference[name_at..].find(':')?;
    let (name, tag) = (&reference[..colon], &reference[colon + 1..]);
    (!image.is_empty() && (name == image || name.ends_with(&format!("/{image}")))).then_some(tag)
}

pub fn running_apps(apps: &[ArgoApp], project: &str, image: &str) -> Vec<RunningApp> {
    let mut out: Vec<RunningApp> = apps
        .iter()
        .filter(|app| app.project == project)
        .flat_map(|app| {
            let tags: HashSet<&str> = app.images.iter().filter_map(|reference| tag_of(reference, image)).collect();
            tags.into_iter().map(|tag| RunningApp {
                name: app.name.clone(),
                namespace: app.namespace.clone(),
                version: tag.to_owned(),
                sync: app.sync.clone(),
                health: app.health.clone(),
                deployed_at: app.deployed_at,
                pods: None,
            })
        })
        .collect();
    out.sort_by(|a, b| (&a.name, &a.version).cmp(&(&b.name, &b.version)));
    out
}

// ------------------------------------------------------------------- logs

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum LogSource {
    Argocd,
    Opensearch,
    Aws,
}

#[derive(Clone, Debug, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(deny_unknown_fields)]
pub struct LogQuery {
    pub source: LogSource,
    pub environment: String,
    /// Só as linhas com este texto.
    #[serde(default)]
    pub text: String,
    pub minutes: u32,
    #[serde(default = "default_lines")]
    pub limit: u32,
    /// Só erros (OpenSearch).
    #[serde(default)]
    pub errors_only: bool,
    /// O app do ArgoCD.
    #[serde(default)]
    pub app: String,
    /// O grupo de log da AWS.
    #[serde(default)]
    pub group: String,
}

fn default_lines() -> u32 {
    200
}

impl LogQuery {
    pub fn normalized(mut self) -> Result<Self, String> {
        self.minutes = self.minutes.clamp(1, MAX_LOG_MINUTES);
        self.limit = self.limit.clamp(1, MAX_LOG_LINES as u32);
        self.text = self.text.trim().to_owned();
        if self.text.chars().count() > MAX_FIELD || self.text.chars().any(char::is_control) {
            return Err(format!("o texto da busca tem no máximo {MAX_FIELD} caracteres, numa linha"));
        }
        self.app = self.app.trim().to_owned();
        self.group = self.group.trim().to_owned();
        match self.source {
            LogSource::Argocd if self.app.is_empty() || !word(&self.app, "-_./") => Err("escolha o app do ArgoCD".into()),
            LogSource::Aws if self.group.is_empty() || !word(&self.group, "-_./#") => Err("escolha o grupo de log da AWS".into()),
            _ => Ok(self),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct LogLine {
    pub at: Option<DateTime<Utc>>,
    pub level: String,
    /// O pod ou o stream.
    pub origin: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct LogPage {
    /// Da mais antiga para a mais nova.
    pub lines: Vec<LogLine>,
    /// Há mais do que coube.
    pub more: bool,
    /// A consulta, para repetir fora do app. Sem credencial: as CLIs usam o login delas.
    pub command: String,
}

fn line(at: Option<DateTime<Utc>>, level: &str, origin: &str, text: &str) -> LogLine {
    LogLine { at, level: level.to_lowercase(), origin: origin.to_owned(), text: crate::redaction::redact(&clip(text.trim_end(), MAX_LINE)) }
}

/// O corpo do `_search` das linhas da imagem, das mais novas para as mais antigas.
pub fn search_body(query: &LogQuery, image: &str) -> Value {
    let mut filter = vec![
        json!({ "range": { "@timestamp": { "gte": format!("now-{}m", query.minutes) } } }),
        json!({ "wildcard": { "kubernetes.container_image.keyword": format!("*{image}:*") } }),
    ];
    if !query.text.is_empty() {
        filter.push(json!({ "match_phrase": { "log": query.text } }));
    }
    if query.errors_only {
        filter.push(json!({ "match": { "level": "error" } }));
    }
    json!({
        "size": query.limit,
        "timeout": "25s",
        "sort": [{ "@timestamp": "desc" }],
        "_source": ["@timestamp", "level", "log", "kubernetes.pod_name", "kubernetes.container_image"],
        "query": { "bool": { "filter": filter } },
    })
}

/// O corpo do `_search` que conta os pods de cada versão que escreveu log há pouco.
pub fn versions_body(image: &str) -> Value {
    json!({
        "size": 0,
        "track_total_hits": false,
        "timeout": "25s",
        "query": { "bool": { "filter": [
            { "range": { "@timestamp": { "gte": "now-15m" } } },
            { "wildcard": { "kubernetes.container_image.keyword": format!("*{image}:*") } },
        ] } },
        "aggs": { "images": {
            "terms": { "field": "kubernetes.container_image.keyword", "size": 20 },
            "aggs": { "pods": { "cardinality": { "field": "kubernetes.pod_name.keyword" } } },
        } },
    })
}

/// O motivo do OpenSearch, quando a resposta é um erro.
fn search_error(value: &Value) -> Option<String> {
    let error = value.get("error")?;
    let reason = error["root_cause"][0]["reason"].as_str().or_else(|| error["reason"].as_str()).or_else(|| error.as_str()).unwrap_or("erro sem motivo");
    Some(format!("o OpenSearch recusou a busca: {}", clip(reason, 300)))
}

pub fn parse_search(value: &Value, limit: usize) -> Result<(Vec<LogLine>, bool), String> {
    if let Some(error) = search_error(value) {
        return Err(error);
    }
    let hits = value["hits"]["hits"].as_array().ok_or("resposta inesperada do OpenSearch")?;
    let mut lines: Vec<LogLine> = hits
        .iter()
        .map(|hit| {
            let source = &hit["_source"];
            let at = source["@timestamp"].as_str().and_then(|t| t.parse().ok());
            let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
            line(at, &text(&source["level"]), &text(&source["kubernetes"]["pod_name"]), &text(&source["log"]))
        })
        .collect();
    lines.reverse();
    let total = value["hits"]["total"]["value"].as_u64().or_else(|| value["hits"]["total"].as_u64()).unwrap_or_default();
    Ok((lines, total as usize > limit.min(hits.len().max(1)) || value["timed_out"].as_bool() == Some(true)))
}

pub fn parse_versions(value: &Value, image: &str) -> Result<Vec<RunningApp>, String> {
    if let Some(error) = search_error(value) {
        return Err(error);
    }
    let buckets = value["aggregations"]["images"]["buckets"].as_array().map(Vec::as_slice).unwrap_or_default();
    let mut found: BTreeMap<String, u64> = BTreeMap::new();
    for bucket in buckets {
        if let Some(tag) = bucket["key"].as_str().and_then(|key| tag_of(key, image)) {
            *found.entry(tag.to_owned()).or_default() += bucket["pods"]["value"].as_u64().unwrap_or_default();
        }
    }
    Ok(found
        .into_iter()
        .map(|(version, pods)| RunningApp {
            name: String::new(),
            namespace: String::new(),
            version,
            sync: String::new(),
            health: String::new(),
            deployed_at: None,
            pods: Some(pods),
        })
        .collect())
}

/// O padrão do CloudWatch para «a linha tem este texto»: entre aspas, sem sintaxe de filtro.
pub fn aws_pattern(text: &str) -> String {
    format!("\"{}\"", text.replace(['"', '\\'], " "))
}

/// A saída de `aws logs filter-log-events --output json`.
pub fn parse_aws_events(json: &str) -> Result<(Vec<LogLine>, bool), String> {
    #[derive(Deserialize)]
    struct Page {
        #[serde(default)]
        events: Vec<Event>,
        #[serde(default, rename = "NextToken")]
        next: Option<Value>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Event {
        #[serde(default)]
        timestamp: i64,
        #[serde(default)]
        message: String,
        #[serde(default)]
        log_stream_name: String,
    }
    let page: Page = serde_json::from_str(json).map_err(|e| format!("resposta inesperada da AWS: {e}"))?;
    let lines = page.events.iter().map(|e| line(Utc.timestamp_millis_opt(e.timestamp).single(), "", &e.log_stream_name, &e.message)).collect();
    Ok((lines, page.next.is_some_and(|next| !next.is_null())))
}

pub fn parse_aws_groups(json: &str) -> Result<Vec<String>, String> {
    let value: Value = serde_json::from_str(json).map_err(|e| format!("resposta inesperada da AWS: {e}"))?;
    Ok(value["logGroups"].as_array().into_iter().flatten().filter_map(|g| g["logGroupName"].as_str().map(str::to_owned)).collect())
}

/// A saída de `argocd app logs`: uma linha de texto por linha de log.
pub fn parse_argo_logs(text: &str, limit: usize) -> (Vec<LogLine>, bool) {
    let all: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let from = all.len().saturating_sub(limit);
    (all[from..].iter().map(|l| line(None, "", "", l)).collect(), all.len() >= limit)
}

// ------------------------------------------------------------------- Postman

/// Os arquivos do Postman na pasta do chamado.
#[derive(Clone, Debug, Default, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PostmanFiles {
    pub collections: Vec<String>,
    pub environments: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PostmanFile {
    Collection,
    Environment,
}

/// O que é um JSON, pelo formato e não pelo nome.
pub fn postman_file(text: &str) -> Option<PostmanFile> {
    let value: Value = serde_json::from_str(text).ok()?;
    if value["item"].is_array() && value["info"].is_object() {
        Some(PostmanFile::Collection)
    } else if value["values"].is_array() && value["values"].as_array()?.iter().all(|v| v["key"].is_string()) {
        Some(PostmanFile::Environment)
    } else {
        None
    }
}

/// O ambiente com a variável secreta preenchida. Sem arquivo, nasce um só com ela.
pub fn postman_environment(text: Option<&str>, secret: Option<(&str, &str)>) -> Result<String, String> {
    let mut value = match text {
        Some(text) => serde_json::from_str(text).map_err(|e| format!("ambiente do Postman inválido: {e}"))?,
        None => json!({ "name": "agent-vision", "values": [] }),
    };
    let values = value["values"].as_array_mut().ok_or("o ambiente do Postman não tem a lista de variáveis")?;
    if let Some((name, secret)) = secret {
        values.retain(|v| v["key"] != name);
        values.push(json!({ "key": name, "value": secret, "type": "secret", "enabled": true }));
    }
    Ok(value.to_string())
}

#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PostmanReport {
    pub collection: String,
    pub passed: u32,
    pub failed: u32,
    pub requests: Vec<PostmanRequest>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PostmanRequest {
    pub name: String,
    pub method: String,
    /// Sem a query string.
    pub url: String,
    pub code: Option<u16>,
    pub ms: Option<u32>,
    pub tests: Vec<PostmanTest>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PostmanTest {
    pub name: String,
    pub passed: bool,
    /// Por que falhou.
    pub error: Option<String>,
}

/// O relatório `json` do Postman CLI, sem cabeçalho, corpo nem query string. `secret` é trocado por `***` onde sobrar.
pub fn postman_report(text: &str, collection: &str, secret: Option<&str>) -> Result<PostmanReport, String> {
    let value: Value = serde_json::from_str(text).map_err(|e| format!("relatório do Postman inválido: {e}"))?;
    let executions = value["run"]["executions"].as_array().ok_or("o relatório do Postman veio sem execuções")?;
    let clean = |text: &str| {
        let text = match secret.filter(|s| !s.is_empty()) {
            Some(secret) => text.replace(secret, "***"),
            None => text.to_owned(),
        };
        crate::redaction::redact(&clip(&text, 500))
    };
    let requests: Vec<PostmanRequest> = executions
        .iter()
        .map(|run| {
            let request = &run["requestExecuted"];
            let join = |value: &Value, sep: &str| {
                value.as_array().map(|parts| parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(sep)).unwrap_or_default()
            };
            let url = &request["url"];
            let port = url["port"].as_str().filter(|p| !p.is_empty()).map(|p| format!(":{p}")).unwrap_or_default();
            let url = format!("{}://{}{port}/{}", url["protocol"].as_str().unwrap_or("http"), join(&url["host"], "."), join(&url["path"], "/"));
            let mut tests: Vec<PostmanTest> = run["tests"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|test| test["status"] != "skipped")
                .map(|test| PostmanTest {
                    name: clean(test["name"].as_str().unwrap_or_default()),
                    passed: test["status"] == "passed",
                    error: test["error"]["message"].as_str().map(&clean),
                })
                .collect();
            // Sem resposta (servidor fora, endereço errado) não há teste que falhe: o erro vira um.
            tests.extend(run["errors"].as_array().into_iter().flatten().map(|error| PostmanTest {
                name: "requisição".into(),
                passed: false,
                error: Some(clean(error["message"].as_str().or_else(|| error["error"]["message"].as_str()).unwrap_or("falhou"))),
            }));
            PostmanRequest {
                name: clean(request["name"].as_str().unwrap_or_default()),
                method: request["method"].as_str().unwrap_or_default().to_owned(),
                url: clean(&url),
                code: run["response"]["code"].as_u64().and_then(|n| n.try_into().ok()),
                ms: run["response"]["responseTime"].as_f64().map(|n| n as u32),
                tests,
            }
        })
        .collect();
    let count = |passed: bool| requests.iter().flat_map(|r| &r.tests).filter(|t| t.passed == passed).count() as u32;
    Ok(PostmanReport { collection: collection.to_owned(), passed: count(true), failed: count(false), requests })
}

/// O relatório em texto, para o histórico do chamado e as etapas seguintes.
pub fn postman_text(report: &PostmanReport) -> String {
    let mut out = format!("{}: {} verificações passaram, {} falharam.\n", report.collection, report.passed, report.failed);
    for request in &report.requests {
        let code = request.code.map_or_else(|| "sem resposta".into(), |code| code.to_string());
        let ms = request.ms.map(|ms| format!(", {ms} ms")).unwrap_or_default();
        out.push_str(&format!("\n{}\n{} {} -> {code}{ms}\n", request.name, request.method, request.url));
        for test in &request.tests {
            let mark = if test.passed { "passou" } else { "FALHOU" };
            let why = test.error.as_ref().map(|e| format!(" ({e})")).unwrap_or_default();
            out.push_str(&format!("- {mark}: {}{why}\n", test.name));
        }
    }
    out
}

fn clip(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "8a8baa59894a722d1cadcab2ac2b8dd0e9931208";

    #[test]
    fn ambientes_saem_dos_nomes_dos_projetos_perfis_e_indices() {
        let names = |list: &[&str]| list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        let indices = names(&["app-loja-2026.12.01", "app-loja-2026.12.02", "app-pagamentos-2026.12.01", "app-flex-x-2026-12", "gateway-2026.12.01", ".kibana_1"]);
        let found = suggest_environments(
            &names(&["default", "qa-loja", "qa-loja-flex", "dev-loja"]),
            &names(&["time-cli-qualidade", "time-dev", "time-devops", "time-prod"]),
            &indices,
        );
        assert_eq!(found.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["dev", "qa", "prod"]);
        assert_eq!(found[1].argocd_project, "qa-{product}");
        // Dois perfis servem para `dev`, e o nome curto não basta para ligar `qa`: ficam para o usuário.
        assert!(found[0].aws_profile.is_empty() && found[1].aws_profile.is_empty() && !found[1].production);
        assert_eq!((found[2].production, found[2].log_index.as_str(), found[2].aws_profile.as_str()), (true, "app-{product}-*", "time-prod"));
        // Sem o valor da esteira não há envio.
        assert!(found.iter().all(|e| e.deploy_value.is_empty()));
        let known = suggest_environments(&names(&["prod-loja"]), &[], &indices);
        assert!(known.len() == 1 && known[0].production && known[0].log_index == "app-{product}-*");
        assert!(suggest_environments(&[], &[], &indices[..3]).is_empty());
    }

    fn settings() -> EnvironmentSettings {
        let env = |name: &str, production: bool, value: &str| Environment {
            name: name.into(),
            production,
            argocd_project: format!("{name}-{{product}}"),
            deploy_value: value.into(),
            ..Environment::default()
        };
        EnvironmentSettings { argocd: true, environments: vec![env("teste", false, "teste"), env("prod", true, "prod"), env("qa", false, "")], ..Default::default() }
    }

    fn query(source: LogSource) -> LogQuery {
        LogQuery { source, environment: "teste".into(), text: String::new(), minutes: 15, limit: 2, errors_only: false, app: String::new(), group: String::new() }
    }

    #[test]
    fn configuracao_recusa_o_que_viraria_opcao_ou_varreria_tudo() {
        assert_eq!(settings().normalized(), Ok(settings()));
        let with = |f: fn(&mut EnvironmentSettings)| {
            let mut s = settings();
            f(&mut s);
            s.normalized()
        };
        assert!(with(|s| s.environments[0].argocd_project = "--insecure".into()).is_err());
        assert!(with(|s| s.environments[0].aws_profile = "a b".into()).is_err());
        assert!(with(|s| s.environments[0].log_index = "*".into()).is_err());
        assert!(with(|s| s.environments[0].log_index = "logs-{product}-*".into()).is_ok());
        assert!(with(|s| s.environments[1].name = "TESTE".into()).is_err());
        assert!(with(|s| s.pipeline.deploy_workflow = "../x".into()).is_err());
        assert!(with(|s| s.opensearch = true).is_err());
        for (url, ok) in [("https://logs.exemplo:8443/", true), ("ftp://x", false), ("https://u:p@x", false), ("https://x?a=1", false)] {
            let mut s = settings();
            s.opensearch_url = url.into();
            assert_eq!(s.normalized().is_ok(), ok, "{url}");
        }
    }

    #[test]
    fn producao_e_ambiente_sem_valor_nao_recebem_envio() {
        let s = settings();
        assert_eq!(deploy_target(&s, "teste"), Ok("teste"));
        assert!(deploy_target(&s, "prod").unwrap_err().contains("produção"));
        assert!(deploy_target(&s, "qa").is_err() && deploy_target(&s, "outro").is_err());
    }

    #[test]
    fn servicos_do_chamado_sao_conferidos() {
        let service = |repo: &str, branch: &str| CaseService { repo: repo.into(), branch: branch.into(), image: "org/app".into(), product: "loja".into() };
        let clean = clean_services(vec![service("https://github.com/org/app.git", " bugfix/ab-1 ")]).unwrap();
        assert_eq!((clean[0].repo.as_str(), clean[0].branch.as_str()), ("org/app", "bugfix/ab-1"));
        for (repo, branch) in [("app", "main"), ("org/a b", "main"), ("org/app", "--x"), ("org/app", ""), ("org/app", "a..b"), ("-x/app", "main")] {
            assert!(clean_services(vec![service(repo, branch)]).is_err(), "{repo} {branch}");
        }
        assert!(clean_services(vec![service("org/app", "main"); 2]).is_err());
        assert_eq!(expand("teste-{product}", &clean[0]), Ok("teste-loja".into()));
        assert!(expand("teste-{product}", &CaseService::default()).is_err());
    }

    #[test]
    fn a_tag_e_ligada_ao_commit_pelo_sha() {
        assert!(has_commit("6.0.1-bugfix-ab-1-8a8baa59", SHA) && has_commit("1.0.0-8A8BAA5-SNAPSHOT", SHA));
        // `8a8b` é curto demais, e outro commit não vale.
        assert!(!has_commit("6.0.1-8a8b", SHA) && !has_commit("6.0.1-08321d6d", SHA) && !has_commit("6.0.1", SHA) && !has_commit("x-8a8baa59", ""));
        let log = "build\tPush\t2026 Image: org/app:6.0.1-x-8a8baa59\nbuild\tPush\tfim";
        assert_eq!(tag_in_log(log, "org/app", SHA).as_deref(), Some("6.0.1-x-8a8baa59"));
        assert_eq!(tag_in_log("Image: org/app:6.0.1-00000000", "org/app", SHA), None);
    }

    #[test]
    fn execucoes_da_esteira() {
        let runs = parse_runs(&format!(
            r#"[{{"databaseId":7,"displayTitle":"Package","status":"completed","conclusion":"success","headSha":"{SHA}","url":"https://github.com/o/a/actions/runs/7","createdAt":"2026-12-16T17:22:44Z"}},
               {{"databaseId":8,"status":"in_progress","conclusion":"","headSha":"","url":"javascript:alert(1)","createdAt":null}}]"#
        ))
        .unwrap();
        assert_eq!((runs[0].id, runs[0].conclusion.as_str(), runs[1].url.as_str()), (7, "success", ""));
        assert!(parse_runs("erro").is_err());
    }

    #[test]
    fn apps_do_argocd_que_rodam_a_imagem() {
        let json = r#"[{"metadata":{"name":"app-teste"},"spec":{"project":"teste","destination":{"namespace":"loja"}},"status":{
            "summary":{"images":["docker.io/org/app:1.2.0","docker.io/org/app-extra:9","redis:7"]},"sync":{"status":"Synced"},
            "health":{"status":"Healthy"},"history":[{"deployedAt":"2026-12-01T10:00:00Z"},{"deployedAt":"2026-12-02T10:00:00Z"}]}},
            {"metadata":{"name":"sem-status"}}]"#;
        let all = parse_argo_apps(json.as_bytes()).unwrap();
        assert!(running_apps(&all, "outro", "org/app").is_empty());
        let apps = running_apps(&all, "teste", "org/app");
        assert_eq!(apps.len(), 1);
        assert_eq!((apps[0].version.as_str(), apps[0].health.as_str(), apps[0].namespace.as_str()), ("1.2.0", "Healthy", "loja"));
        assert_eq!(apps[0].deployed_at.unwrap().to_rfc3339(), "2026-12-02T10:00:00+00:00");
        assert!(parse_argo_apps(b"null").unwrap().is_empty() && parse_argo_apps(b"FATA").is_err());
        assert_eq!(tag_of("registro:5000/org/app@sha256:abc", "org/app"), None);
        assert_eq!(tag_of("registro:5000/org/app:1@sha256:abc", "org/app"), Some("1"));
    }

    #[test]
    fn busca_no_opensearch_so_le_a_imagem_e_filtra_segredo() {
        let mut q = query(LogSource::Opensearch);
        q.text = "timed out".into();
        q.errors_only = true;
        let body = search_body(&q, "org/app").to_string();
        assert!(body.contains("*org/app:*") && body.contains("now-15m") && body.contains("timed out") && body.contains("\"error\""), "{body}");
        let hit = |at: &str, log: &str| json!({ "_source": { "@timestamp": at, "level": "ERROR", "log": log, "kubernetes": { "pod_name": "app-1" } } });
        let found = json!({ "hits": { "total": { "value": 9 }, "hits": [
            hit("2026-12-17T16:31:14.233305915+00:00", "segunda Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789"), hit("2026-12-17T16:31:13Z", "primeira"),
        ] } });
        let (lines, more) = parse_search(&found, 2).unwrap();
        assert!(more && lines[0].text == "primeira" && lines[1].level == "error" && lines[1].at.is_some());
        assert!(!lines[1].text.contains("abcdefghijklmnopqrstuvwxyz0123456789"), "{}", lines[1].text);
        let refused = json!({ "error": { "root_cause": [{ "reason": "no such index" }] }, "status": 404 });
        assert!(parse_search(&refused, 2).unwrap_err().contains("no such index"));
    }

    #[test]
    fn versao_pelo_log_soma_os_pods() {
        let bucket = |key: &str, pods: u64| json!({ "key": key, "pods": { "value": pods } });
        let value = json!({ "aggregations": { "images": { "buckets": [bucket("docker.io/org/app:1.2", 3), bucket("outro/org/app:1.2", 1), bucket("x/org/app-b:2", 5)] } } });
        let found = parse_versions(&value, "org/app").unwrap();
        assert_eq!((found.len(), found[0].version.as_str(), found[0].pods), (1, "1.2", Some(4)));
        assert!(versions_body("org/app").to_string().contains("*org/app:*"));
    }

    #[test]
    fn logs_da_aws_e_do_argocd() {
        let json = r#"{"events":[{"timestamp":1797525074233,"message":"falhou\n","logStreamName":"2026/x"}],"NextToken":"abc"}"#;
        let (lines, more) = parse_aws_events(json).unwrap();
        assert!(more && lines[0].text == "falhou" && lines[0].at.is_some());
        assert_eq!(parse_aws_groups(r#"{"logGroups":[{"logGroupName":"/aws/lambda/a"},{}]}"#).unwrap(), ["/aws/lambda/a"]);
        assert_eq!(aws_pattern(r#"a" || "b"#), r#""a  ||  b""#);
        let (lines, more) = parse_argo_logs("um\n\ndois\ntrês\n", 2);
        assert!(more && lines.iter().map(|l| l.text.as_str()).eq(["dois", "três"]));
        assert!(query(LogSource::Argocd).normalized().is_err() && query(LogSource::Aws).normalized().is_err());
        let mut q = query(LogSource::Aws);
        (q.group, q.minutes, q.limit) = ("/aws/lambda/a".into(), u32::MAX, 0);
        let q = q.normalized().unwrap();
        assert_eq!((q.minutes, q.limit), (MAX_LOG_MINUTES, 1));
    }

    #[test]
    fn postman_sem_cabecalho_corpo_nem_segredo() {
        assert_eq!(postman_file(r#"{"info":{},"item":[]}"#), Some(PostmanFile::Collection));
        assert_eq!(postman_file(r#"{"name":"e","values":[{"key":"base","value":"x"}]}"#), Some(PostmanFile::Environment));
        assert_eq!(postman_file("[1]"), None);
        let env = postman_environment(Some(r#"{"values":[{"key":"token","value":"velho"},{"key":"base","value":"x"}]}"#), Some(("token", "s3gr3do"))).unwrap();
        assert!(env.contains("s3gr3do") && !env.contains("velho") && env.contains("base"));
        let json = json!({ "run": { "executions": [{
            "requestExecuted": { "name": "CT-01 s3gr3do", "method": "GET", "headers": [{ "key": "Authorization", "value": "Bearer s3gr3do" }],
                "url": { "protocol": "https", "host": ["api", "exemplo"], "path": ["v1", "itens"], "query": [{ "key": "k", "value": "s3gr3do" }] } },
            "response": { "code": 500, "responseTime": 12.4, "stream": { "data": [1] } },
            "tests": [{ "name": "200", "status": "failed", "error": { "message": "veio 500 com s3gr3do" } }, { "name": "rápido", "status": "passed" }],
            "errors": [] },
            { "requestExecuted": { "name": "CT-02", "method": "GET", "url": {} }, "tests": [], "errors": [{ "message": "ECONNREFUSED" }] },
        ] } });
        let report = postman_report(&json.to_string(), "Itens", Some("s3gr3do")).unwrap();
        let text = postman_text(&report);
        assert_eq!((report.passed, report.failed, report.requests[0].code), (1, 2, Some(500)));
        assert!(text.contains("https://api.exemplo/v1/itens -> 500, 12 ms") && text.contains("FALHOU: 200") && text.contains("ECONNREFUSED"), "{text}");
        assert!(!text.contains("s3gr3do"), "{text}");
    }
}
