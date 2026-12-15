//! Publicar, só o empacotar local: monta um app com skills, presets, modelos e workflows que a pessoa já tem aqui
//! (`av_core::apps::package`) e grava numa loja local, `<dados>/apps/local`, com o `index.yaml` refeito.
//!
//! Regras:
//!
//! - **Só grava dentro de `<dados>/apps/local`**, nunca num caminho vindo do pedido: a pasta da versão é
//!   `apps/<id>/<versão>`, com id e versão conferidos. A pasta da loja pode ser cadastrada como fonte, e aí o app
//!   instala como qualquer outro (plano, id digitado, nada ligado sozinho).
//! - **Versão empacotada não é reescrita**: a mesma versão de novo é `409`; suba a versão.
//! - A versão é gravada numa pasta temporária e só depois renomeada: falha no meio não deixa versão pela metade.
//! - O `index.yaml` é refeito a partir do disco a cada empacotamento (e conferido pela leitura do índice); um app
//!   da pasta que não passa na leitura fica de fora, com o aviso.

use std::path::{Path, PathBuf};

use av_core::apps::manifest::parse_manifest;
use av_core::apps::package::{LocalApp, LocalVersion, PackageInput, PackageParts, build_package, file_sha, index_text};
use av_core::apps::{SemVer, safe_path, valid_app_id};
use av_core::{Manager, ManagerError};
use serde::Serialize;
use uuid::Uuid;

type Result<T> = std::result::Result<T, ManagerError>;

/// O id da loja local no índice.
const LOCAL_STORE: &str = "local";

fn invalid(message: impl Into<String>) -> ManagerError {
    ManagerError::Invalid(message.into())
}

fn disk(e: impl std::fmt::Display) -> ManagerError {
    ManagerError::Internal(anyhow::anyhow!("loja local: {e}"))
}

/// A pasta da loja local.
pub(crate) fn local_store(data_dir: &Path) -> PathBuf {
    data_dir.join("apps").join("local")
}

/// O que o empacotar devolve.
#[derive(Debug, Serialize)]
pub(crate) struct PackageResult {
    /// A pasta da loja local, para cadastrar como fonte.
    pub location: String,
    pub app: String,
    pub version: String,
    /// O `app.yaml` gerado.
    pub manifest: String,
    /// Os arquivos gravados, relativos à pasta da versão.
    pub files: Vec<String>,
    /// Apps da pasta que ficaram fora do índice, com o motivo.
    pub warnings: Vec<String>,
}

/// Empacota e grava. Rápido e local: não é job.
pub(crate) fn package(manager: &Manager, data_dir: &Path, input: PackageInput) -> Result<PackageResult> {
    if !valid_app_id(&input.id) {
        return Err(invalid(format!("id de app inválido `{}` (de 2 a 48 minúsculas, dígitos e -)", input.id)));
    }
    let version = SemVer::parse(&input.version).ok_or_else(|| invalid(format!("`{}` não é uma versão SemVer", input.version)))?;
    let version = version.to_string();
    let mut parts = PackageParts::default();
    let library = manager.skill_library();
    for name in &input.skills {
        let files = library.files(name).map_err(|e| invalid(format!("skill {name}: {e}")))?;
        parts.skills.push((name.clone(), files));
    }
    let presets = manager.presets()?;
    for id in &input.presets {
        parts.presets.push(presets.iter().find(|p| p.id == *id).cloned().ok_or_else(|| invalid(format!("preset não encontrado: {id}")))?);
    }
    let templates = manager.templates()?;
    for id in &input.templates {
        parts.templates.push(templates.iter().find(|t| t.id == *id).cloned().ok_or_else(|| invalid(format!("modelo não encontrado: {id}")))?);
    }
    for w in &input.workflows {
        let file = manager.workflow_source(w.project, &w.name)?;
        parts.workflows.push((w.name.clone(), file.source));
    }
    let built = build_package(&PackageInput { version: version.clone(), ..input.clone() }, &parts).map_err(invalid)?;

    let store = local_store(data_dir);
    let app_dir = store.join("apps").join(&input.id);
    let final_dir = app_dir.join(&version);
    if std::fs::symlink_metadata(&final_dir).is_ok() {
        return Err(ManagerError::Conflict(format!("{} {version} já foi empacotado; suba a versão", input.id)));
    }
    std::fs::create_dir_all(&app_dir).map_err(disk)?;
    let staging = app_dir.join(format!(".{version}.{}.tmp", Uuid::new_v4()));
    let written = (|| -> std::io::Result<()> {
        std::fs::create_dir(&staging)?;
        std::fs::write(staging.join("app.yaml"), built.manifest.as_bytes())?;
        for (rel, bytes) in &built.files {
            let target = staging.join(rel);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(target, bytes)?;
        }
        std::fs::rename(&staging, &final_dir)
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(disk(e));
    }
    let warnings = write_index(&store)?;
    Ok(PackageResult {
        location: store.to_string_lossy().into_owned(),
        app: input.id,
        version,
        manifest: built.manifest,
        files: built.files.into_iter().map(|(p, _)| p).collect(),
        warnings,
    })
}

/// Os arquivos de uma pasta (sem links e sem o que começa por `.`), com o caminho relativo com `/`.
fn walk(base: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if kind.is_dir() {
            walk(base, &entry.path(), out)?;
        } else if kind.is_file() {
            let rel = entry.path().strip_prefix(base).map(av_core::paths::to_slash).unwrap_or_default();
            out.push((rel, entry.path()));
        }
    }
    Ok(())
}

/// Refaz o `index.yaml` da loja local a partir do disco e devolve os avisos.
fn write_index(store: &Path) -> Result<Vec<String>> {
    let mut warnings = Vec::new();
    let mut apps: Vec<LocalApp> = Vec::new();
    let root = store.join("apps");
    let mut ids: Vec<String> = std::fs::read_dir(&root)
        .map_err(disk)?
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|id| valid_app_id(id))
        .collect();
    ids.sort();
    for id in ids {
        let mut versions = Vec::new();
        let mut summary = String::new();
        let mut names: Vec<String> = std::fs::read_dir(root.join(&id))
            .map_err(disk)?
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|v| SemVer::parse(v).is_some())
            .collect();
        names.sort_by(|a, b| SemVer::parse(b).cmp(&SemVer::parse(a)));
        for version in names {
            let dir = root.join(&id).join(&version);
            let prefix = format!("apps/{id}/{version}");
            let Ok(text) = std::fs::read_to_string(dir.join("app.yaml")) else {
                warnings.push(format!("{prefix}: sem app.yaml"));
                continue;
            };
            match parse_manifest(&text) {
                Ok((m, _)) if m.id == id && m.version == version => {
                    if summary.is_empty() {
                        summary = m.summary.clone();
                    }
                }
                Ok(_) => {
                    warnings.push(format!("{prefix}: o id ou a versão do app.yaml não são os da pasta"));
                    continue;
                }
                Err(ds) => {
                    warnings.push(format!("{prefix}: {}", ds.first().map(ToString::to_string).unwrap_or_default()));
                    continue;
                }
            }
            let mut files = Vec::new();
            walk(&dir, &dir, &mut files).map_err(disk)?;
            let mut listed = Vec::new();
            for (rel, path) in files.into_iter().filter(|(rel, _)| rel != "app.yaml") {
                let full = format!("{prefix}/{rel}");
                if safe_path(&full).is_err() {
                    warnings.push(format!("{full}: caminho que a loja não aceita"));
                    continue;
                }
                let bytes = std::fs::read(&path).map_err(disk)?;
                listed.push((full, file_sha(&bytes), bytes.len() as u64));
            }
            listed.sort();
            versions.push(LocalVersion {
                version,
                manifest: format!("{prefix}/app.yaml"),
                manifest_sha256: file_sha(text.as_bytes()),
                files: listed,
            });
        }
        if !versions.is_empty() {
            apps.push(LocalApp { id, summary, versions });
        }
    }
    let text = index_text(LOCAL_STORE, &apps).map_err(invalid)?;
    let tmp = store.join(format!(".index.{}.tmp", Uuid::new_v4()));
    std::fs::write(&tmp, text.as_bytes()).map_err(disk)?;
    std::fs::rename(&tmp, store.join("index.yaml")).map_err(disk)?;
    Ok(warnings)
}

#[cfg(test)]
mod tests {
    use av_core::Store;
    use av_core::apps::index::parse_index;
    use av_core::model::{AgentKind, Autonomy, PresetInput};

    use super::*;

    fn preset_input(name: &str) -> PresetInput {
        serde_json::from_value(serde_json::json!({
            "name": name, "description": "", "agent": "codex", "autonomy": "edit", "instructions": "Revise.",
        }))
        .unwrap()
    }

    #[test]
    fn apps_empacotar_grava_a_versao_e_o_indice_e_nao_reescreve() {
        let tmp = tempfile::tempdir().unwrap();
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        let preset = manager.create_preset(preset_input("Revisor do pacote")).unwrap();
        assert_eq!((preset.agent, preset.autonomy), (AgentKind::Codex, Autonomy::Edit));
        let input = PackageInput {
            id: "meu-app".into(),
            version: "1.0.0".into(),
            name: "Meu app".into(),
            summary: "Um revisor".into(),
            presets: vec![preset.id],
            ..Default::default()
        };
        let result = package(&manager, tmp.path(), input.clone()).unwrap();
        let store = local_store(tmp.path());
        assert_eq!(result.location, store.to_string_lossy());
        let index = std::fs::read_to_string(store.join("index.yaml")).unwrap();
        let (index, _) = parse_index(&index).unwrap();
        let version = index.version("meu-app", "1.0.0").unwrap();
        assert_eq!(version.files.len(), 1, "o texto do preset");
        let again = package(&manager, tmp.path(), input.clone()).unwrap_err();
        assert!(matches!(again, ManagerError::Conflict(_)));
        package(&manager, tmp.path(), PackageInput { version: "1.1.0".into(), ..input }).unwrap();
        let index = std::fs::read_to_string(store.join("index.yaml")).unwrap();
        assert_eq!(parse_index(&index).unwrap().0.apps["meu-app"].versions.len(), 2);
    }

    #[test]
    fn apps_empacotar_recusa_id_que_sai_da_pasta() {
        let tmp = tempfile::tempdir().unwrap();
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        let input = PackageInput { id: "../fora".into(), version: "1.0.0".into(), name: "x".into(), summary: "x".into(), ..Default::default() };
        assert!(matches!(package(&manager, tmp.path(), input), Err(ManagerError::Invalid(_))));
        assert!(!local_store(tmp.path()).exists());
    }
}
