//! Plano, instalação e remoção de apps (ADR 0043).
//!
//! - **Plano** ([`plan`]): resolve o app e os `requires` (e os membros de um pacote), recusando ciclo; baixa e confere
//!   tudo pelo [`super::fetch::Fetcher`]; confere os arquivos de cada item, os workflows (pela leitura dos workflows)
//!   e os nomes que já existem aqui; e devolve o [`AppPlan`] com o `plan_hash`. Nada é gravado fora do cache.
//! - **Instalação** ([`install`]): exige o `plan_hash` que a tela mostrou e o id do app digitado. A rota confere isso
//!   **antes** de abrir o job (plano mudado é `409`); o trabalho roda como job cancelável (ADR 0017). Cada app é
//!   gravado primeiro numa área temporária (`<dados>/apps/staging`), conferido de novo pelo hash, e só então vira os
//!   objetos daqui. Falha ou cancelamento desfaz o que esta instalação criou: nada fica meio instalado.
//! - **O que é criado, e como chega** (nada de fora liga sozinho): skill na biblioteca, sem valer em lugar nenhum;
//!   preset e modelo com a autonomia no teto do app; conexão **desligada**, com o segredo só pelo nome; workflow no
//!   projeto com a aprovação pedida na tela Aprovações (na pasta de dados, vale o «sim» deste plano, como todo
//!   workflow de lá); o consentimento do app fica registrado nas aprovações (`kind: app`). Ferramenta é só o guia;
//!   plugin segue o caminho dos plugins.
//! - **Remoção** ([`remove`]): apaga só o que ainda tem o hash de quando foi criado; o que a pessoa editou fica, com
//!   o motivo no resultado. Conexão que fica é desligada; as aprovações do app são revogadas; o registro sai.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;

use av_core::approvals::{
    self, ApprovalCheck, ApprovalDecision, ApprovalKind, ApprovalRequest, ApprovalStep, ApprovalSummary,
};
use av_core::apps::index::IndexVersion;
use av_core::apps::installed::{
    AppPlan, CreatedItem, CreatedKind, InstalledApp, InstalledFile, KeptItem, PlannedApp, PlannedItem, PlannedSecret,
    RemoveReport, object_hash, plan_hash,
};
use av_core::apps::manifest::{AppItem, AppManifest, InstallScope, McpEnv, McpTransport, app_ref};
use av_core::apps::{self, AppSource, VersionReq, join_path, sha256_hex};
use av_core::connections::{ConnectionInput, ConnectionTransport, Credential, CredentialSource, CredentialTarget};
use av_core::jobs::{Job, JobHandle, JobSpec};
use av_core::model::{AgentKind, PresetInput, TemplateInput};
use av_core::nofollow::Dir;
use av_core::{Manager, ManagerError};
use serde::Deserialize;
use uuid::Uuid;

use super::fetch::{FetchedApp, FetchedIndex, Fetcher};
use super::{screens, sources};
use av_core::apps::screen::{ScreenRules, parse_screen};

type Result<T> = std::result::Result<T, ManagerError>;

/// Apps num plano (o pedido, as dependências e os membros de um pacote).
pub(crate) const MAX_PLAN_APPS: usize = 32;
/// O `kind` do job da instalação.
pub(crate) const INSTALL_JOB: &str = "apps.install";
/// A pasta dos workflows, dentro do projeto.
const PROJECT_WORKFLOWS: &str = ".agent-vision/workflows";

impl WorkflowPlace {
    fn dir(&self) -> PathBuf {
        self.sub.iter().fold(self.root.clone(), |dir, part| dir.join(part))
    }
}

/// O que a loja precisa do daemon: o `Manager`, quem busca e a pasta de dados.
#[derive(Clone)]
pub(crate) struct Apps {
    pub manager: Manager,
    pub fetcher: Fetcher,
    /// `<dados>`: os workflows globais ficam em `<dados>/workflows`; a área temporária em `<dados>/apps/staging`.
    pub data_dir: PathBuf,
}

/// O pedido de plano.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct PlanRequest {
    pub source: String,
    pub app: String,
    /// Sem ela, a versão mais nova que não esteja marcada como `deprecated`.
    #[serde(default)]
    pub version: Option<String>,
    /// O projeto onde os workflows vão; sem ele, a pasta de dados (se o app aceitar `scope: user`).
    #[serde(default)]
    pub project: Option<Uuid>,
    /// Atualizar o app já instalado: o plano troca a versão instalada por esta, e os nomes que ela criou podem voltar.
    #[serde(default)]
    pub update: bool,
}

/// O pedido de instalação: o mesmo do plano, o hash que a tela mostrou e o id digitado.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct InstallRequest {
    #[serde(flatten)]
    pub plan: PlanRequest,
    pub plan_hash: String,
    pub typed_id: String,
    /// Os valores de `config` do app pedido, pelo id.
    #[serde(default)]
    pub config: BTreeMap<String, String>,
}

/// Onde os workflows de um app vão.
#[derive(Debug, Clone)]
struct WorkflowPlace {
    /// A pasta do projeto ou a de dados (já existem e são de confiança).
    root: PathBuf,
    /// As pastas dentro da raiz, criadas se faltarem e nunca seguidas se forem link.
    sub: &'static [&'static str],
    project: Option<Uuid>,
    /// Como o caminho aparece no plano e na aprovação (`.agent-vision/workflows`).
    shown: String,
}

/// Um app resolvido e conferido.
#[derive(Debug, Clone)]
struct Resolved {
    source: AppSource,
    version: IndexVersion,
    fetched: FetchedApp,
    required_by: Option<String>,
    workflows: Option<WorkflowPlace>,
    /// Os workflows lidos: id do item → (nome do arquivo, resumo da aprovação).
    workflow_files: HashMap<String, (String, ApprovalSummary)>,
}

/// O plano pronto, com o que foi baixado para instalar.
#[derive(Debug, Clone)]
pub(crate) struct Prepared {
    pub plan: AppPlan,
    resolved: Vec<Resolved>,
    /// Numa atualização, o registro da versão instalada, que sai antes da nova entrar.
    replaces: Option<Uuid>,
}

fn invalid(message: impl Into<String>) -> ManagerError {
    ManagerError::Invalid(message.into())
}

// ------------------------------------------------------------------------------------------------- plano

/// Monta o plano: resolve, baixa, confere e diz o que vem e o que pede.
pub(crate) async fn plan(apps: &Apps, request: &PlanRequest) -> Result<Prepared> {
    let manager = apps.manager.clone();
    let root = sources::get(&manager, &request.source)?;
    if !apps::valid_app_id(&request.app) {
        return Err(invalid(format!("id de app inválido: {:?}", request.app)));
    }
    let old = manager.installed_app_by_name(&root.name, &request.app)?;
    match (&old, request.update) {
        (Some(_), false) => {
            return Err(ManagerError::Conflict(format!(
                "{}/{} já está instalado; use Atualizar para trocar a versão",
                root.name, request.app
            )));
        }
        (None, true) => return Err(invalid(format!("{}/{} não está instalado; instale antes de atualizar", root.name, request.app))),
        _ => {}
    }
    // Numa atualização, os nomes que a versão instalada criou podem voltar, desde que ainda estejam como vieram.
    let owned: Vec<CreatedItem> = old.as_ref().map(|o| o.created.clone()).unwrap_or_default();
    let mine = |kind: CreatedKind, name: &str| owned.iter().any(|c| c.kind == kind && (same(&c.label, name) || same(&c.target, name)));
    let project = match request.project {
        Some(id) => {
            let project = manager.project(id)?;
            if manager.approval_policy(id)? == approvals::ApprovalPolicy::Never {
                return Err(invalid("a política do projeto recusa apps de fora (aprovação: nunca)"));
            }
            Some(project)
        }
        None => None,
    };
    let exact = match &request.version {
        Some(v) => Some(apps::SemVer::parse(v).ok_or_else(|| invalid(format!("versão inválida: {v}")))?.to_string()),
        None => None,
    };
    let mut state = Resolving { apps, indexes: HashMap::new(), chain: Vec::new(), out: Vec::new() };
    let wanted = Wanted { source: root.name.clone(), app: request.app.clone(), exact, req: VersionReq::ANY, required_by: None };
    state.resolve(wanted).await?;
    let mut warnings: Vec<String> = Vec::new();
    for index in state.indexes.values() {
        warnings.extend(index.warnings.iter().cloned());
    }
    let mut resolved = state.out;
    let os = std::env::consts::OS;
    let library = manager.skill_library();
    let presets = manager.presets()?;
    let templates = manager.templates()?;
    let connections = manager.connections()?;
    let mut planned = Vec::new();
    let mut taken: Vec<String> = Vec::new();
    for r in &mut resolved {
        let m = &r.fetched.manifest;
        warnings.extend(r.fetched.warnings.iter().cloned());
        if !m.supports_os(os) {
            return Err(invalid(format!("{} não roda neste sistema ({os}); aceita {}", m.id, m.compat.os.join(", "))));
        }
        // O segredo vai ao cofre como `<fonte>/<app>/<id>`: um id que a regra do cofre não aceita (começando por
        // dígito, por exemplo) para aqui, antes de qualquer gravação.
        if let Some(bad) = m.secrets.iter().map(|s| vault_name(&r.source.name, &m.id, &s.id)).find(|n| !apps::valid_vault_name(n)) {
            return Err(invalid(format!("o segredo {bad} não serve de nome no cofre (cada parte começa por letra)")));
        }
        r.workflows = workflow_place(apps, m, project.as_ref())?;
        let mut items = Vec::new();
        for item in r.fetched.manifest.items.clone() {
            if let Some(path) = item.path() {
                check_files(r, &item, path)?;
            }
            let planned_item = plan_item(r, &item, &mut taken, &owned)?;
            if let Some(kind) = planned_item.becomes
                && mine(kind, &planned_item.target)
            {
                // O que a versão instalada criou sai antes; o que a pessoa editou fica, e aí o nome não volta.
                let old_item = owned.iter().find(|c| c.kind == kind && (same(&c.label, &planned_item.target) || same(&c.target, &planned_item.target)));
                if let Some(old_item) = old_item
                    && !still_original(&manager, old_item)?
                {
                    return Err(ManagerError::Conflict(format!(
                        "{} foi editado depois de instalar; renomeie ou apague antes de atualizar",
                        old_item.label
                    )));
                }
                items.push(planned_item);
                continue;
            }
            if r.fetched.manifest.items.iter().filter(|i| matches!(i, AppItem::Screen { .. })).count() > av_core::apps::screen::MAX_SCREENS {
                return Err(invalid(format!("{} traz mais de {} telas", r.fetched.manifest.id, av_core::apps::screen::MAX_SCREENS)));
            }
            match planned_item.becomes {
                Some(CreatedKind::Skill) if library.exists(&planned_item.target) => {
                    return Err(ManagerError::Conflict(format!("já existe uma skill chamada {}", planned_item.target)));
                }
                Some(CreatedKind::Preset) if presets.iter().any(|p| same(&p.name, &planned_item.target)) => {
                    return Err(ManagerError::Conflict(format!("já existe um preset chamado {}", planned_item.target)));
                }
                Some(CreatedKind::Template) if templates.iter().any(|t| same(&t.input.name, &planned_item.target)) => {
                    return Err(ManagerError::Conflict(format!("já existe um modelo chamado {}", planned_item.target)));
                }
                Some(CreatedKind::Connection) if connections.iter().any(|c| c.name == planned_item.target) => {
                    return Err(ManagerError::Conflict(format!("já existe uma conexão chamada {}", planned_item.target)));
                }
                _ => {}
            }
            items.push(planned_item);
        }
        let source_name = r.source.name.clone();
        let m = &r.fetched.manifest;
        planned.push(PlannedApp {
            source: source_name.clone(),
            app: m.id.clone(),
            version: m.version.clone(),
            name: m.name.clone(),
            summary: m.summary.clone(),
            trust: r.source.trust,
            manifest_sha256: r.fetched.manifest_sha256.clone(),
            required_by: r.required_by.clone(),
            items,
            permissions: m.permissions.clone(),
            ceiling: m.ceiling(),
            secrets: m
                .secrets
                .iter()
                .map(|s| PlannedSecret {
                    id: s.id.clone(),
                    label: s.label.clone(),
                    vault: vault_name(&source_name, &m.id, &s.id),
                    required: s.required,
                })
                .collect(),
            config: m.config.clone(),
            files: r.version.files.iter().map(|f| InstalledFile { path: f.path.clone(), sha256: f.sha256.clone() }).collect(),
        });
    }
    let root_app = resolved.last().map(|r| r.fetched.manifest.clone()).unwrap_or_default();
    let mut plan = AppPlan {
        plan_hash: String::new(),
        typed_id: root_app.id.clone(),
        source: root.name.clone(),
        app: root_app.id.clone(),
        version: root_app.version.clone(),
        project: request.project,
        replaces: old.as_ref().map(|o| o.version.clone()),
        apps: planned,
        warnings,
    };
    if let Some(old) = &old
        && old.version == plan.version
        && old.manifest_sha256 == resolved.last().map(|r| r.fetched.manifest_sha256.clone()).unwrap_or_default()
    {
        return Err(ManagerError::Conflict(format!("{}/{} já está na versão {}", plan.source, plan.app, plan.version)));
    }
    plan.plan_hash = plan_hash(&plan);
    Ok(Prepared { plan, resolved, replaces: old.map(|o| o.id) })
}

/// Se o objeto que a instalação criou ainda está como veio (o mesmo hash). O que sumiu conta como original: não há
/// edição a preservar.
fn still_original(manager: &Manager, item: &CreatedItem) -> Result<bool> {
    Ok(match item.kind {
        CreatedKind::Skill => {
            let library = manager.skill_library();
            !library.exists(&item.target) || library.hash(&item.target).is_ok_and(|h| h == item.sha256)
        }
        CreatedKind::Preset => {
            let id = parse_id(&item.target).map_err(invalid)?;
            manager.presets()?.into_iter().find(|p| p.id == id).is_none_or(|p| object_hash(&p) == item.sha256)
        }
        CreatedKind::Template => {
            let id = parse_id(&item.target).map_err(invalid)?;
            manager.templates()?.into_iter().find(|t| t.id == id).is_none_or(|t| object_hash(&t) == item.sha256)
        }
        CreatedKind::Connection => {
            manager.connections()?.into_iter().find(|c| c.name == item.target).is_none_or(|c| object_hash(&c) == item.sha256)
        }
        CreatedKind::Workflow | CreatedKind::Screen => {
            let path = Path::new(&item.target);
            match (path.parent(), path.file_name().and_then(OsStr::to_str)) {
                (Some(dir), Some(file)) => match read_no_follow(dir, file) {
                    Ok(Some(bytes)) => sha256_hex(&bytes) == item.sha256,
                    _ => true,
                },
                _ => true,
            }
        }
    })
}

/// O nome do segredo no cofre: `<fonte>/<app>/<id>`.
fn vault_name(source: &str, app: &str, secret: &str) -> String {
    format!("{source}/{app}/{secret}")
}

fn same(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

struct Wanted {
    source: String,
    app: String,
    exact: Option<String>,
    req: VersionReq,
    required_by: Option<String>,
}

struct Resolving<'a> {
    apps: &'a Apps,
    indexes: HashMap<String, FetchedIndex>,
    /// O caminho de dependências em resolução, para achar ciclo.
    chain: Vec<String>,
    /// Na ordem de instalação: dependências antes.
    out: Vec<Resolved>,
}

impl Resolving<'_> {
    fn resolve(&mut self, wanted: Wanted) -> Pin<Box<dyn Future<Output = Result<()>> + Send + '_>> {
        Box::pin(async move {
            let key = format!("{}/{}", wanted.source, wanted.app);
            if self.chain.contains(&key) {
                let cycle = [self.chain.as_slice(), std::slice::from_ref(&key)].concat().join(" → ");
                return Err(invalid(format!("dependência em ciclo: {cycle}")));
            }
            if self.out.iter().any(|r| r.source.name == wanted.source && r.fetched.manifest.id == wanted.app) {
                return Ok(());
            }
            if wanted.required_by.is_some()
                && let Some(installed) = self.apps.manager.installed_app_by_name(&wanted.source, &wanted.app)?
            {
                let fits = apps::SemVer::parse(&installed.version).is_some_and(|v| wanted.req.matches(&v));
                if fits {
                    return Ok(());
                }
                return Err(ManagerError::Conflict(format!(
                    "{key} {} já está instalado e não serve para {}; remova antes",
                    installed.version,
                    wanted.required_by.unwrap_or_default()
                )));
            }
            if self.out.len() + self.chain.len() >= MAX_PLAN_APPS {
                return Err(invalid(format!("o plano passa de {MAX_PLAN_APPS} apps")));
            }
            let source = sources::get(&self.apps.manager, &wanted.source)?;
            if !self.indexes.contains_key(&source.name) {
                let index = self.apps.fetcher.index(&source, false).await?;
                self.indexes.insert(source.name.clone(), index);
            }
            let index = &self.indexes[&source.name];
            let version = match &wanted.exact {
                Some(v) => index.index.version(&wanted.app, v),
                None => index.index.resolve(&wanted.app, &wanted.req),
            }
            .cloned()
            .ok_or_else(|| ManagerError::StoreNotFound(format!("{key} sem versão que sirva")))?;
            if index.rewritten.iter().any(|(a, v)| *a == wanted.app && *v == version.version) {
                return Err(ManagerError::Conflict(format!(
                    "{key} {} foi publicada de novo com outro conteúdo (versão reescrita); confira a fonte antes de instalar",
                    version.version
                )));
            }
            let fetched = self.apps.fetcher.version(&source, &wanted.app, &version).await?;
            self.chain.push(key.clone());
            let mut deps: Vec<Wanted> = Vec::new();
            for r in &fetched.manifest.requires {
                let (src, app) = r.target();
                let req = VersionReq::parse(&r.version).unwrap_or(VersionReq::ANY);
                let source = src.unwrap_or(&source.name).to_owned();
                deps.push(Wanted { source, app: app.to_owned(), exact: None, req, required_by: Some(key.clone()) });
            }
            for item in &fetched.manifest.items {
                if let AppItem::Bundle { apps: members, .. } = item {
                    for member in members.iter().filter(|m| !m.optional || m.default_on) {
                        let (src, app) = app_ref(&member.app);
                        let req = VersionReq::parse(&member.version).unwrap_or(VersionReq::ANY);
                        let source = src.unwrap_or(&source.name).to_owned();
                        deps.push(Wanted { source, app: app.to_owned(), exact: None, req, required_by: Some(key.clone()) });
                    }
                }
            }
            for dep in deps {
                self.resolve(dep).await?;
            }
            self.chain.pop();
            self.out.push(Resolved {
                source,
                version,
                fetched,
                required_by: wanted.required_by,
                workflows: None,
                workflow_files: HashMap::new(),
            });
            Ok(())
        })
    }
}

/// Onde os workflows do app vão: no projeto, se houver um e o app aceitar `project`; senão na pasta de dados, se o
/// app aceitar `user`. `None` quando o app não tem workflow.
fn workflow_place(apps: &Apps, m: &AppManifest, project: Option<&av_core::model::Project>) -> Result<Option<WorkflowPlace>> {
    if !m.items.iter().any(|i| matches!(i, AppItem::Workflow { .. })) {
        return Ok(None);
    }
    match project {
        Some(p) if m.scope.contains(&InstallScope::Project) => Ok(Some(WorkflowPlace {
            root: PathBuf::from(&p.path),
            sub: &[".agent-vision", "workflows"],
            project: Some(p.id),
            shown: PROJECT_WORKFLOWS.to_owned(),
        })),
        _ if m.scope.contains(&InstallScope::User) => Ok(Some(WorkflowPlace {
            root: apps.data_dir.clone(),
            sub: &["workflows"],
            project: None,
            shown: "workflows".to_owned(),
        })),
        _ => Err(invalid(format!("{} instala workflows num projeto: escolha o projeto", m.id))),
    }
}

/// Confere que o arquivo (ou a pasta, na skill) do item está no índice da versão.
fn check_files(r: &Resolved, item: &AppItem, path: &str) -> Result<()> {
    let full = join_path(r.version.dir(), path);
    let ok = match item {
        AppItem::Skill { .. } => r.fetched.files.contains_key(&format!("{full}/SKILL.md")),
        _ => r.fetched.files.contains_key(&full),
    };
    if ok {
        Ok(())
    } else {
        let what = if matches!(item, AppItem::Skill { .. }) { format!("{full}/SKILL.md") } else { full };
        Err(invalid(format!("o item {} aponta para {what}, que não está no índice da fonte", item.reference())))
    }
}

/// O texto de um arquivo do item (relativo ao manifesto).
fn item_text(r: &Resolved, path: &str) -> Result<String> {
    let full = join_path(r.version.dir(), path);
    let bytes = r.fetched.files.get(&full).ok_or_else(|| invalid(format!("{full} não está no índice")))?;
    String::from_utf8(bytes.clone()).map_err(|_| invalid(format!("{full} não é texto UTF-8")))
}

/// O que um item vira, com o nome que vai ter.
fn plan_item(r: &mut Resolved, item: &AppItem, taken: &mut Vec<String>, owned: &[CreatedItem]) -> Result<PlannedItem> {
    let m = &r.fetched.manifest;
    let mut planned = PlannedItem { item: item.reference(), becomes: None, target: item.id().to_owned(), state: String::new(), autonomy: None };
    match item {
        AppItem::Skill { id, .. } => {
            if !av_core::skills::valid_name(id) {
                return Err(invalid(format!("{id} não serve de nome de skill")));
            }
            planned.becomes = Some(CreatedKind::Skill);
            planned.state = "unmarked".into();
        }
        AppItem::Role { id, .. } | AppItem::Preset(av_core::apps::manifest::PresetItem { id, .. }) => {
            let name = match item {
                AppItem::Preset(p) => p.name.clone().unwrap_or_else(|| id.clone()),
                _ => id.clone(),
            };
            if name.trim().is_empty() || name.chars().count() > 40 || name.parse::<AgentKind>().is_ok() {
                return Err(invalid(format!("o preset {name} precisa de um nome de 1 a 40 caracteres que não seja de um agent")));
            }
            let wanted = match item {
                AppItem::Preset(p) => p.autonomy,
                _ => None,
            };
            planned.becomes = Some(CreatedKind::Preset);
            planned.autonomy = Some(m.capped(wanted));
            planned.state = if wanted.is_some_and(|w| Some(w) != planned.autonomy) { "capped".into() } else { "ceiling".into() };
            planned.target = name;
        }
        AppItem::Template(t) => {
            let name = t.name.clone().unwrap_or_else(|| t.id.clone());
            if name.trim().is_empty() || name.chars().count() > 60 {
                return Err(invalid(format!("o modelo {name} precisa de um nome de 1 a 60 caracteres")));
            }
            planned.becomes = Some(CreatedKind::Template);
            planned.autonomy = Some(m.capped(t.autonomy));
            planned.state = if t.autonomy.is_some_and(|w| Some(w) != planned.autonomy) { "capped".into() } else { "ceiling".into() };
            planned.target = name;
        }
        AppItem::Mcp(mcp) => {
            if !av_core::connections::valid_name(&mcp.id) {
                return Err(invalid(format!("{} não serve de nome de conexão", mcp.id)));
            }
            planned.becomes = Some(CreatedKind::Connection);
            planned.state = "off".into();
        }
        AppItem::Workflow { id, path } => {
            let text = item_text(r, path)?;
            let (workflow, _) = av_core::workflows::load(&text).map_err(|ds| {
                let shown: Vec<String> = ds.iter().take(3).map(ToString::to_string).collect();
                invalid(format!("o workflow {id} do app {} não passa na leitura: {}", m.id, shown.join("; ")))
            })?;
            let place = r.workflows.as_ref().ok_or_else(|| invalid("workflow sem pasta de destino"))?;
            let file = format!("{}.yaml", workflow.name);
            let target = format!("{}/{file}", place.shown);
            let summary = summary_of(&workflow, &m.name);
            let ours = owned.iter().any(|c| c.kind == CreatedKind::Workflow && Path::new(&c.target) == place.dir().join(&file));
            if !ours && exists_no_follow(&place.dir(), &file)? {
                return Err(ManagerError::Conflict(format!("já existe o workflow {target}")));
            }
            planned.becomes = Some(CreatedKind::Workflow);
            planned.state = if place.project.is_some() { "needs_approval".into() } else { "approved_by_plan".into() };
            planned.target = target;
            r.workflow_files.insert(id.clone(), (file, summary));
        }
        AppItem::Screen { id, path } => {
            // A tela é conferida aqui, com as regras do app: o que não passa para o plano, antes de gravar.
            let text = item_text(r, path)?;
            let rules = ScreenRules::from_manifest(m);
            let (doc, _) = parse_screen(&text, &rules).map_err(|ds| {
                let shown: Vec<String> = ds.iter().take(3).map(ToString::to_string).collect();
                invalid(format!("a tela {id} do app {} não passa na leitura: {}", m.id, shown.join("; ")))
            })?;
            if doc.id != *id {
                return Err(invalid(format!("a tela {path} diz `id: {}`, e o item é {id}", doc.id)));
            }
            planned.becomes = Some(CreatedKind::Screen);
            planned.state = "screen".into();
            planned.target = doc.title;
        }
        AppItem::Tool(_) => planned.state = "guide".into(),
        AppItem::Plugin { .. } => planned.state = "plugin".into(),
        AppItem::Bundle { .. } => planned.state = "bundle".into(),
    }
    // A tela fica na pasta do próprio app: duas telas de apps diferentes com o mesmo título não se cruzam.
    if let Some(kind) = planned.becomes.filter(|k| *k != CreatedKind::Screen) {
        let key = format!("{kind:?}:{}", planned.target.to_ascii_lowercase());
        if taken.contains(&key) {
            return Err(ManagerError::Conflict(format!("dois apps do plano criam {}", planned.target)));
        }
        taken.push(key);
    }
    Ok(planned)
}

/// O resumo do workflow para a aprovação: os passos, a CLI e o teto de cada um.
fn summary_of(workflow: &av_core::workflows::Workflow, app: &str) -> ApprovalSummary {
    let steps = workflow
        .steps
        .iter()
        .map(|step| match &step.kind {
            av_core::workflows::StepKind::Agent(agent) => ApprovalStep {
                name: step.id.clone(),
                cli: agent.agent.map(|a| a.as_str().to_owned()),
                autonomy: Some(agent.permission.autonomy()),
            },
            av_core::workflows::StepKind::Dify(_) => ApprovalStep { name: step.id.clone(), cli: Some("dify".into()), autonomy: None },
            av_core::workflows::StepKind::Http(http) => {
                ApprovalStep { name: step.id.clone(), cli: None, autonomy: Some(http.permission.autonomy()) }
            }
            av_core::workflows::StepKind::Command(command) => {
                ApprovalStep { name: step.id.clone(), cli: None, autonomy: Some(command.permission.autonomy()) }
            }
            av_core::workflows::StepKind::Confirm(_) | av_core::workflows::StepKind::Reduce(_) => {
                ApprovalStep { name: step.id.clone(), cli: None, autonomy: None }
            }
        })
        .collect();
    // Os destinos fora da máquina, como na aprovação de um workflow comum: os apps do Dify que os passos chamam, as
    // chamadas `http`, os programas do `command`, a rede e as escritas declaradas; e os segredos, só pelo nome.
    let mut writes: Vec<String> = workflow.steps.iter().filter_map(|s| s.dify()).map(|d| format!("app do Dify {}", d.app)).collect();
    let (calls, secrets) = av_core::workflows::call::approval_effects(workflow);
    writes.extend(calls);
    let title = workflow.title.clone().unwrap_or_else(|| workflow.name.clone());
    ApprovalSummary { title: format!("{title} (app {app})"), steps, writes, secrets, ..ApprovalSummary::default() }
}

/// Se `name` existe em `dir`, sem seguir link (um link no caminho é erro).
fn exists_no_follow(dir: &Path, name: &str) -> Result<bool> {
    if !dir.exists() {
        return Ok(false);
    }
    let folder = Dir::open(dir).map_err(|e| invalid(format!("a pasta {} não serve para workflows: {e}", dir.display())))?;
    match folder.kind(OsStr::new(name)) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(invalid(format!("não deu para conferir {name}: {e}"))),
    }
}

// ------------------------------------------------------------------------------------------------- instalação

/// Confere o pedido (id digitado e plano igual ao mostrado) e abre o job da instalação. O erro comum volta aqui,
/// antes do job: id diferente é `400`; plano mudado, `409`.
pub(crate) async fn install(apps: &Apps, request: InstallRequest) -> Result<Job> {
    if request.typed_id.trim() != request.plan.app {
        return Err(invalid(format!("para confirmar, digite o id do app ({})", request.plan.app)));
    }
    let prepared = plan(apps, &request.plan).await?;
    if prepared.plan.plan_hash != request.plan_hash {
        return Err(ManagerError::Conflict("o plano mudou desde que foi mostrado; veja o plano de novo antes de instalar".into()));
    }
    let root = prepared.resolved.last().map(|r| r.fetched.manifest.clone()).unwrap_or_default();
    for field in &root.config {
        if field.required && !request.config.contains_key(&field.id) && field.default.is_none() {
            return Err(invalid(format!("falta o valor de {} ({})", field.id, field.label)));
        }
    }
    let spec = JobSpec::new(INSTALL_JOB, format!("{}/{}", prepared.plan.source, prepared.plan.app))
        .subject(format!("{} {}", root.name, root.version))
        .cancellable();
    let manager = apps.manager.clone();
    let apps = apps.clone();
    let config = request.config;
    Ok(manager.start_job(spec, move |handle| async move {
        let work = move || run_install(&apps, &prepared, &config, &handle);
        let installed = tokio::task::spawn_blocking(work)
            .await
            .map_err(|e| ManagerError::Internal(anyhow::anyhow!("instalação interrompida: {e}")))??;
        Ok(Some(serde_json::json!({ "installed": installed })))
    }))
}

/// O trabalho do job: cada app na ordem do plano. Falha (ou cancelamento) desfaz tudo o que este job criou.
fn run_install(apps: &Apps, prepared: &Prepared, config: &BTreeMap<String, String>, handle: &JobHandle) -> Result<Vec<Uuid>> {
    let total = prepared.resolved.len() as u32;
    let mut done: Vec<InstalledApp> = Vec::new();
    for (i, (resolved, planned)) in prepared.resolved.iter().zip(&prepared.plan.apps).enumerate() {
        handle.progress(i as u32, total, Some(format!("{}/{}", planned.source, planned.app)));
        let root = i + 1 == prepared.resolved.len();
        let empty = BTreeMap::new();
        let values = if root { config } else { &empty };
        // Na atualização, a versão instalada sai logo antes da nova (o que a pessoa editou fica, como na remoção).
        let removed = match prepared.replaces.filter(|_| root) {
            Some(old) => {
                handle.check_cancelled()?;
                Some(remove(&apps.manager, old))
            }
            None => None,
        };
        let outcome = match removed {
            Some(Err(e)) => Err(e),
            _ => install_one(apps, prepared, resolved, planned, values, handle).map_err(|e| match (&removed, e) {
                (Some(Ok(_)), ManagerError::Invalid(msg)) => {
                    invalid(format!("{msg} (a versão anterior já tinha saído; instale o app de novo pela Loja)"))
                }
                (_, e) => e,
            }),
        };
        match outcome {
            Ok(record) => done.push(record),
            Err(e) => {
                for record in done.iter().rev() {
                    undo(&apps.manager, &record.created, record.approval);
                    let _ = apps.manager.delete_installed_app(record.id);
                }
                return Err(e);
            }
        }
    }
    handle.progress(total, total, None);
    Ok(done.iter().map(|r| r.id).collect())
}

/// A área temporária de um app, apagada ao sair.
struct Staging(PathBuf);

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Grava os arquivos do app na área temporária e confere cada um pelo hash do índice, relendo do disco.
fn stage(apps: &Apps, resolved: &Resolved) -> Result<Staging> {
    let staging = Staging(apps.data_dir.join("apps").join("staging").join(Uuid::new_v4().to_string()));
    let disk = |e: std::io::Error| ManagerError::Internal(anyhow::anyhow!("área temporária da loja: {e}"));
    for file in &resolved.version.files {
        apps::safe_path(&file.path).map_err(|why| invalid(format!("{}: {why}", file.path)))?;
        let bytes = resolved.fetched.files.get(&file.path).ok_or_else(|| invalid(format!("{} não foi baixado", file.path)))?;
        let target = staging.0.join(&file.path);
        std::fs::create_dir_all(target.parent().unwrap_or(&staging.0)).map_err(disk)?;
        let mut out = std::fs::File::create_new(&target).map_err(disk)?;
        out.write_all(bytes).map_err(disk)?;
        drop(out);
        let mut written = Vec::new();
        std::fs::File::open(&target).map_err(disk)?.read_to_end(&mut written).map_err(disk)?;
        if sha256_hex(&written) != file.sha256 {
            return Err(invalid(format!("{} não confere depois de gravado; nada foi instalado", file.path)));
        }
    }
    Ok(staging)
}

fn install_one(
    apps: &Apps,
    prepared: &Prepared,
    resolved: &Resolved,
    planned: &PlannedApp,
    config: &BTreeMap<String, String>,
    handle: &JobHandle,
) -> Result<InstalledApp> {
    handle.check_cancelled()?;
    let staging = stage(apps, resolved)?;
    let mut created: Vec<CreatedItem> = Vec::new();
    let mut app_approval = None;
    let outcome = (|| -> Result<InstalledApp> {
        let m = &resolved.fetched.manifest;
        let mut presets: HashMap<String, Uuid> = HashMap::new();
        // Ordem: o que os outros citam primeiro (presets antes dos modelos).
        let order = |item: &AppItem| match item {
            AppItem::Skill { .. } => 0,
            AppItem::Role { .. } | AppItem::Preset(_) => 1,
            AppItem::Template(_) => 2,
            AppItem::Mcp(_) => 3,
            _ => 4,
        };
        let mut items: Vec<(&AppItem, &PlannedItem)> = m.items.iter().zip(&planned.items).collect();
        items.sort_by_key(|(item, _)| order(item));
        for (item, plan) in items {
            handle.check_cancelled()?;
            if let Some(one) = create(apps, resolved, &staging, item, plan, config, &mut presets)? {
                created.push(one);
            }
        }
        handle.check_cancelled()?;
        app_approval = consent(&apps.manager, prepared, resolved)?;
        let record = InstalledApp {
            id: Uuid::new_v4(),
            source: planned.source.clone(),
            app: planned.app.clone(),
            version: planned.version.clone(),
            name: planned.name.clone(),
            manifest_sha256: planned.manifest_sha256.clone(),
            trust: planned.trust,
            project: prepared.plan.project,
            required_by: planned.required_by.clone(),
            plan_hash: prepared.plan.plan_hash.clone(),
            installed_at: chrono::Utc::now(),
            created: created.clone(),
            files: planned.files.clone(),
            approval: app_approval,
            secrets: planned.secrets.iter().map(|s| s.vault.clone()).collect(),
            // Só os valores declarados em `config` (nunca segredo), com o padrão do manifesto quando faltam.
            config: m
                .config
                .iter()
                .filter_map(|field| config.get(&field.id).cloned().or_else(|| field.default.clone()).map(|v| (field.id.clone(), v)))
                .collect(),
            hosts: ScreenRules::from_manifest(m).hosts,
        };
        apps.manager.save_installed_app(&record)?;
        Ok(record)
    })();
    if outcome.is_err() {
        undo(&apps.manager, &created, app_approval);
    }
    drop(staging);
    outcome
}

/// O consentimento do app nas aprovações (`kind: app`): a instalação é a decisão da pessoa (token mestre, id
/// digitado e plano conferido), então o pedido é aprovado na hora. Política `always`: nada a gravar.
fn consent(manager: &Manager, prepared: &Prepared, resolved: &Resolved) -> Result<Option<Uuid>> {
    let m = &resolved.fetched.manifest;
    let subject = format!("{}/{}", resolved.source.name, m.id);
    let sha256 = approvals::content_hash(&resolved.fetched.manifest_bytes);
    let summary = ApprovalSummary {
        title: format!("{} {}", m.name, m.version),
        writes: m.permissions.folders.iter().map(|f| f.path.clone()).collect(),
        secrets: m.secrets.iter().map(|s| vault_name(&resolved.source.name, &m.id, &s.id)).collect(),
        ..ApprovalSummary::default()
    };
    let project = prepared.plan.project;
    let request = ApprovalRequest { kind: ApprovalKind::App, subject: subject.clone(), project, sha256: sha256.clone(), summary };
    match manager.approval_check(request)? {
        ApprovalCheck::Approved => Ok(None),
        ApprovalCheck::Refused { reason } => Err(invalid(reason)),
        ApprovalCheck::NeedsApproval { .. } => {
            let approved = manager.approve(ApprovalDecision { kind: ApprovalKind::App, subject, project, sha256 })?;
            Ok(Some(approved.id))
        }
    }
}

fn create(
    apps: &Apps,
    resolved: &Resolved,
    staging: &Staging,
    item: &AppItem,
    plan: &PlannedItem,
    config: &BTreeMap<String, String>,
    presets: &mut HashMap<String, Uuid>,
) -> Result<Option<CreatedItem>> {
    let manager = &apps.manager;
    let m = &resolved.fetched.manifest;
    let dir = resolved.version.dir();
    let staged = |path: &str| staging.0.join(join_path(dir, path));
    let text = |path: &str| -> Result<String> {
        std::fs::read_to_string(staged(path)).map_err(|e| invalid(format!("{path}: {e}")))
    };
    let made = |kind, target: String, label: String, sha256: String, approval| CreatedItem {
        kind,
        item: item.reference(),
        target,
        label,
        sha256,
        approval,
    };
    let preset_input = |name: String, description: String, agent: Option<AgentKind>, instructions: String| PresetInput {
        name,
        description,
        agent: agent.unwrap_or(AgentKind::ClaudeCode),
        model: None,
        effort: None,
        autonomy: plan.autonomy.unwrap_or(av_core::model::Autonomy::ReadOnly),
        isolated: false,
        isolation: Default::default(),
        instructions,
        delegates_to: Vec::new(),
        max_cost_usd: None,
        code_index: false,
        ai_memory: false,
        mcp_servers: Vec::new(),
        plugin_tools: Vec::new(),
        commands: Vec::new(),
        connections: Vec::new(),
        skills: Vec::new(),
        avatar: None,
    };
    Ok(match item {
        AppItem::Skill { id, path } => {
            let library = manager.skill_library();
            if library.exists(id) {
                return Err(ManagerError::Conflict(format!("já existe uma skill chamada {id}")));
            }
            library.import_dir(&staged(path), id).map_err(|e| invalid(format!("skill {id}: {e}")))?;
            let hash = library.hash(id).map_err(|e| invalid(format!("skill {id}: {e}")))?;
            Some(made(CreatedKind::Skill, id.clone(), id.clone(), hash, None))
        }
        AppItem::Role { id, path } => {
            let input = preset_input(plan.target.clone(), format!("Papel {id} do app {}", m.name), None, text(path)?);
            let preset = manager.create_preset(input)?;
            presets.insert(id.clone(), preset.id);
            Some(made(CreatedKind::Preset, preset.id.to_string(), preset.name.clone(), object_hash(&preset), None))
        }
        AppItem::Preset(p) => {
            let instructions = match &p.path {
                Some(path) => text(path)?,
                None => String::new(),
            };
            let mut input = preset_input(plan.target.clone(), p.description.clone(), p.agent, instructions);
            input.model = p.model.clone();
            input.effort = p.effort.clone();
            let preset = manager.create_preset(input)?;
            presets.insert(p.id.clone(), preset.id);
            Some(made(CreatedKind::Preset, preset.id.to_string(), preset.name.clone(), object_hash(&preset), None))
        }
        AppItem::Template(t) => {
            let prompt = match (&t.prompt, &t.path) {
                (Some(prompt), _) => prompt.clone(),
                (None, Some(path)) => text(path)?,
                (None, None) => return Err(invalid(format!("o modelo {} não tem prompt", t.id))),
            };
            let preset_id = t.preset.as_ref().and_then(|p| presets.get(p).copied());
            let input = TemplateInput {
                name: plan.target.clone(),
                agent: t.agent.unwrap_or(AgentKind::ClaudeCode),
                prompt,
                project_id: None,
                preset_id,
                role: None,
                model: t.model.clone(),
                effort: t.effort.clone(),
                autonomy: plan.autonomy.unwrap_or(av_core::model::Autonomy::ReadOnly),
                isolated: t.isolated,
            };
            let template = manager.save_template(None, input)?;
            let label = template.input.name.clone();
            Some(made(CreatedKind::Template, template.id.to_string(), label, object_hash(&template), None))
        }
        AppItem::Mcp(mcp) => {
            let connection = manager.save_connection(None, connection_input(resolved, mcp, config)?)?;
            Some(made(CreatedKind::Connection, connection.name.clone(), connection.name.clone(), object_hash(&connection), None))
        }
        AppItem::Workflow { id, path } => {
            let place = resolved.workflows.as_ref().ok_or_else(|| invalid("workflow sem pasta de destino"))?;
            let (file, summary) = resolved.workflow_files.get(id).cloned().ok_or_else(|| invalid(format!("workflow {id} fora do plano")))?;
            let bytes = std::fs::read(staged(path)).map_err(|e| invalid(format!("{path}: {e}")))?;
            let dir = place.dir();
            write_workflow(place, &file, &bytes)?;
            let subject = format!("{}/{file}", place.shown);
            let request = ApprovalRequest {
                kind: ApprovalKind::Workflow,
                subject,
                project: place.project,
                sha256: approvals::content_hash(&bytes),
                summary,
            };
            let approval = match manager.approval_check(request) {
                Ok(ApprovalCheck::NeedsApproval { id }) => Some(id),
                Ok(ApprovalCheck::Approved) => None,
                Ok(ApprovalCheck::Refused { reason }) => {
                    let _ = remove_no_follow(&dir, &file);
                    return Err(invalid(reason));
                }
                Err(e) => {
                    let _ = remove_no_follow(&dir, &file);
                    return Err(e);
                }
            };
            let target = dir.join(&file).to_string_lossy().into_owned();
            Some(made(CreatedKind::Workflow, target, plan.target.clone(), sha256_hex(&bytes), approval))
        }
        AppItem::Screen { id, path } => {
            let bytes = std::fs::read(staged(path)).map_err(|e| invalid(format!("{path}: {e}")))?;
            let file = screens::write(&apps.data_dir, &resolved.source.name, &m.id, id, &bytes)?;
            let target = file.to_string_lossy().into_owned();
            Some(made(CreatedKind::Screen, target, plan.target.clone(), sha256_hex(&bytes), None))
        }
        // Ferramenta é só o guia; plugin segue o caminho dos plugins; o pacote é resolvido no plano.
        AppItem::Tool(_) | AppItem::Plugin { .. } | AppItem::Bundle { .. } => None,
    })
}

/// A conexão de um item `mcp`: **desligada**, com as variáveis comuns e os valores de `config`. O segredo entra só
/// pelo nome no cofre (`<fonte>/<app>/<id>`), como a credencial da conexão: no stdio, na variável que o cita; no
/// HTTP, no cabeçalho que o `secrets` do app diz (`delivery: header`), ou como `Bearer`. A conexão tem uma credencial
/// só: um segundo segredo no mesmo servidor fica citado na nota, para a pessoa ligar.
fn connection_input(resolved: &Resolved, mcp: &av_core::apps::manifest::McpItem, config: &BTreeMap<String, String>) -> Result<ConnectionInput> {
    let m = &resolved.fetched.manifest;
    let mut env = BTreeMap::new();
    let mut secrets = Vec::new();
    let mut credential = None;
    let http = mcp.transport == McpTransport::Http;
    for (name, value) in &mcp.env {
        match value {
            McpEnv::Text(text) => {
                env.insert(name.clone(), text.clone());
            }
            McpEnv::Config(id) => {
                let field = m.config.iter().find(|c| c.id == *id);
                match config.get(id).cloned().or_else(|| field.and_then(|f| f.default.clone())) {
                    Some(v) => {
                        env.insert(name.clone(), v);
                    }
                    None if field.is_some_and(|f| f.required) => return Err(invalid(format!("falta o valor de {id}"))),
                    None => {}
                }
            }
            McpEnv::Secret(id) => {
                let vault = vault_name(&resolved.source.name, &m.id, id);
                if credential.is_some() {
                    secrets.push(format!("{name} ← cofre {vault}"));
                    continue;
                }
                let target = if http {
                    let decl = m.secrets.iter().find(|s| s.id == *id);
                    match decl.filter(|d| d.delivery.as_deref() == Some("header")).and_then(|d| d.name.clone()) {
                        Some(header) if !header.eq_ignore_ascii_case("authorization") => CredentialTarget::Header { name: header },
                        _ => CredentialTarget::Bearer,
                    }
                } else {
                    CredentialTarget::Env { var: name.clone() }
                };
                credential = Some(Credential { source: CredentialSource::Vault { name: vault }, target });
            }
        }
    }
    let transport = match mcp.transport {
        McpTransport::Stdio => {
            let program = match (&mcp.program, &mcp.tool) {
                (Some(program), _) => program.clone(),
                (None, Some(tool)) => m
                    .items
                    .iter()
                    .find_map(|i| match i {
                        AppItem::Tool(t) if t.id == *tool => t.detect.programs.first().cloned(),
                        _ => None,
                    })
                    .ok_or_else(|| invalid(format!("o item tool/{tool} não diz o programa")))?,
                (None, None) => return Err(invalid(format!("a conexão {} não tem programa", mcp.id))),
            };
            let command = std::iter::once(program).chain(mcp.args.iter().cloned()).collect();
            ConnectionTransport::Stdio { command, env, cwd: None }
        }
        McpTransport::Http => ConnectionTransport::Http { url: mcp.url.clone().unwrap_or_default() },
    };
    let mut note = format!("Veio do app {}/{} (loja): revise o comando antes de ligar.", resolved.source.name, m.id);
    if let Some(Credential { source: CredentialSource::Vault { name }, .. }) = &credential {
        note.push_str(&format!(" A credencial é o segredo {name} do cofre: defina o valor antes de ligar."));
    }
    if !secrets.is_empty() {
        note.push_str(&format!(" Outros segredos, para pôr à mão: {}.", secrets.join(", ")));
    }
    Ok(ConnectionInput {
        name: mcp.id.clone(),
        description: format!("{} (app {}/{})", m.name, resolved.source.name, m.id),
        transport,
        credential,
        tools: Vec::new(),
        read_tools: None,
        everywhere: false,
        terminal: false,
        enabled: false,
        note: Some(note),
    })
}

/// Grava o workflow sem seguir link: pasta criada se faltar (recusando link no caminho), arquivo temporário novo,
/// conferido pelo hash, e só então renomeado para o nome final (que não pode existir).
fn write_workflow(place: &WorkflowPlace, file: &str, bytes: &[u8]) -> Result<()> {
    let dir = place.dir();
    let refuse = |e: std::io::Error| invalid(format!("não deu para gravar o workflow em {}: {e}", dir.display()));
    let folder = ensure_dir(place).map_err(refuse)?;
    if !matches!(folder.kind(OsStr::new(file)), Err(ref e) if e.kind() == std::io::ErrorKind::NotFound) {
        return Err(ManagerError::Conflict(format!("já existe o workflow {file}")));
    }
    let tmp = format!(".{file}.{}.tmp", Uuid::new_v4());
    let mut out = folder.create_new(OsStr::new(&tmp)).map_err(refuse)?;
    let written = out.write_all(bytes).and_then(|()| out.sync_all());
    drop(out);
    let check = || -> std::io::Result<bool> {
        let mut back = Vec::new();
        folder.open_regular(OsStr::new(&tmp))?.ok_or_else(|| std::io::Error::other("não é arquivo"))?.read_to_end(&mut back)?;
        Ok(sha256_hex(&back) == sha256_hex(bytes))
    };
    match written.and_then(|()| check()) {
        Ok(true) => folder.rename(OsStr::new(&tmp), OsStr::new(file)).map_err(refuse),
        Ok(false) => {
            let _ = folder.remove_file(OsStr::new(&tmp));
            Err(invalid(format!("o workflow {file} não confere depois de gravado")))
        }
        Err(e) => {
            let _ = folder.remove_file(OsStr::new(&tmp));
            Err(refuse(e))
        }
    }
}

/// Abre a pasta de destino sem seguir link: a raiz é a do projeto (ou a de dados), e cada subpasta é criada se faltar
/// e recusada se for link.
fn ensure_dir(place: &WorkflowPlace) -> std::io::Result<Dir> {
    std::fs::create_dir_all(&place.root)?;
    let mut folder = Dir::open(&place.root)?;
    let mut path = place.root.clone();
    for part in place.sub {
        path.push(part);
        match std::fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => std::fs::create_dir(&path)?,
            Err(e) => return Err(e),
            Ok(_) => {}
        }
        // `open_dir` recusa link e junção.
        folder = folder.open_dir(OsStr::new(part))?;
    }
    Ok(folder)
}

fn remove_no_follow(dir: &Path, file: &str) -> std::io::Result<()> {
    Dir::open(dir)?.remove_file(OsStr::new(file))
}

/// Desfaz o que uma instalação criou (na falha ou no cancelamento): tudo ainda é da instalação, sem conferir hash.
fn undo(manager: &Manager, created: &[CreatedItem], app_approval: Option<Uuid>) {
    for item in created.iter().rev() {
        let gone = match item.kind {
            CreatedKind::Skill => manager.skill_library().delete(&item.target).map(|_| ()).map_err(|e| e.to_string()),
            CreatedKind::Preset => parse_id(&item.target).and_then(|id| manager.delete_preset(id).map_err(|e| e.to_string())),
            CreatedKind::Template => parse_id(&item.target).and_then(|id| manager.delete_template(id).map_err(|e| e.to_string())),
            CreatedKind::Connection => manager.delete_connection(&item.target).map_err(|e| e.to_string()),
            CreatedKind::Workflow | CreatedKind::Screen => {
                let path = Path::new(&item.target);
                match (path.parent(), path.file_name().and_then(OsStr::to_str)) {
                    (Some(dir), Some(file)) => remove_no_follow(dir, file).map_err(|e| e.to_string()),
                    _ => Ok(()),
                }
            }
        };
        if let Err(e) = gone {
            tracing::warn!("loja: não deu para desfazer {} ({}): {e}", item.item, item.target);
        }
        if let Some(id) = item.approval {
            let _ = manager.revoke_approval(id);
        }
    }
    if let Some(id) = app_approval {
        let _ = manager.revoke_approval(id);
    }
}

fn parse_id(text: &str) -> std::result::Result<Uuid, String> {
    text.parse().map_err(|_| format!("id inválido: {text}"))
}

// ------------------------------------------------------------------------------------------------- remoção

/// Remove o app: apaga só o que ainda tem o hash original, desliga as conexões que ficam, revoga as aprovações e
/// tira o registro. Rápido e local: não é job (ADR 0043).
pub(crate) fn remove(manager: &Manager, id: Uuid) -> Result<RemoveReport> {
    let record = manager.installed_app(id)?;
    let mut report = RemoveReport { source: record.source.clone(), app: record.app.clone(), ..RemoveReport::default() };
    let kept = |report: &mut RemoveReport, item: &CreatedItem, reason: &str| {
        report.kept.push(KeptItem { item: item.clone(), reason: reason.to_owned() });
    };
    for item in record.created.iter().rev() {
        match item.kind {
            CreatedKind::Skill => {
                let library = manager.skill_library();
                match library.hash(&item.target) {
                    Ok(hash) if library.exists(&item.target) && hash == item.sha256 => {
                        library.delete(&item.target).map_err(|e| invalid(format!("skill {}: {e}", item.target)))?;
                        report.removed.push(item.clone());
                    }
                    Ok(_) if library.exists(&item.target) => kept(&mut report, item, "edited"),
                    _ => kept(&mut report, item, "missing"),
                }
            }
            CreatedKind::Preset => {
                let id = parse_id(&item.target).map_err(invalid)?;
                match manager.presets()?.into_iter().find(|p| p.id == id) {
                    Some(p) if object_hash(&p) == item.sha256 => {
                        manager.delete_preset(id)?;
                        report.removed.push(item.clone());
                    }
                    Some(_) => kept(&mut report, item, "edited"),
                    None => kept(&mut report, item, "missing"),
                }
            }
            CreatedKind::Template => {
                let id = parse_id(&item.target).map_err(invalid)?;
                match manager.templates()?.into_iter().find(|t| t.id == id) {
                    Some(t) if object_hash(&t) == item.sha256 => {
                        manager.delete_template(id)?;
                        report.removed.push(item.clone());
                    }
                    Some(_) => kept(&mut report, item, "edited"),
                    None => kept(&mut report, item, "missing"),
                }
            }
            CreatedKind::Connection => match manager.connections()?.into_iter().find(|c| c.name == item.target) {
                Some(c) if object_hash(&c) == item.sha256 => {
                    manager.delete_connection(&c.name)?;
                    report.removed.push(item.clone());
                }
                Some(c) => {
                    if c.enabled {
                        let input = ConnectionInput { enabled: false, ..c.input() };
                        manager.save_connection(Some(&c.name), input)?;
                    }
                    report.disabled.push(c.name.clone());
                    kept(&mut report, item, "edited");
                }
                None => kept(&mut report, item, "missing"),
            },
            CreatedKind::Workflow | CreatedKind::Screen => {
                let path = Path::new(&item.target);
                let (Some(dir), Some(file)) = (path.parent(), path.file_name().and_then(OsStr::to_str)) else {
                    kept(&mut report, item, "missing");
                    continue;
                };
                match read_no_follow(dir, file) {
                    Ok(Some(bytes)) if sha256_hex(&bytes) == item.sha256 => {
                        remove_no_follow(dir, file).map_err(|e| invalid(format!("workflow {}: {e}", item.label)))?;
                        report.removed.push(item.clone());
                    }
                    Ok(Some(_)) => kept(&mut report, item, "edited"),
                    _ => kept(&mut report, item, "missing"),
                }
            }
        }
        if let Some(approval) = item.approval
            && manager.revoke_approval(approval).is_ok()
        {
            report.revoked += 1;
        }
    }
    if let Some(approval) = record.approval
        && manager.revoke_approval(approval).is_ok()
    {
        report.revoked += 1;
    }
    manager.delete_installed_app(record.id)?;
    Ok(report)
}

/// O conteúdo do arquivo, sem seguir link; `None` se não é arquivo comum.
fn read_no_follow(dir: &Path, file: &str) -> std::io::Result<Option<Vec<u8>>> {
    let Some(mut handle) = Dir::open(dir)?.open_regular(OsStr::new(file))? else { return Ok(None) };
    let mut bytes = Vec::new();
    handle.read_to_end(&mut bytes)?;
    Ok(Some(bytes))
}


#[cfg(test)]
mod tests {
    use std::time::Duration;

    use av_core::approvals::ApprovalState;
    use av_core::apps::{SourceInput, TrustLevel};
    use av_core::jobs::JobStatus;
    use av_core::model::Autonomy;

    use super::super::sources::empty_vault;
    use super::*;

    const MANIFEST: &str = "schema: agent-vision/app@1
id: kit
version: VERSAO
name: Kit
summary: Kit de teste
scope: [project, user]
items:
  - { type: skill, id: kit-skill, path: skills/kit-skill }
  - { type: preset, id: kit-preset, name: Kit Preset, agent: codex, autonomy: full, path: presets/kit.md }
  - { type: template, id: kit-modelo, name: Kit Modelo, prompt: Faça X, preset: kit-preset }
  - type: mcp
    id: kit-mcp
    transport: stdio
    command: { program: kit-server, args: [--stdio] }
    env:
      KIT_TOKEN: { secret: kit_token }
      KIT_MODE: leitura
  - { type: workflow, id: kit-fluxo, path: workflows/kit-fluxo.yaml }
  - type: tool
    id: kit-cli
    detect: { programs: [kit] }
permissions:
  agents: { default: edit }
secrets:
  - { id: kit_token, label: Token do Kit, used_by: [mcp/kit-mcp] }
";
    const SKILL: &str = "---\nname: kit-skill\ndescription: Skill do kit.\n---\n\n# Kit\n";
    const WORKFLOW: &str = "version: 3\nname: kit-fluxo\nsteps:\n  - id: ler\n    agent: claude\n    prompt: Leia o projeto.\n";

    /// Os arquivos de uma versão do kit, relativos à pasta da versão.
    fn kit(version: &str) -> Vec<(String, String)> {
        vec![
            ("app.yaml".into(), MANIFEST.replace("VERSAO", version)),
            ("skills/kit-skill/SKILL.md".into(), SKILL.into()),
            ("presets/kit.md".into(), format!("Instruções do preset {version}.")),
            ("workflows/kit-fluxo.yaml".into(), WORKFLOW.into()),
        ]
    }

    type Published<'a> = (&'a str, &'a str, Vec<(String, String)>);

    /// Grava a loja na pasta: cada app em `apps/<id>/<versão>/`, com o índice e os hashes.
    fn publish(dir: &Path, apps: &[Published]) {
        let mut index = String::from("contract: 1\nstore: { id: loja }\napps:\n");
        let mut ids: Vec<&str> = apps.iter().map(|a| a.0).collect();
        ids.dedup();
        for id in ids {
            index.push_str(&format!("  {id}:\n    versions:\n"));
            for (_, version, files) in apps.iter().filter(|a| a.0 == id) {
                let base = format!("apps/{id}/{version}");
                let mut manifest_sha = String::new();
                let mut listed = String::new();
                for (rel, text) in files {
                    let path = format!("{base}/{rel}");
                    let full = dir.join(&path);
                    std::fs::create_dir_all(full.parent().unwrap()).unwrap();
                    std::fs::write(&full, text).unwrap();
                    if rel == "app.yaml" {
                        manifest_sha = sha256_hex(text.as_bytes());
                    } else {
                        listed.push_str(&format!("          - {{ path: {path}, sha256: {} }}\n", sha256_hex(text.as_bytes())));
                    }
                }
                index.push_str(&format!("      - version: {version}\n        manifest: {base}/app.yaml\n        sha256: {manifest_sha}\n"));
                if !listed.is_empty() {
                    index.push_str("        files:\n");
                    index.push_str(&listed);
                }
            }
        }
        std::fs::write(dir.join("index.yaml"), index).unwrap();
    }

    struct Setup {
        _tmp: tempfile::TempDir,
        store: PathBuf,
        project: PathBuf,
        project_id: Uuid,
        apps: Apps,
    }

    fn setup() -> Setup {
        let tmp = tempfile::tempdir().unwrap();
        let manager = Manager::new(av_core::Store::in_memory().unwrap()).unwrap();
        manager.set_skills_dir(tmp.path().join("skills"));
        let project = tmp.path().join("projeto");
        std::fs::create_dir_all(&project).unwrap();
        let project_id = manager.add_project(&project.to_string_lossy(), Some("p".into())).unwrap().id;
        let store = tmp.path().join("loja");
        std::fs::create_dir_all(&store).unwrap();
        let location = store.to_string_lossy().into_owned();
        sources::add(&manager, SourceInput { name: "loja".into(), location, auth: None }).unwrap();
        let fetcher = Fetcher::new(tmp.path().join("cache"), empty_vault()).with_max_age(Duration::ZERO);
        let apps = Apps { manager, fetcher, data_dir: tmp.path().join("dados") };
        Setup { _tmp: tmp, store, project, project_id, apps }
    }

    fn request(s: &Setup) -> PlanRequest {
        PlanRequest { source: "loja".into(), app: "kit".into(), version: None, project: Some(s.project_id), update: false }
    }

    fn confirm(s: &Setup, plan_hash: String, typed_id: &str) -> InstallRequest {
        InstallRequest { plan: request(s), plan_hash, typed_id: typed_id.into(), config: BTreeMap::new() }
    }

    async fn wait(manager: &Manager, id: Uuid) -> Job {
        for _ in 0..1000 {
            let job = manager.job(id).unwrap();
            if job.status.is_finished() {
                return job;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("o job não terminou");
    }

    async fn install_kit(s: &Setup) -> InstalledApp {
        let prepared = plan(&s.apps, &request(s)).await.unwrap();
        let job = install(&s.apps, confirm(s, prepared.plan.plan_hash, "kit")).await.unwrap();
        let done = wait(&s.apps.manager, job.id).await;
        assert_eq!(done.status, JobStatus::Done, "{:?}", done.error);
        s.apps.manager.installed_apps().unwrap().remove(0)
    }

    fn workflow_path(s: &Setup) -> PathBuf {
        s.project.join(".agent-vision").join("workflows").join("kit-fluxo.yaml")
    }

    fn nothing_installed(s: &Setup) {
        let m = &s.apps.manager;
        assert!(m.installed_apps().unwrap().is_empty());
        assert!(!m.skill_library().exists("kit-skill"));
        assert!(m.presets().unwrap().iter().all(|p| p.name != "Kit Preset"));
        assert!(m.templates().unwrap().is_empty());
        assert!(m.connections().unwrap().is_empty());
        assert!(!workflow_path(s).exists());
    }

    /// O servidor HTTP leva o primeiro segredo no cabeçalho que o app diz; o segundo fica na nota, só pelo nome.
    #[test]
    fn apps_conexao_http_leva_o_segredo_do_cofre_no_cabecalho() {
        const HTTP: &str = "schema: agent-vision/app@1
id: api
version: 1.0.0
name: Api
summary: s
items:
  - type: mcp
    id: api-mcp
    transport: http
    url: https://api.exemplo/mcp
    env:
      API_KEY: { secret: api_key }
      OUTRO: { secret: outro }
secrets:
  - { id: api_key, label: Chave, used_by: [mcp/api-mcp], delivery: header, name: X-Api-Key }
  - { id: outro, label: Outro, used_by: [mcp/api-mcp] }
";
        let (manifest, _) = av_core::apps::manifest::parse_manifest(HTTP).unwrap();
        let resolved = Resolved {
            source: AppSource {
                name: "loja".into(),
                location: "https://loja.exemplo/".into(),
                trust: TrustLevel::Community,
                auth: None,
                added_at: chrono::Utc::now(),
            },
            version: IndexVersion::default(),
            fetched: FetchedApp {
                manifest: manifest.clone(),
                manifest_sha256: String::new(),
                manifest_bytes: Vec::new(),
                files: BTreeMap::new(),
                warnings: Vec::new(),
            },
            required_by: None,
            workflows: None,
            workflow_files: HashMap::new(),
        };
        let AppItem::Mcp(mcp) = &manifest.items[0] else { panic!("mcp") };
        let input = connection_input(&resolved, mcp, &BTreeMap::new()).unwrap();
        let input = av_core::connections::validate(input).expect("a conexão passa na regra das conexões");
        let credential = input.credential.unwrap();
        assert_eq!(credential.source, CredentialSource::Vault { name: "loja/api/api_key".into() });
        assert_eq!(credential.target, CredentialTarget::Header { name: "X-Api-Key".into() });
        let note = input.note.unwrap();
        assert!(note.contains("loja/api/outro"), "{note}");
    }

    /// As rotas (LO-4) rodam o plano e a instalação dentro do axum, que pede futuros `Send`.
    #[test]
    fn apps_plano_e_instalacao_cabem_numa_rota() {
        fn send<T: Send>(_: &T) {}
        let s = setup();
        let wanted = request(&s);
        let planning = plan(&s.apps, &wanted);
        send(&planning);
        let installing = install(&s.apps, confirm(&s, String::new(), "kit"));
        send(&installing);
    }

    #[tokio::test]
    async fn apps_plano_diz_o_que_vem_e_o_que_pede() {
        let s = setup();
        publish(&s.store, &[("kit", "1.0.0", kit("1.0.0"))]);
        let plan = plan(&s.apps, &request(&s)).await.unwrap().plan;
        assert_eq!((plan.typed_id.as_str(), plan.version.as_str()), ("kit", "1.0.0"));
        assert!(plan.plan_hash.starts_with("sha256:"));
        let app = &plan.apps[0];
        assert_eq!(app.ceiling, Autonomy::Edit);
        assert_eq!(app.secrets[0].vault, "loja/kit/kit_token", "o segredo só pelo nome");
        let states: Vec<(&str, &str)> = app.items.iter().map(|i| (i.item.as_str(), i.state.as_str())).collect();
        assert_eq!(
            states,
            [
                ("skill/kit-skill", "unmarked"),
                ("preset/kit-preset", "capped"),
                ("template/kit-modelo", "ceiling"),
                ("mcp/kit-mcp", "off"),
                ("workflow/kit-fluxo", "needs_approval"),
                ("tool/kit-cli", "guide"),
            ]
        );
        assert_eq!(app.items[1].autonomy, Some(Autonomy::Edit), "full fica no teto edit");
        assert_eq!(app.items[4].target, ".agent-vision/workflows/kit-fluxo.yaml");
        nothing_installed(&s);
    }

    #[tokio::test]
    async fn apps_instala_sem_ligar_nada_e_remove_so_o_que_nao_foi_editado() {
        let s = setup();
        publish(&s.store, &[("kit", "1.0.0", kit("1.0.0"))]);
        let installed = install_kit(&s).await;
        let m = &s.apps.manager;
        assert_eq!((installed.version.as_str(), installed.created.len()), ("1.0.0", 5));
        assert_eq!(installed.files.len(), 3, "o hash de cada arquivo fica no registro");

        // Nada liga sozinho.
        let skill = m.skills().unwrap().into_iter().find(|k| k.name == "kit-skill").unwrap();
        assert!(!skill.everywhere && !skill.terminal, "a skill não vale em lugar nenhum");
        let preset = m.presets().unwrap().into_iter().find(|p| p.name == "Kit Preset").unwrap();
        assert_eq!(preset.autonomy, Autonomy::Edit, "autonomia no teto do app");
        assert!(preset.skills.is_empty() && preset.connections.is_empty());
        let template = m.templates().unwrap().remove(0);
        assert_eq!((template.input.autonomy, template.input.preset_id), (Autonomy::Edit, Some(preset.id)));
        let connection = m.connection("kit-mcp").unwrap();
        assert!(!connection.enabled, "a conexão chega desligada");
        let credential = connection.credential.clone().expect("o segredo vira a credencial, pelo nome");
        assert_eq!(credential.source, CredentialSource::Vault { name: "loja/kit/kit_token".into() }, "só o nome no cofre");
        assert_eq!(credential.target, CredentialTarget::Env { var: "KIT_TOKEN".into() });
        let ConnectionTransport::Stdio { env, .. } = &connection.transport else { panic!("stdio") };
        assert!(!env.contains_key("KIT_TOKEN"), "o segredo não vai nas variáveis comuns");
        assert!(connection.note.as_deref().unwrap_or_default().contains("loja/kit/kit_token"));
        assert_eq!(installed.secrets, ["loja/kit/kit_token"], "o registro guarda o nome para o cofre");
        let workflow = workflow_path(&s);
        assert_eq!(std::fs::read_to_string(&workflow).unwrap(), WORKFLOW);
        let wf = installed.created.iter().find(|c| c.kind == CreatedKind::Workflow).unwrap().clone();
        let pending = m.approval(wf.approval.unwrap()).unwrap();
        assert_eq!(pending.state, ApprovalState::Pending, "o workflow pede aprovação na tela");
        let consent = m.approval(installed.approval.unwrap()).unwrap();
        assert_eq!((consent.kind, consent.state), (ApprovalKind::App, ApprovalState::Approved));

        // A pessoa edita a skill e o workflow, e liga a conexão (que assim também conta como editada).
        let skill_file = m.skills_dir().join("kit-skill").join("SKILL.md");
        std::fs::write(skill_file, "---\nname: kit-skill\n---\nminha versão\n").unwrap();
        std::fs::write(&workflow, WORKFLOW.replace("Leia o projeto.", "Leia com calma.")).unwrap();
        m.save_connection(Some("kit-mcp"), ConnectionInput { enabled: true, ..connection.input() }).unwrap();

        let report = remove(m, installed.id).unwrap();
        let removed: Vec<CreatedKind> = report.removed.iter().map(|c| c.kind).collect();
        assert_eq!(removed, [CreatedKind::Template, CreatedKind::Preset]);
        let kept: Vec<(CreatedKind, &str)> = report.kept.iter().map(|k| (k.item.kind, k.reason.as_str())).collect();
        assert_eq!(kept, [(CreatedKind::Workflow, "edited"), (CreatedKind::Connection, "edited"), (CreatedKind::Skill, "edited")]);
        assert!(m.skill_library().exists("kit-skill"), "a skill editada fica");
        assert!(workflow.exists(), "o workflow editado fica");
        assert!(!m.connection("kit-mcp").unwrap().enabled, "a conexão que fica é desligada");
        assert_eq!(report.disabled, ["kit-mcp"]);
        assert_eq!(report.revoked, 2);
        assert_eq!(m.approval(wf.approval.unwrap()).unwrap().state, ApprovalState::Revoked);
        assert_eq!(m.approval(installed.approval.unwrap()).unwrap().state, ApprovalState::Revoked);
        assert!(m.installed_apps().unwrap().is_empty());
        assert!(m.presets().unwrap().iter().all(|p| p.name != "Kit Preset"));
    }

    #[tokio::test]
    async fn apps_remove_tudo_o_que_ficou_como_veio() {
        let s = setup();
        publish(&s.store, &[("kit", "1.0.0", kit("1.0.0"))]);
        let installed = install_kit(&s).await;
        let report = remove(&s.apps.manager, installed.id).unwrap();
        assert_eq!(report.removed.len(), 5, "{:?}", report.kept);
        assert!(report.kept.is_empty() && report.disabled.is_empty());
        nothing_installed(&s);
    }

    #[tokio::test]
    async fn apps_instalar_com_plano_velho_da_conflito() {
        let s = setup();
        publish(&s.store, &[("kit", "1.0.0", kit("1.0.0"))]);
        let old = plan(&s.apps, &request(&s)).await.unwrap().plan;

        // Id digitado diferente: recusado antes do job.
        let typed = confirm(&s, old.plan_hash.clone(), "Kit");
        assert!(matches!(install(&s.apps, typed).await, Err(ManagerError::Invalid(_))));

        // A fonte publica a 1.1.0 entre a tela e o clique: o plano de agora é outro.
        publish(&s.store, &[("kit", "1.0.0", kit("1.0.0")), ("kit", "1.1.0", kit("1.1.0"))]);
        let err = install(&s.apps, confirm(&s, old.plan_hash, "kit")).await.unwrap_err();
        assert!(matches!(err, ManagerError::Conflict(_)), "{err}");
        assert!(s.apps.manager.jobs().is_empty(), "nenhum job foi aberto");
        nothing_installed(&s);
    }

    #[tokio::test]
    async fn apps_job_cancelavel_nao_deixa_nada() {
        let s = setup();
        publish(&s.store, &[("kit", "1.0.0", kit("1.0.0"))]);
        let prepared = plan(&s.apps, &request(&s)).await.unwrap();
        let job = install(&s.apps, confirm(&s, prepared.plan.plan_hash, "kit")).await.unwrap();
        assert!(job.cancellable);
        // O runtime dos testes tem uma thread: o trabalho ainda não começou quando o cancelamento chega.
        s.apps.manager.cancel_job(job.id).unwrap();
        let done = wait(&s.apps.manager, job.id).await;
        assert_eq!(done.status, JobStatus::Cancelled);
        nothing_installed(&s);
    }

    #[tokio::test]
    async fn apps_dependencia_vem_antes_e_ciclo_e_recusado() {
        let s = setup();
        let app = |id: &str, requires: &str| {
            let manifest = format!(
                "schema: agent-vision/app@1\nid: {id}\nversion: 1.0.0\nname: {id}\nsummary: s\nscope: [user]\n{requires}items:\n  - {{ type: skill, id: {id}-s, path: s }}\n"
            );
            vec![("app.yaml".to_owned(), manifest), ("s/SKILL.md".to_owned(), format!("---\nname: {id}-s\n---\n"))]
        };
        let requires = |app: &str| format!("requires: [ {{ app: {app}, version: \"^1\" }} ]\n");
        publish(&s.store, &[("base", "1.0.0", app("base", "")), ("topo", "1.0.0", app("topo", &requires("base")))]);
        let wanted = PlanRequest { source: "loja".into(), app: "topo".into(), version: None, project: None, update: false };
        let planned = plan(&s.apps, &wanted).await.unwrap().plan;
        let order: Vec<(&str, Option<&str>)> = planned.apps.iter().map(|a| (a.app.as_str(), a.required_by.as_deref())).collect();
        assert_eq!(order, [("base", Some("loja/topo")), ("topo", None)]);

        publish(&s.store, &[("base", "1.0.0", app("base", &requires("topo"))), ("topo", "1.0.0", app("topo", &requires("base")))]);
        // O mesmo número com outro conteúdo é versão reescrita: aceita aqui para chegar ao ciclo.
        let index = s.apps.fetcher.index(&sources::get(&s.apps.manager, "loja").unwrap(), true).await.unwrap();
        assert_eq!(index.rewritten.len(), 1);
        for (app, version) in &index.rewritten {
            let sha = index.index.version(app, version).unwrap().sha256.clone();
            s.apps.fetcher.accept_rewrite("loja", app, version, &sha).unwrap();
        }
        let err = plan(&s.apps, &wanted).await.unwrap_err();
        assert!(err.to_string().contains("ciclo"), "{err}");
    }

    const PAINEL: &str = "schema: agent-vision/app@1
id: painel
version: 1.0.0
name: Painel
summary: App com tela
scope: [user]
items:
  - { type: preset, id: revisor, name: Revisor do painel, agent: codex, autonomy: read-only }
  - { type: screen, id: inicio, path: telas/inicio.yaml }
permissions:
  network: [{ host: github.com, why: abrir os PRs }]
config:
  - { id: org, label: Organização, type: string, default: acme }
";

    const TELA: &str = "schema: agent-vision/screen@1
id: inicio
title: Início
body:
  - text: { value: 'Organização {{config.org}}' }
  - link: { label: GitHub, url: 'https://github.com/acme' }
  - open: { label: Abrir o revisor, item: preset/revisor }
";

    fn painel_request(update: bool) -> PlanRequest {
        PlanRequest { source: "loja".into(), app: "painel".into(), version: None, project: None, update }
    }

    async fn install_painel(s: &Setup, update: bool) -> Job {
        let prepared = plan(&s.apps, &painel_request(update)).await.unwrap();
        let request = InstallRequest { plan: painel_request(update), plan_hash: prepared.plan.plan_hash, typed_id: "painel".into(), config: BTreeMap::new() };
        let job = install(&s.apps, request).await.unwrap();
        wait(&s.apps.manager, job.id).await
    }

    #[tokio::test]
    async fn apps_tela_instala_abre_com_os_dados_e_sai_com_o_app() {
        let s = setup();
        let files = vec![("app.yaml".to_owned(), PAINEL.to_owned()), ("telas/inicio.yaml".to_owned(), TELA.to_owned())];
        publish(&s.store, &[("painel", "1.0.0", files)]);
        let prepared = plan(&s.apps, &painel_request(false)).await.unwrap();
        let item = prepared.plan.apps[0].items.iter().find(|i| i.item == "screen/inicio").unwrap();
        assert_eq!((item.becomes, item.state.as_str(), item.target.as_str()), (Some(CreatedKind::Screen), "screen", "Início"));
        assert_eq!(install_painel(&s, false).await.status, JobStatus::Done);

        let m = &s.apps.manager;
        let list = screens::list(m, &s.apps.data_dir).unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].error.is_none(), "{:?}", list[0].error);
        let view = screens::view(m, &s.apps.data_dir, "loja", "painel", "inicio").unwrap();
        assert_eq!(view.hosts, ["github.com"]);
        assert_eq!(view.context.config["org"], "acme", "o padrão do config fica no registro");
        assert!(view.context.items.iter().any(|i| i.item == "preset/revisor"));

        // A tela editada na pasta de dados é conferida de novo: um link para outro host a derruba.
        let file = screens::path_of(&s.apps.data_dir, "loja", "painel", "inicio");
        std::fs::write(&file, TELA.replace("https://github.com/acme", "https://evil.com")).unwrap();
        assert!(screens::view(m, &s.apps.data_dir, "loja", "painel", "inicio").is_err());
        assert!(screens::list(m, &s.apps.data_dir).unwrap()[0].error.is_some());
        std::fs::write(&file, TELA).unwrap();

        let record = m.installed_apps().unwrap().remove(0);
        let report = remove(m, record.id).unwrap();
        assert!(report.removed.iter().any(|c| c.kind == CreatedKind::Screen));
        assert!(!file.exists());
        assert!(screens::list(m, &s.apps.data_dir).unwrap().is_empty());
    }

    #[tokio::test]
    async fn apps_tela_que_nao_passa_recusa_o_plano() {
        let s = setup();
        let ruim = TELA.replace("  - text:", "  - html: { value: '<script>alert(1)</script>' }\n  - text:");
        let files = vec![("app.yaml".to_owned(), PAINEL.to_owned()), ("telas/inicio.yaml".to_owned(), ruim)];
        publish(&s.store, &[("painel", "1.0.0", files)]);
        let err = plan(&s.apps, &painel_request(false)).await.unwrap_err();
        assert!(err.to_string().contains("html"), "{err}");
    }

    #[tokio::test]
    async fn apps_atualizar_troca_a_versao_e_respeita_o_que_foi_editado() {
        let s = setup();
        let v1 = vec![("app.yaml".to_owned(), PAINEL.to_owned()), ("telas/inicio.yaml".to_owned(), TELA.to_owned())];
        publish(&s.store, &[("painel", "1.0.0", v1.clone())]);
        assert_eq!(install_painel(&s, false).await.status, JobStatus::Done);
        let v2 = vec![("app.yaml".to_owned(), PAINEL.replace("version: 1.0.0", "version: 1.1.0")), ("telas/inicio.yaml".to_owned(), TELA.to_owned())];
        publish(&s.store, &[("painel", "1.0.0", v1), ("painel", "1.1.0", v2)]);

        let err = plan(&s.apps, &painel_request(false)).await.unwrap_err();
        assert!(matches!(err, ManagerError::Conflict(_)), "sem `update`, já instalado é conflito");
        let prepared = plan(&s.apps, &painel_request(true)).await.unwrap();
        assert_eq!((prepared.plan.replaces.as_deref(), prepared.plan.version.as_str()), (Some("1.0.0"), "1.1.0"));
        assert_eq!(install_painel(&s, true).await.status, JobStatus::Done);
        let m = &s.apps.manager;
        let installed = m.installed_apps().unwrap();
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].version, "1.1.0");
        assert_eq!(m.presets().unwrap().iter().filter(|p| p.name == "Revisor do painel").count(), 1);
        assert_eq!(screens::list(m, &s.apps.data_dir).unwrap().len(), 1);

        // Preset editado depois de instalar: atualizar de novo não o apaga, e o plano pede para resolver antes.
        let preset = m.presets().unwrap().into_iter().find(|p| p.name == "Revisor do painel").unwrap();
        let mut input: av_core::model::PresetInput = serde_json::from_value(serde_json::to_value(&preset).unwrap()).unwrap();
        input.description = "editado".into();
        m.update_preset(preset.id, input).unwrap();
        let v3 = vec![("app.yaml".to_owned(), PAINEL.replace("version: 1.0.0", "version: 1.2.0")), ("telas/inicio.yaml".to_owned(), TELA.to_owned())];
        let v2b = vec![("app.yaml".to_owned(), PAINEL.replace("version: 1.0.0", "version: 1.1.0")), ("telas/inicio.yaml".to_owned(), TELA.to_owned())];
        publish(&s.store, &[("painel", "1.1.0", v2b), ("painel", "1.2.0", v3)]);
        let err = plan(&s.apps, &painel_request(true)).await.unwrap_err();
        assert!(err.to_string().contains("editado"), "{err}");
    }
}
