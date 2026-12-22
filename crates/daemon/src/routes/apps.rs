//! Rotas da loja de apps (ADR 0055). As regras ficam em `crate::apps` (fontes, busca, plano, instalação e remoção) e
//! no contrato do core (`av_core::apps`).
//!
//! - **Só o token mestre** (sem linha em `scopes.rs`): ler o catálogo vai à rede das fontes, e instalar, remover e
//!   mexer nas fontes são decisões do usuário. Token com escopo, plugin e token de tarefa (MCP) nunca alcançam.
//! - `GET /api/apps` junta o catálogo de todas as fontes, com busca e filtros; a falha de uma fonte vira o erro dela
//!   em `sources`, sem derrubar as outras.
//! - `GET /api/apps/{source}/{app}` traz o detalhe com as versões e, quando a versão baixa e confere, o manifesto.
//! - `POST /api/apps/plan` devolve o plano (com o `plan_hash`); `POST /api/apps/install` confere o id digitado e o
//!   plano **antes** de abrir o job e responde `202` com ele (ADR 0017).
//! - `POST /api/apps/{id}/remove` remove o app instalado (rápido e local: não é job). O plano com `update: true`
//!   troca a versão instalada por outra, com as mesmas confirmações.
//! - `GET /api/apps/screens` lista as telas dos apps instalados; `GET /api/apps/screens/{source}/{app}/{screen}` abre
//!   uma, conferida de novo (`crate::apps::screens`). `POST /api/apps/screens/preview` e `POST /api/apps/validate` só
//!   leem o texto enviado e devolvem os problemas; `POST /api/apps/package` empacota na loja local
//!   (`crate::apps::publish`).

use av_core::apps::index::{CatalogApp, IndexVersion, StoreInfo};
use av_core::apps::installed::{AppPlan, InstalledApp, RemoveReport};
use av_core::apps::manifest::AppManifest;
use av_core::apps::package::PackageInput;
use av_core::apps::screen::{ScreenDoc, ScreenRules, parse_screen};
use av_core::apps::{AppSource, SourceInput, TrustLevel, VersionReq};
use av_core::ManagerError;
use axum::extract::{Path, Query, State};
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{ApiResult, blocking};
use crate::AppState;
use crate::apps::{install, publish, screens, sources};

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/apps", get(catalog))
        .route("/api/apps/installed", get(installed))
        .route("/api/apps/screens", get(list_screens))
        .route("/api/apps/screens/preview", post(preview_screen))
        .route("/api/apps/screens/{source}/{app}/{screen}", get(open_screen))
        .route("/api/apps/validate", post(validate))
        .route("/api/apps/package", post(package))
        .route("/api/apps/plan", post(plan))
        .route("/api/apps/install", post(install_app))
        .route("/api/apps/sources", get(list_sources).post(add_source).delete(remove_source))
        .route("/api/apps/sources/{name}/trusted", post(set_trusted))
        .route("/api/apps/{id}/remove", post(remove))
        .route("/api/apps/{source}/{app}", get(detail))
}

// ------------------------------------------------------------------------------------------------- catálogo

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct CatalogQuery {
    /// Busca no id, no resumo e nas etiquetas (sem diferença de maiúsculas).
    #[serde(default)]
    q: Option<String>,
    /// Só os apps que trazem esse tipo de item (`skill`, `preset`...).
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    trust: Option<TrustLevel>,
    /// Pergunta às fontes mesmo dentro do prazo do cache.
    #[serde(default)]
    refresh: bool,
}

/// O app instalado, resumido no catálogo.
#[derive(Debug, Clone, Serialize)]
struct InstalledRef {
    id: Uuid,
    version: String,
}

/// Um app no catálogo agregado.
#[derive(Debug, Serialize)]
struct CatalogEntry {
    source: String,
    trust: TrustLevel,
    app: String,
    summary: String,
    tags: Vec<String>,
    types: Vec<String>,
    /// A versão que o plano escolhe sem pedido (a mais nova que não está `deprecated`), ou a `latest` do índice.
    #[serde(skip_serializing_if = "Option::is_none")]
    latest: Option<String>,
    versions: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    installed: Option<InstalledRef>,
}

/// Como cada fonte respondeu.
#[derive(Debug, Serialize)]
struct SourceState {
    name: String,
    trust: TrustLevel,
    #[serde(skip_serializing_if = "Option::is_none")]
    store: Option<StoreInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fetched_at: Option<DateTime<Utc>>,
    from_cache: bool,
}

#[derive(Debug, Serialize)]
struct Catalog {
    apps: Vec<CatalogEntry>,
    sources: Vec<SourceState>,
}

/// A versão que o plano escolhe sem pedido, ou a `latest` do índice quando nenhuma serve.
fn default_version(app: &str, entry: &CatalogApp, index: &av_core::apps::index::StoreIndex) -> Option<String> {
    index.resolve(app, &VersionReq::ANY).map(|v| v.version.clone()).or_else(|| entry.latest.clone())
}

async fn catalog(State(s): State<AppState>, Query(query): Query<CatalogQuery>) -> ApiResult<Json<Catalog>> {
    let all = blocking(&s.manager, sources::all).await?;
    let installed = blocking(&s.manager, |m| m.installed_apps()).await?;
    let wanted: Vec<AppSource> = all
        .into_iter()
        .filter(|src| query.source.as_deref().is_none_or(|name| src.name == name))
        .filter(|src| query.trust.is_none_or(|trust| src.trust == trust))
        .collect();
    let fetcher = &s.apps.fetcher;
    let fetched = futures_util::future::join_all(wanted.iter().map(|src| fetcher.index(src, query.refresh))).await;
    let needle = query.q.as_deref().map(str::trim).filter(|q| !q.is_empty()).map(str::to_lowercase);
    let mut out = Catalog { apps: Vec::new(), sources: Vec::new() };
    for (src, result) in wanted.iter().zip(fetched) {
        let index = match result {
            Ok(index) => index,
            Err(e) => {
                out.sources.push(SourceState {
                    name: src.name.clone(),
                    trust: src.trust,
                    store: None,
                    error: Some(e.to_string()),
                    warnings: Vec::new(),
                    fetched_at: None,
                    from_cache: false,
                });
                continue;
            }
        };
        for (id, entry) in &index.index.apps {
            let found = needle.as_deref().is_none_or(|q| {
                id.contains(q) || entry.summary.to_lowercase().contains(q) || entry.tags.iter().any(|t| t.to_lowercase().contains(q))
            });
            let typed = query.kind.as_deref().is_none_or(|kind| entry.types.iter().any(|t| t == kind));
            if !(found && typed) {
                continue;
            }
            out.apps.push(CatalogEntry {
                source: src.name.clone(),
                trust: src.trust,
                app: id.clone(),
                summary: entry.summary.clone(),
                tags: entry.tags.clone(),
                types: entry.types.clone(),
                latest: default_version(id, entry, &index.index),
                versions: entry.versions.iter().map(|v| v.version.clone()).collect(),
                installed: installed
                    .iter()
                    .find(|a| a.source == src.name && a.app == *id)
                    .map(|a| InstalledRef { id: a.id, version: a.version.clone() }),
            });
        }
        out.sources.push(SourceState {
            name: src.name.clone(),
            trust: src.trust,
            store: Some(index.index.store.clone()),
            error: None,
            warnings: index.warnings,
            fetched_at: Some(index.fetched_at),
            from_cache: index.from_cache,
        });
    }
    Ok(Json(out))
}

// ------------------------------------------------------------------------------------------------- detalhe

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct DetailQuery {
    /// Sem ela, a versão que o plano escolheria.
    #[serde(default)]
    version: Option<String>,
}

/// O detalhe de um app: o índice (todas as versões e os arquivos com o hash) e o manifesto da versão escolhida.
#[derive(Debug, Serialize)]
struct AppDetail {
    source: AppSource,
    store: StoreInfo,
    app: String,
    entry: CatalogApp,
    /// A versão mostrada.
    version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    manifest: Option<AppManifest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    manifest_sha256: Option<String>,
    /// Por que o manifesto não veio (fonte fora do ar, hash que não confere...).
    #[serde(skip_serializing_if = "Option::is_none")]
    manifest_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    installed: Option<InstalledApp>,
    warnings: Vec<String>,
}

async fn detail(
    State(s): State<AppState>,
    Path((source, app)): Path<(String, String)>,
    Query(query): Query<DetailQuery>,
) -> ApiResult<Json<AppDetail>> {
    let name = source.clone();
    let src = blocking(&s.manager, move |m| sources::get(m, &name)).await?;
    let index = s.apps.fetcher.index(&src, false).await.map_err(ManagerError::from)?;
    let entry = index
        .index
        .apps
        .get(&app)
        .cloned()
        .ok_or_else(|| ManagerError::StoreNotFound(format!("app {source}/{app}")))?;
    let chosen: Option<IndexVersion> = match &query.version {
        Some(v) => Some(
            index.index.version(&app, v).cloned().ok_or_else(|| ManagerError::StoreNotFound(format!("versão {v} de {source}/{app}")))?,
        ),
        None => index
            .index
            .resolve(&app, &VersionReq::ANY)
            .or_else(|| entry.latest.as_deref().and_then(|l| index.index.version(&app, l)))
            .or_else(|| entry.versions.first())
            .cloned(),
    };
    let mut warnings = index.warnings.clone();
    let (mut manifest, mut manifest_sha256, mut manifest_error) = (None, None, None);
    if let Some(version) = &chosen {
        match s.apps.fetcher.version(&src, &app, version).await {
            Ok(fetched) => {
                warnings.extend(fetched.warnings);
                manifest_sha256 = Some(fetched.manifest_sha256);
                manifest = Some(fetched.manifest);
            }
            Err(e) => manifest_error = Some(e.to_string()),
        }
    }
    let (source_name, app_id) = (src.name.clone(), app.clone());
    let installed = blocking(&s.manager, move |m| m.installed_app_by_name(&source_name, &app_id)).await?;
    Ok(Json(AppDetail {
        store: index.index.store.clone(),
        source: src,
        app,
        entry,
        version: chosen.map(|v| v.version).unwrap_or_default(),
        manifest,
        manifest_sha256,
        manifest_error,
        installed,
        warnings,
    }))
}

// ------------------------------------------------------------------------------------------------- plano e instalação

async fn installed(State(s): State<AppState>) -> ApiResult<Json<Vec<InstalledApp>>> {
    Ok(Json(blocking(&s.manager, |m| m.installed_apps()).await?))
}

async fn plan(State(s): State<AppState>, Json(request): Json<install::PlanRequest>) -> ApiResult<Json<AppPlan>> {
    Ok(Json(install::plan(&s.apps, &request).await?.plan))
}

/// `202` com o job. O id digitado errado (`400`) e o plano mudado (`409`) voltam antes do job.
async fn install_app(State(s): State<AppState>, Json(request): Json<install::InstallRequest>) -> ApiResult<Response> {
    let job = install::install(&s.apps, request).await?;
    Ok(super::jobs::accepted(job))
}

async fn remove(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<RemoveReport>> {
    Ok(Json(blocking(&s.manager, move |m| install::remove(m, id)).await?))
}

// ------------------------------------------------------------------------------------------------- telas e publicar

async fn list_screens(State(s): State<AppState>) -> ApiResult<Json<Vec<screens::ScreenEntry>>> {
    let data_dir = s.apps.data_dir.clone();
    Ok(Json(blocking(&s.manager, move |m| screens::list(m, &data_dir)).await?))
}

async fn open_screen(
    State(s): State<AppState>,
    Path((source, app, screen)): Path<(String, String, String)>,
) -> ApiResult<Json<screens::ScreenView>> {
    let data_dir = s.apps.data_dir.clone();
    Ok(Json(blocking(&s.manager, move |m| screens::view(m, &data_dir, &source, &app, &screen)).await?))
}

/// O texto de uma tela para conferir, com as regras que o app teria: os hosts de `permissions.network` e os itens
/// (`preset/revisor`) que `open` pode citar.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewBody {
    text: String,
    #[serde(default)]
    hosts: Vec<String>,
    #[serde(default)]
    items: Vec<String>,
}

#[derive(Debug, Serialize)]
struct Checked<T> {
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<T>,
    diagnostics: Vec<av_core::apps::Diagnostic>,
}

fn checked<T>(result: Result<(T, Vec<av_core::apps::Diagnostic>), Vec<av_core::apps::Diagnostic>>) -> Checked<T> {
    match result {
        Ok((value, diagnostics)) => Checked { value: Some(value), diagnostics },
        Err(diagnostics) => Checked { value: None, diagnostics },
    }
}

/// Confere uma tela sem gravar nada (a prévia de Publicar).
async fn preview_screen(Json(body): Json<PreviewBody>) -> Json<Checked<ScreenDoc>> {
    let rules = ScreenRules {
        hosts: body.hosts.iter().map(|h| h.trim().to_ascii_lowercase()).filter(|h| !h.is_empty()).collect(),
        items: body.items,
    };
    Json(checked(parse_screen(&body.text, &rules)))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ValidateBody {
    text: String,
}

/// Confere um `app.yaml` sem gravar nada.
async fn validate(Json(body): Json<ValidateBody>) -> Json<Checked<AppManifest>> {
    Json(checked(av_core::apps::manifest::parse_manifest(&body.text)))
}

async fn package(State(s): State<AppState>, Json(input): Json<PackageInput>) -> ApiResult<Json<publish::PackageResult>> {
    let data_dir = s.apps.data_dir.clone();
    Ok(Json(blocking(&s.manager, move |m| publish::package(m, &data_dir, input)).await?))
}

// ------------------------------------------------------------------------------------------------- fontes

async fn list_sources(State(s): State<AppState>) -> ApiResult<Json<Vec<AppSource>>> {
    Ok(Json(blocking(&s.manager, sources::all).await?))
}

async fn add_source(State(s): State<AppState>, Json(input): Json<SourceInput>) -> ApiResult<Json<AppSource>> {
    Ok(Json(blocking(&s.manager, move |m| sources::add(m, input)).await?))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SourceName {
    name: String,
}

async fn remove_source(State(s): State<AppState>, Query(query): Query<SourceName>) -> ApiResult<Json<serde_json::Value>> {
    blocking(&s.manager, move |m| sources::remove(m, &query.name)).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct TrustedBody {
    trusted: bool,
}

async fn set_trusted(
    State(s): State<AppState>,
    Path(name): Path<String>,
    Json(body): Json<TrustedBody>,
) -> ApiResult<Json<AppSource>> {
    let trust = if body.trusted { TrustLevel::Trusted } else { TrustLevel::Community };
    Ok(Json(blocking(&s.manager, move |m| sources::set_trust(m, &name, trust)).await?))
}

#[cfg(test)]
mod tests {
    use av_core::Manager;
    use av_core::apps::sha256_hex;
    use axum::body::Body;
    use axum::http::{Method, Request, StatusCode, header};
    use serde_json::{Value, json};
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::*;
    use crate::apps::fetch::tests::{MANIFEST, SKILL, index_for};
    use crate::{Config, TEST_TOKEN, router};

    async fn call(app: &Router, method: Method, uri: &str, body: Option<Value>, token: &str) -> (StatusCode, Value) {
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, "127.0.0.1:7317")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// Um daemon com os dados numa pasta temporária e uma loja em pasta local com o app `exemplo` (uma skill).
    fn setup() -> (Router, Manager, String, tempfile::TempDir) {
        let tmp = tempfile::tempdir().unwrap();
        let manager = Manager::new(av_core::Store::in_memory().unwrap()).unwrap();
        manager.set_skills_dir(tmp.path().join("skills"));
        let store = tmp.path().join("loja");
        std::fs::create_dir_all(store.join("apps/exemplo/skills/exemplo")).unwrap();
        std::fs::write(store.join("index.yaml"), index_for(MANIFEST, &sha256_hex(SKILL.as_bytes()))).unwrap();
        std::fs::write(store.join("apps/exemplo/app.yaml"), MANIFEST).unwrap();
        std::fs::write(store.join("apps/exemplo/skills/exemplo/SKILL.md"), SKILL).unwrap();
        let config = Config { db_path: tmp.path().join("agent-vision.db"), ..Config::for_tests() };
        let app = router(manager.clone(), &config);
        (app, manager, store.to_string_lossy().into_owned(), tmp)
    }

    async fn wait_job(app: &Router, id: &str) -> Value {
        for _ in 0..500 {
            let (_, job) = call(app, Method::GET, &format!("/api/jobs/{id}"), None, TEST_TOKEN).await;
            if job["status"] != "running" {
                return job;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("o job não terminou");
    }

    fn install_body(typed: &str, hash: &str) -> Value {
        json!({ "source": "loja", "app": "exemplo", "plan_hash": hash, "typed_id": typed })
    }

    #[tokio::test]
    async fn apps_fonte_catalogo_detalhe_plano_instalar_e_remover() {
        let (app, manager, store, _tmp) = setup();
        let (status, added) =
            call(&app, Method::POST, "/api/apps/sources", Some(json!({ "name": "loja", "location": store })), TEST_TOKEN).await;
        assert_eq!((status, &added["trust"]), (StatusCode::OK, &json!("community")), "{added}");
        let (_, list) = call(&app, Method::GET, "/api/apps/sources", None, TEST_TOKEN).await;
        assert!(list.as_array().unwrap().iter().any(|s| s["name"] == "loja"), "{list}");

        // Catálogo com busca e filtros.
        let (status, catalog) = call(&app, Method::GET, "/api/apps?source=loja", None, TEST_TOKEN).await;
        assert_eq!(status, StatusCode::OK, "{catalog}");
        assert_eq!(catalog["apps"][0]["app"], "exemplo");
        assert_eq!(catalog["apps"][0]["latest"], "1.0.0");
        assert!(catalog["sources"][0]["error"].is_null(), "{catalog}");
        let (_, none) = call(&app, Method::GET, "/api/apps?source=loja&q=nada-disso", None, TEST_TOKEN).await;
        assert!(none["apps"].as_array().unwrap().is_empty());
        let (_, by_type) = call(&app, Method::GET, "/api/apps?source=loja&type=workflow", None, TEST_TOKEN).await;
        assert!(by_type["apps"].as_array().unwrap().is_empty(), "o índice não diz que traz workflow");

        // Detalhe com o manifesto conferido.
        let (status, detail) = call(&app, Method::GET, "/api/apps/loja/exemplo", None, TEST_TOKEN).await;
        assert_eq!(status, StatusCode::OK, "{detail}");
        assert_eq!((&detail["version"], &detail["manifest"]["items"][0]["type"]), (&json!("1.0.0"), &json!("skill")));
        assert_eq!(detail["manifest_sha256"], json!(sha256_hex(MANIFEST.as_bytes())));
        let (status, body) = call(&app, Method::GET, "/api/apps/loja/sumiu", None, TEST_TOKEN).await;
        assert_eq!((status, &body["code"]), (StatusCode::NOT_FOUND, &json!("store_not_found")));
        let (status, body) = call(&app, Method::GET, "/api/apps/outra/exemplo", None, TEST_TOKEN).await;
        assert_eq!((status, &body["code"]), (StatusCode::NOT_FOUND, &json!("store_not_found")));

        // Plano e instalação: o id digitado precisa ser o do app, e o plano, o mostrado.
        let request = json!({ "source": "loja", "app": "exemplo" });
        let (status, plan) = call(&app, Method::POST, "/api/apps/plan", Some(request), TEST_TOKEN).await;
        assert_eq!(status, StatusCode::OK, "{plan}");
        let hash = plan["plan_hash"].as_str().unwrap().to_owned();
        let (status, _) = call(&app, Method::POST, "/api/apps/install", Some(install_body("outro", &hash)), TEST_TOKEN).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "id digitado diferente é recusado");
        let without = json!({ "source": "loja", "app": "exemplo", "plan_hash": hash });
        let (status, _) = call(&app, Method::POST, "/api/apps/install", Some(without), TEST_TOKEN).await;
        assert!(status.is_client_error(), "sem typed_id é recusado");
        let (status, body) =
            call(&app, Method::POST, "/api/apps/install", Some(install_body("exemplo", "sha256:velho")), TEST_TOKEN).await;
        assert_eq!((status, &body["code"]), (StatusCode::CONFLICT, &json!("conflict")), "plano velho");
        assert!(manager.installed_apps().unwrap().is_empty(), "nada instalado até aqui");

        let (status, job) = call(&app, Method::POST, "/api/apps/install", Some(install_body("exemplo", &hash)), TEST_TOKEN).await;
        assert_eq!((status, &job["kind"]), (StatusCode::ACCEPTED, &json!("apps.install")), "{job}");
        let done = wait_job(&app, job["id"].as_str().unwrap()).await;
        assert_eq!(done["status"], "done", "{done}");
        let (_, installed) = call(&app, Method::GET, "/api/apps/installed", None, TEST_TOKEN).await;
        let id = installed[0]["id"].as_str().unwrap().to_owned();
        assert_eq!(installed[0]["app"], "exemplo");
        let (_, catalog) = call(&app, Method::GET, "/api/apps?source=loja", None, TEST_TOKEN).await;
        assert_eq!(catalog["apps"][0]["installed"]["id"], json!(id));

        let (status, report) = call(&app, Method::POST, &format!("/api/apps/{id}/remove"), None, TEST_TOKEN).await;
        assert_eq!(status, StatusCode::OK, "{report}");
        assert_eq!(report["removed"].as_array().unwrap().len(), 1, "{report}");
        let (status, body) = call(&app, Method::POST, &format!("/api/apps/{}/remove", Uuid::new_v4()), None, TEST_TOKEN).await;
        assert_eq!((status, &body["code"]), (StatusCode::NOT_FOUND, &json!("store_not_found")));

        // Fonte: confiar e tirar.
        let (status, trusted) =
            call(&app, Method::POST, "/api/apps/sources/loja/trusted", Some(json!({ "trusted": true })), TEST_TOKEN).await;
        assert_eq!((status, &trusted["trust"]), (StatusCode::OK, &json!("trusted")));
        let (status, _) = call(&app, Method::DELETE, "/api/apps/sources?name=loja", None, TEST_TOKEN).await;
        assert_eq!(status, StatusCode::OK);
        let (status, body) = call(&app, Method::DELETE, "/api/apps/sources?name=loja", None, TEST_TOKEN).await;
        assert_eq!((status, &body["code"]), (StatusCode::NOT_FOUND, &json!("store_not_found")));
    }

    #[tokio::test]
    async fn apps_catalogo_oficial_aparece_sem_rede_e_instala() {
        let (app, manager, _store, _tmp) = setup();
        // Sem nenhuma fonte cadastrada: a oficial está lá, embutida.
        let (_, sources) = call(&app, Method::GET, "/api/apps/sources", None, TEST_TOKEN).await;
        assert_eq!((&sources[0]["name"], &sources[0]["trust"]), (&json!("official"), &json!("official")), "{sources}");
        let (status, catalog) = call(&app, Method::GET, "/api/apps?trust=official", None, TEST_TOKEN).await;
        assert_eq!(status, StatusCode::OK, "{catalog}");
        let exemplo = catalog["apps"].as_array().unwrap().iter().find(|a| a["app"] == "exemplo").cloned().unwrap();
        assert_eq!((&exemplo["source"], &exemplo["types"]), (&json!("official"), &json!(["preset", "skill"])));
        let (status, detail) = call(&app, Method::GET, "/api/apps/official/exemplo", None, TEST_TOKEN).await;
        assert_eq!((status, &detail["manifest"]["id"]), (StatusCode::OK, &json!("exemplo")), "{detail}");

        // A oficial não sai nem muda de nível.
        let (status, _) = call(&app, Method::DELETE, "/api/apps/sources?name=official", None, TEST_TOKEN).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (status, _) =
            call(&app, Method::POST, "/api/apps/sources/official/trusted", Some(json!({ "trusted": false })), TEST_TOKEN).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // Instala a skill (sem valer em lugar nenhum) e o preset (somente leitura, o teto do app).
        let (status, plan) = call(&app, Method::POST, "/api/apps/plan", Some(json!({ "source": "official", "app": "exemplo" })), TEST_TOKEN).await;
        assert_eq!(status, StatusCode::OK, "{plan}");
        let body = json!({ "source": "official", "app": "exemplo", "plan_hash": plan["plan_hash"], "typed_id": "exemplo" });
        let (status, job) = call(&app, Method::POST, "/api/apps/install", Some(body), TEST_TOKEN).await;
        assert_eq!(status, StatusCode::ACCEPTED, "{job}");
        let done = wait_job(&app, job["id"].as_str().unwrap()).await;
        assert_eq!(done["status"], "done", "{done}");
        let installed = manager.installed_apps().unwrap();
        assert_eq!((installed[0].source.as_str(), installed[0].trust), ("official", TrustLevel::Official));
        let preset = manager.presets().unwrap().into_iter().find(|p| p.name == "Revisor (exemplo)").unwrap();
        assert_eq!(preset.autonomy, av_core::model::Autonomy::ReadOnly);
        assert!(manager.skill_library().exists("exemplo"));
    }

    #[tokio::test]
    async fn apps_fonte_que_falha_nao_derruba_o_catalogo() {
        let (app, _m, store, _tmp) = setup();
        call(&app, Method::POST, "/api/apps/sources", Some(json!({ "name": "loja", "location": store })), TEST_TOKEN).await;
        let missing = format!("{store}-sumiu");
        call(&app, Method::POST, "/api/apps/sources", Some(json!({ "name": "fora", "location": missing })), TEST_TOKEN).await;
        let (status, catalog) = call(&app, Method::GET, "/api/apps", None, TEST_TOKEN).await;
        assert_eq!(status, StatusCode::OK);
        let fora = catalog["sources"].as_array().unwrap().iter().find(|s| s["name"] == "fora").unwrap().clone();
        assert!(fora["error"].is_string(), "{catalog}");
        assert!(catalog["apps"].as_array().unwrap().iter().any(|a| a["source"] == "loja" && a["app"] == "exemplo"));
    }

    #[tokio::test]
    async fn apps_token_de_tarefa_e_token_com_escopo_sao_recusados() {
        let (app, manager, store, _tmp) = setup();
        let task = manager.issue_task_token_for_tests(Uuid::new_v4());
        let scopes: Vec<&str> = crate::scopes::ALL.iter().map(|(n, _)| *n).collect();
        let (status, body) =
            call(&app, Method::POST, "/api/tokens", Some(json!({ "name": "ci", "scopes": scopes })), TEST_TOKEN).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let scoped = body["token"].as_str().unwrap().to_owned();
        let id = Uuid::new_v4();
        let routes = [
            (Method::GET, "/api/apps".to_owned(), None),
            (Method::GET, "/api/apps/loja/exemplo".to_owned(), None),
            (Method::GET, "/api/apps/installed".to_owned(), None),
            (Method::POST, "/api/apps/plan".to_owned(), Some(json!({ "source": "loja", "app": "exemplo" }))),
            (Method::POST, "/api/apps/install".to_owned(), Some(install_body("exemplo", "x"))),
            (Method::POST, format!("/api/apps/{id}/remove"), None),
            (Method::GET, "/api/apps/sources".to_owned(), None),
            (Method::POST, "/api/apps/sources".to_owned(), Some(json!({ "name": "loja", "location": store }))),
            (Method::DELETE, "/api/apps/sources?name=loja".to_owned(), None),
            (Method::POST, "/api/apps/sources/loja/trusted".to_owned(), Some(json!({ "trusted": true }))),
        ];
        for (method, uri, body) in routes {
            let (status, _) = call(&app, method.clone(), &uri, body.clone(), &task).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "token de tarefa em {method} {uri}");
            let (status, _) = call(&app, method.clone(), &uri, body, &scoped).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "token com escopo em {method} {uri}");
        }
        assert!(crate::apps::sources::list(&manager).unwrap().is_empty(), "nenhuma fonte foi cadastrada");
    }
}
