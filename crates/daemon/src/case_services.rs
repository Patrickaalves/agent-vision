//! Sugestões do cadastro dos serviços de um chamado (aba Ambientes): os repositórios e branches desta máquina, as
//! branches do GitHub, as imagens do ArgoCD e o "Pedir para a IA". As regras ficam em `av_core::case_services`.
//!
//! - **Nada é gravado.** As rotas só leem, e o job da IA devolve a proposta em `result`; a tela preenche o formulário, e
//!   só o Salvar (`PUT /api/cases/{id}/services`) muda o chamado.
//! - **Só o token mestre** (sem linha em `scopes.rs`), como as outras rotas de chamado: elas usam o login do usuário no
//!   GitHub e no ArgoCD, e o pedido à IA custa.
//! - A IA roda só leitura, numa pasta vazia, pelo [`crate::agent_cli`], no nível de modelo `standard` (ou o pedido).

use std::path::Path as FsPath;
use std::time::Duration;

use av_core::ManagerError;
use av_core::case_services::{self as cs, AssistCase, ImageSuggestions, ProjectRepo, RemoteBranches, RepoSuggestion};
use av_core::integrations::Remote;
use av_core::jobs::JobSpec;
use av_core::levels::ModelLevel;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::response::Response;
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::AppState;
use crate::routes::{ApiResult, blocking, manager_error};

/// O job do "Pedir para a IA"; o alvo é o chamado.
pub(crate) const JOB: &str = "cases.services.assist";
const TIMEOUT: Duration = Duration::from_secs(300);
/// Arquivos do chamado que vão para a IA.
const ASSIST_FILES: usize = 4;

pub(crate) fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/api/cases/{id}/services/suggestions", get(suggestions))
        .route("/api/cases/{id}/services/branches", get(branches))
        .route("/api/cases/{id}/services/images", get(images))
        .route("/api/cases/{id}/services/assist", post(assist))
}

/// O `dono/repositório` de um remote do github.com.
fn github(remote: Option<Remote>) -> Option<String> {
    match remote? {
        Remote::Github { host, owner, repo } if host == "github.com" => Some(format!("{owner}/{repo}")),
        _ => None,
    }
}

/// Os repositórios que o chamado pode mexer, com as branches locais. Lê o git de cada projeto: roda fora do runtime.
fn repos_of(m: &av_core::Manager, id: Uuid) -> Result<Vec<RepoSuggestion>, ManagerError> {
    let case = m.case(id)?.case;
    let case_project = match case.project_id {
        Some(project) => Some(project),
        None => case.path.as_deref().map(|dir| m.project_for_dir(dir)).transpose()?.flatten().map(|p| p.id),
    };
    let projects = m.projects()?;
    let found: Vec<(String, &av_core::model::Project)> = projects
        .iter()
        .filter_map(|p| {
            let path = FsPath::new(&p.path);
            cs::project_github_repo(path).or_else(|| github(av_core::integrations::detect(path).ok().flatten())).map(|repo| (repo, p))
        })
        .collect();
    let list = found.iter().map(|(repo, p)| ProjectRepo { repo: repo.clone(), project_id: p.id, project: &p.name, path: FsPath::new(&p.path) }).collect();
    let urls: Vec<String> = case.links.iter().map(|l| l.url.clone()).collect();
    Ok(cs::suggest_repos(list, case_project, &urls, |path| cs::local_branches(path).ok().flatten()))
}

async fn suggestions(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<serde_json::Value>> {
    let repos = blocking(&s.manager, move |m| repos_of(m, id)).await?;
    Ok(Json(json!({ "repos": repos })))
}

#[derive(Deserialize)]
struct RepoQuery {
    repo: String,
}

/// O repositório da busca: `dono/repositório`, conferido como no cadastro.
fn checked_repo(repo: &str) -> Result<String, ManagerError> {
    let service = av_core::environments::CaseService { repo: repo.into(), branch: "x".into(), ..Default::default() };
    av_core::environments::clean_services(vec![service]).map(|mut s| s.remove(0).repo).map_err(ManagerError::Invalid)
}

async fn branches(State(s): State<AppState>, Path(id): Path<Uuid>, Query(q): Query<RepoQuery>) -> ApiResult<Json<RemoteBranches>> {
    let repo = checked_repo(&q.repo)?;
    blocking(&s.manager, move |m| m.case(id).map(drop)).await?;
    Ok(Json(s.environments.remote_branches(&repo).await))
}

async fn images(State(s): State<AppState>, Path(id): Path<Uuid>, Query(q): Query<RepoQuery>) -> ApiResult<Json<ImageSuggestions>> {
    let repo = checked_repo(&q.repo)?;
    let settings = blocking(&s.manager, move |m| m.case(id).and_then(|_| m.environment_settings())).await?;
    Ok(Json(s.environments.image_suggestions(&settings, &repo).await))
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct AssistBody {
    #[serde(default)]
    level: Option<ModelLevel>,
    /// O repositório escolhido no formulário: as imagens do ArgoCD dele vão junto.
    #[serde(default)]
    repo: Option<String>,
}

/// Os arquivos do chamado que mais dizem o que ele mexe: os `resumo.md` primeiro, depois os outros Markdown.
fn assist_files(files: &[String]) -> Vec<String> {
    let mut md: Vec<&String> = files.iter().filter(|f| f.ends_with(".md")).collect();
    md.sort_by_key(|f| (!f.ends_with("resumo.md"), f.matches('/').count(), (*f).clone()));
    md.into_iter().take(ASSIST_FILES).cloned().collect()
}

async fn assist(State(s): State<AppState>, Path(id): Path<Uuid>, body: Option<Json<AssistBody>>) -> Response {
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let repo = match body.repo.as_deref().filter(|r| !r.trim().is_empty()).map(checked_repo).transpose() {
        Ok(repo) => repo,
        Err(e) => return manager_error(e),
    };
    let level = body.level.unwrap_or(ModelLevel::Standard);
    let found = blocking(&s.manager, move |m| {
        let view = m.case(id)?;
        let target = m.model_levels()?.get(level).clone();
        Ok((view.case, target))
    });
    let (case, target) = match found.await {
        Ok(found) => found,
        Err(e) => return manager_error(e),
    };
    if s.manager.resolve_binary(target.agent).is_none() {
        return manager_error(ManagerError::Invalid(format!(
            "`{}`, que atende o nível escolhido, não foi encontrado no PATH do daemon",
            target.agent.binary()
        )));
    }
    let manager = s.manager.clone();
    let spec = JobSpec::new(JOB, id.to_string()).cancellable().subject(case.title.clone());
    crate::routes::jobs::accepted(manager.start_job(spec, move |job| async move {
        job.progress(1, 3, Some("read".into()));
        let (repos, files, settings) = blocking(&s.manager, move |m| {
            let repos = repos_of(m, id)?;
            let names = assist_files(&m.case_files(id).unwrap_or_default());
            let files = names
                .into_iter()
                .filter_map(|f| m.case_file_text(id, &f).ok().map(|t| (f, t.chars().take(cs::ASSIST_FILE_CHARS).collect::<String>())))
                .collect::<Vec<_>>();
            Ok((repos, files, m.environment_settings()?))
        })
        .await?;
        // Sem repositório escolhido, o do chamado (o primeiro da lista) guia a busca no ArgoCD.
        let repo = repo.or_else(|| repos.first().map(|r| r.repo.clone()));
        let images = match &repo {
            Some(repo) if settings.argocd => s.environments.image_suggestions(&settings, repo).await.images,
            _ => Vec::new(),
        };
        job.check_cancelled()?;
        job.progress(2, 3, Some("model".into()));
        let links = case.links.iter().map(|l| format!("{} #{} {}", l.provider.as_deref().unwrap_or("?"), l.id, l.url)).collect();
        let prompt = cs::assist_prompt(&AssistCase { title: &case.title, goal: &case.goal, links, files, services: &case.services }, &repos, &images);
        let empty = tempfile::tempdir().map_err(anyhow::Error::from)?;
        let ask = crate::agent_cli::Ask {
            agent: target.agent,
            model: target.model.as_deref(),
            effort: target.effort.as_deref(),
            cwd: empty.path(),
            prompt: &prompt,
            timeout: TIMEOUT,
            what: "a IA dos serviços",
        };
        let reply = crate::agent_cli::ask(&s.manager, ask, || job.is_cancelled()).await.map_err(ManagerError::Internal)?;
        job.cost(reply.cost_usd);
        let proposal = cs::parse_proposal(&reply.text).map_err(ManagerError::Invalid)?;
        Ok(Some(json!(proposal)))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resumo_vai_primeiro_para_a_ia() {
        let files = ["1-analise/notas.md", "1-analise/resumo.md", "a.json", "README.md", "2-prep/resumo.md", "x/y/z.md"].map(String::from);
        assert_eq!(assist_files(&files), ["1-analise/resumo.md", "2-prep/resumo.md", "README.md", "1-analise/notas.md"]);
    }

    #[tokio::test]
    async fn sugestoes_trazem_o_repositorio_do_projeto_do_chamado_com_as_branches() {
        use av_core::cases::CaseSettings;
        use av_core::{Manager, Store};
        use axum::http::{Method, Request, header};
        use tower::ServiceExt;

        let dir = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git").args(args).current_dir(dir.path()).output().unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "--quiet", "-b", "main"]);
        git(&["remote", "add", "origin", "git@github.com:dono/app.git"]);
        git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "primeiro"]);
        git(&["checkout", "--quiet", "-b", "bugfix/ab-1"]);

        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        manager.set_case_settings(CaseSettings { memory: false, ..CaseSettings::default() }).unwrap();
        let project = manager.add_project(&dir.path().to_string_lossy(), None).unwrap();
        let app = crate::router(manager, &crate::Config::for_tests());
        let call = |method: Method, uri: String, body: Option<serde_json::Value>| {
            let app = app.clone();
            async move {
                let req = Request::builder()
                    .method(method)
                    .uri(uri)
                    .header(header::HOST, "127.0.0.1:7317")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, format!("Bearer {}", crate::TEST_TOKEN))
                    .body(axum::body::Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
                    .unwrap();
                let resp = app.oneshot(req).await.unwrap();
                let status = resp.status().as_u16();
                let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<serde_json::Value>(&bytes).unwrap_or_default())
            }
        };
        let new = json!({ "title": "Erro", "project_id": project.id, "links": [{ "provider": "github", "id": "3", "url": "https://github.com/outro/lib/issues/3" }] });
        let (status, case) = call(Method::POST, "/api/cases".into(), Some(new)).await;
        assert_eq!(status, 201, "{case}");
        let base = format!("/api/cases/{}/services", case["id"].as_str().unwrap());
        let (status, body) = call(Method::GET, format!("{base}/suggestions"), None).await;
        assert_eq!(status, 200, "{body}");
        let repos = body["repos"].as_array().unwrap();
        assert_eq!((repos[0]["repo"].as_str(), repos[0]["origin"].as_str()), (Some("dono/app"), Some("case")));
        assert_eq!(repos[0]["current_branch"].as_str(), Some("bugfix/ab-1"));
        assert_eq!(repos[0]["branches"][0].as_str(), Some("bugfix/ab-1"));
        assert_eq!((repos[1]["repo"].as_str(), repos[1]["origin"].as_str()), (Some("outro/lib"), Some("item")));
        // Repositório fora do formato não chega à CLI.
        assert_eq!(call(Method::GET, format!("{base}/branches?repo=--help"), None).await.0, 400);
        assert_eq!(call(Method::GET, format!("{base}/images?repo=a%20b"), None).await.0, 400);
        assert_eq!(call(Method::POST, format!("{base}/assist"), Some(json!({ "repo": "--x" }))).await.0, 400);
        let other = format!("/api/cases/{}/services/suggestions", Uuid::new_v4());
        assert_eq!(call(Method::GET, other, None).await.0, 404);
    }

    #[test]
    fn repositorio_da_busca_e_conferido() {
        assert_eq!(checked_repo("https://github.com/dono/app.git").unwrap(), "dono/app");
        assert!(checked_repo("--help").is_err());
        assert!(checked_repo("dono/app;rm").is_err());
    }
}
