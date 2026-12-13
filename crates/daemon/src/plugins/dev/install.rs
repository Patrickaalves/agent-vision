//! Copiar uma pasta de plugin para a pasta dos plugins (`av plugin dev` e `av plugin install`).
//!
//! - **Copiar sem seguir links:** a cópia anda pela pasta com o tipo de cada entrada sem seguir link
//!   (`file_type`); link simbólico, pasta oculta (`.git`...), `data/` (a pasta gravável do plugin instalado)
//!   e, com `Cargo.toml` ao lado, `target/` ficam de fora, e cada coisa ignorada vai para o relatório.
//!   Há teto de entradas e de bytes.
//! - **Trocar inteiro:** a cópia vai para uma pasta oculta ao lado (`.av-install-*`, que a varredura do
//!   registro ignora), é conferida como o daemon a leria ([`manifest::load`]) e só então troca de lugar
//!   com a instalada. A `data/` da instalada passa para a nova (o estado do plugin fica), e a configuração,
//!   que mora no banco pelo `id`, também.
//! - **Não liga nada:** a aprovação é do registro e continua valendo só se o manifesto pedir o mesmo.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;

use super::super::manifest::{self, Manifest};

/// Entradas que uma cópia aceita.
pub const MAX_ENTRIES: usize = 20_000;
/// Bytes que uma cópia aceita.
pub const MAX_BYTES: u64 = 1024 * 1024 * 1024;

/// O que foi instalado.
#[derive(Debug, Clone, Serialize)]
pub struct Installed {
    /// O manifesto da cópia instalada.
    pub manifest: Manifest,
    /// A pasta instalada (`<pasta dos plugins>/<id>`).
    pub dir: PathBuf,
    /// Havia um plugin com o mesmo id: o que mudou no manifesto (vazio se nada mudou).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaced: Option<Vec<String>>,
    /// A `data/` do plugin instalado passou para a cópia nova.
    pub kept_data: bool,
    /// Arquivos copiados.
    pub files: usize,
    /// O que ficou de fora da cópia (caminho relativo e motivo).
    pub skipped: Vec<String>,
}

/// O que a cópia levou e deixou de fora.
#[derive(Debug, Default)]
pub(crate) struct Copied {
    pub files: usize,
    pub bytes: u64,
    pub entries: usize,
    pub skipped: Vec<String>,
}

/// Fica de fora da cópia? Devolve o motivo. `top`: a entrada está na raiz da pasta.
fn skip_reason(name: &str, top: bool, cargo: bool) -> Option<&'static str> {
    if name.starts_with('.') {
        return Some("oculto");
    }
    if top && name == "data" {
        return Some("pasta gravável do plugin instalado");
    }
    if top && cargo && name == "target" {
        return Some("pasta de build do Cargo");
    }
    None
}

/// Copia `src` para `dst` (que não existe) sem seguir links, com as regras acima.
pub(crate) fn copy_tree(src: &Path, dst: &Path) -> Result<Copied, String> {
    let cargo = src.join("Cargo.toml").is_file();
    let mut copied = Copied::default();
    std::fs::create_dir_all(dst).map_err(|e| format!("não deu para criar {}: {e}", dst.display()))?;
    copy_dir(src, dst, Path::new(""), cargo, &mut copied)?;
    Ok(copied)
}

fn copy_dir(src: &Path, dst: &Path, rel: &Path, cargo: bool, out: &mut Copied) -> Result<(), String> {
    let mut entries: Vec<_> = std::fs::read_dir(src)
        .map_err(|e| format!("não deu para ler {}: {e}", src.display()))?
        .filter_map(Result::ok)
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let path = rel.join(&name);
        // O nome vai para o relatório, que a CLI mostra no terminal.
        let shown = super::printable(&path.display().to_string());
        let Some(name) = name.to_str() else {
            out.skipped.push(format!("{shown}: nome que não é UTF-8"));
            continue;
        };
        if let Some(reason) = skip_reason(name, rel.as_os_str().is_empty(), cargo) {
            out.skipped.push(format!("{shown}: {reason}"));
            continue;
        }
        out.entries += 1;
        if out.entries > MAX_ENTRIES {
            return Err(format!("a pasta passa de {MAX_ENTRIES} entradas"));
        }
        // `file_type` da entrada não segue link.
        let kind = entry.file_type().map_err(|e| format!("{shown}: {e}"))?;
        let target = dst.join(name);
        if kind.is_symlink() {
            out.skipped.push(format!("{shown}: link simbólico (a cópia não segue links)"));
        } else if kind.is_dir() {
            std::fs::create_dir(&target).map_err(|e| format!("não deu para criar {}: {e}", target.display()))?;
            copy_dir(&entry.path(), &target, &path, cargo, out)?;
        } else if kind.is_file() {
            let bytes = std::fs::copy(entry.path(), &target).map_err(|e| format!("não deu para copiar {shown}: {e}"))?;
            out.bytes += bytes;
            out.files += 1;
            if out.bytes > MAX_BYTES {
                return Err(format!("a pasta passa de {} MiB", MAX_BYTES / 1024 / 1024));
            }
        } else {
            out.skipped.push(format!("{shown}: não é arquivo nem pasta"));
        }
    }
    Ok(())
}

/// Pasta temporária ao lado da pasta dos plugins, oculta (a varredura do registro não a vê) e apagada no fim.
pub(crate) struct Staging {
    pub root: PathBuf,
}

impl Staging {
    pub fn new(parent: &Path, prefix: &str) -> Result<Self, String> {
        let root = parent.join(format!(".{prefix}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).map_err(|e| format!("não deu para criar {}: {e}", root.display()))?;
        Ok(Self { root })
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// Instala a pasta de plugin `src` em `plugins_dir`, trocando a instalada com o mesmo id (com a `data/` dela).
/// A pasta precisa passar no [`super::validate`]. Não liga nada.
pub fn install_dir(src: &Path, plugins_dir: &Path) -> Result<Installed, String> {
    let validation = super::validate(src);
    let manifest = match (&validation.manifest, &validation.error) {
        (Some(m), None) => m.clone(),
        (_, error) => return Err(format!("a pasta não é um plugin válido: {}", error.as_deref().unwrap_or("sem manifesto"))),
    };
    if let Some(refused) = validation.interpreter.as_ref().and_then(|i| i.refused.as_ref()) {
        return Err(format!("o sandbox recusaria o executável: {refused}"));
    }
    let staging = place(plugins_dir, &manifest.id, &validation.dir)?;
    let copied = copy_tree(&validation.dir, &staging.root.join(&manifest.id))?;
    finish(staging, plugins_dir, copied)
}

/// Confere a pasta dos plugins e devolve a área de cópia ao lado dela. A origem não pode ser a pasta instalada
/// (nem conter ou estar dentro dela).
pub(crate) fn place(plugins_dir: &Path, id: &str, src: &Path) -> Result<Staging, String> {
    std::fs::create_dir_all(plugins_dir).map_err(|e| format!("não deu para criar a pasta dos plugins {}: {e}", plugins_dir.display()))?;
    let plugins = plugins_dir.canonicalize().map_err(|e| format!("{}: {e}", plugins_dir.display()))?;
    let target = plugins.join(id);
    if src.starts_with(&target) || target.starts_with(src) {
        return Err(format!("a pasta de origem {} é a instalada (ou fica dentro dela)", src.display()));
    }
    if let Ok(meta) = std::fs::symlink_metadata(&target)
        && (meta.file_type().is_symlink() || !meta.is_dir())
    {
        return Err(format!("{} existe e não é uma pasta (ou é um link simbólico)", target.display()));
    }
    Staging::new(&plugins, "av-install")
}

/// Confere a cópia em `staging/<id>` como o daemon a leria e a troca com a instalada.
pub(crate) fn finish(staging: Staging, plugins_dir: &Path, copied: Copied) -> Result<Installed, String> {
    let id = std::fs::read_dir(&staging.root)
        .ok()
        .and_then(|mut d| d.next())
        .and_then(Result::ok)
        .and_then(|e| e.file_name().to_str().map(str::to_owned))
        .ok_or("a cópia ficou vazia")?;
    let fresh = staging.root.join(&id);
    let manifest = manifest::load(&fresh, &super::super::is_known_scope).map_err(|e| format!("a cópia não ficou válida: {e}"))?;
    let plugins = plugins_dir.canonicalize().map_err(|e| format!("{}: {e}", plugins_dir.display()))?;
    let target = plugins.join(&id);

    let existing = std::fs::symlink_metadata(&target).is_ok_and(|m| m.is_dir());
    let mut replaced = None;
    let mut kept_data = false;
    if existing {
        replaced = Some(match manifest::load(&target, &super::super::is_known_scope) {
            Ok(old) => manifest_changes(&old, &manifest),
            Err(e) => vec![format!("o instalado era inválido ({})", manifest::clip(&e, 200))],
        });
        let data = target.join("data");
        if std::fs::symlink_metadata(&data).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()) {
            std::fs::rename(&data, fresh.join("data")).map_err(|e| format!("não deu para levar a pasta data: {e}"))?;
            kept_data = true;
        }
        let old = staging.root.join(".antigo");
        if let Err(e) = std::fs::rename(&target, &old) {
            // Devolve a `data` antes de desistir.
            if kept_data {
                let _ = std::fs::rename(fresh.join("data"), &data);
            }
            return Err(format!("não deu para tirar a instalada do lugar: {e}"));
        }
        if let Err(e) = std::fs::rename(&fresh, &target) {
            let _ = std::fs::rename(&old, &target);
            if kept_data {
                let _ = std::fs::rename(fresh.join("data"), &data);
            }
            return Err(format!("não deu para pôr a cópia no lugar: {e}"));
        }
    } else {
        std::fs::rename(&fresh, &target).map_err(|e| format!("não deu para pôr a cópia no lugar: {e}"))?;
    }
    drop(staging);
    Ok(Installed { manifest, dir: target, replaced, kept_data, files: copied.files, skipped: copied.skipped })
}

/// O manifesto do plugin instalado com este id, se a pasta existe (erro: o instalado é inválido).
pub fn installed_manifest(plugins_dir: &Path, id: &str) -> Option<Result<Manifest, String>> {
    if !manifest::valid_id(id) {
        return None;
    }
    let dir = plugins_dir.join(id);
    std::fs::symlink_metadata(&dir).ok().filter(|m| m.is_dir())?;
    Some(manifest::load(&dir, &super::super::is_known_scope))
}

/// Apaga a pasta instalada do plugin, inteira (com a `data/`). Antes, ela sai do lugar (vai para uma pasta
/// oculta ao lado), para o registro nunca ver um plugin pela metade. Não segue links.
pub fn remove_installed(plugins_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !manifest::valid_id(id) {
        return Err(format!("id inválido: {}", manifest::clip(id, 64)));
    }
    let plugins = plugins_dir.canonicalize().map_err(|e| format!("{}: {e}", plugins_dir.display()))?;
    let target = plugins.join(id);
    match std::fs::symlink_metadata(&target) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
        Ok(_) => return Err(format!("{} não é uma pasta de plugin", target.display())),
        Err(_) => return Err(format!("{} não existe", target.display())),
    }
    let staging = Staging::new(&plugins, "av-remove")?;
    std::fs::rename(&target, staging.root.join(id)).map_err(|e| format!("não deu para tirar {} do lugar: {e}", target.display()))?;
    drop(staging);
    Ok(target)
}

/// Um `.tar.gz` extraído numa pasta oculta ao lado da pasta dos plugins (apagada quando isto sai de cena).
pub struct Extracted {
    _staging: Staging,
    /// A pasta do plugin dentro do que foi extraído.
    pub root: PathBuf,
}

/// Extrai um plugin empacotado (regras em `archive.rs`) para instalar com [`install_dir`].
pub fn extract_archive(archive: &Path, plugins_dir: &Path) -> Result<Extracted, String> {
    std::fs::create_dir_all(plugins_dir).map_err(|e| format!("não deu para criar a pasta dos plugins {}: {e}", plugins_dir.display()))?;
    let plugins = plugins_dir.canonicalize().map_err(|e| format!("{}: {e}", plugins_dir.display()))?;
    let staging = Staging::new(&plugins, "av-extract")?;
    let root = super::archive::extract_tar_gz(archive, &staging.root)?;
    Ok(Extracted { _staging: staging, root })
}

/// O que mudou de um manifesto para o outro, em português, um item por mudança.
pub fn manifest_changes(old: &Manifest, new: &Manifest) -> Vec<String> {
    let mut out = Vec::new();
    let mut field = |name: &str, a: String, b: String| {
        if a != b {
            out.push(format!("{name}: {a} → {b}"));
        }
    };
    field("versão", old.version.clone(), new.version.clone());
    field("nome", old.name.clone(), new.name.clone());
    field("comando", old.command.join(" "), new.command.join(" "));
    let on = |b: bool| if b { "ligada" } else { "desligada" }.to_owned();
    field("rede", on(old.permissions.network), on(new.permissions.network));
    let autonomy = |m: &Manifest| {
        m.permissions
            .max_autonomy
            .and_then(|a| serde_json::to_value(a).ok())
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_else(|| "-".into())
    };
    field("autonomia máxima", autonomy(old), autonomy(new));
    let contributes = |m: &Manifest| {
        let c = &m.contributes;
        let mut list: Vec<String> = Vec::new();
        if c.events {
            list.push("eventos".into());
        }
        if c.tools {
            list.push("ferramentas".into());
        }
        if let Some(w) = &c.work_items {
            list.push(format!("work items ({})", w.label));
        }
        if list.is_empty() { "nada".into() } else { list.join(", ") }
    };
    field("oferece", contributes(old), contributes(new));
    field(
        "esquema das configurações",
        old.contributes.settings.clone().unwrap_or_else(|| "-".into()),
        new.contributes.settings.clone().unwrap_or_else(|| "-".into()),
    );
    let before: BTreeSet<&String> = old.permissions.scopes.iter().collect();
    let after: BTreeSet<&String> = new.permissions.scopes.iter().collect();
    let added: Vec<&str> = after.difference(&before).map(|s| s.as_str()).collect();
    let removed: Vec<&str> = before.difference(&after).map(|s| s.as_str()).collect();
    if !added.is_empty() {
        out.push(format!("escopos novos: {}", added.join(", ")));
    }
    if !removed.is_empty() {
        out.push(format!("escopos tirados: {}", removed.join(", ")));
    }
    out
}

/// Retrato da pasta de origem para o `av plugin dev` perceber que algo mudou: caminho, tamanho e data de cada
/// arquivo, com as mesmas regras da cópia.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Snapshot(Vec<(PathBuf, u64, Option<SystemTime>)>);

pub fn source_snapshot(src: &Path) -> Snapshot {
    let cargo = src.join("Cargo.toml").is_file();
    let mut out = Vec::new();
    walk(src, Path::new(""), cargo, &mut out);
    Snapshot(out)
}

fn walk(dir: &Path, rel: &Path, cargo: bool, out: &mut Vec<(PathBuf, u64, Option<SystemTime>)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        if out.len() > MAX_ENTRIES {
            return;
        }
        let name = entry.file_name();
        let Some(text) = name.to_str() else { continue };
        if skip_reason(text, rel.as_os_str().is_empty(), cargo).is_some() {
            continue;
        }
        let path = rel.join(&name);
        let Ok(meta) = entry.metadata() else { continue };
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            walk(&entry.path(), &path, cargo, out);
        } else {
            out.push((path, meta.len(), meta.modified().ok()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFESTO: &str = "id = \"meu-plugin\"\nname = \"Meu plugin\"\nversion = \"0.1.0\"\napi = 1\ncommand = [\"bin/plugin\"]\n";

    fn origem(base: &Path, manifesto: &str) -> PathBuf {
        let dir = base.join("origem");
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::create_dir_all(dir.join("data")).unwrap();
        std::fs::write(dir.join("data/estado"), "da origem").unwrap();
        std::fs::write(dir.join("plugin.toml"), manifesto).unwrap();
        std::fs::write(dir.join("bin/plugin"), "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir.join("bin/plugin"), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        dir
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn instala_sem_seguir_links_e_troca_preservando_data() {
        let tmp = tempfile::tempdir().unwrap();
        let src = origem(tmp.path(), MANIFESTO);
        let fora = tmp.path().join("segredo");
        std::fs::write(&fora, "não copie").unwrap();
        std::os::unix::fs::symlink(&fora, src.join("link")).unwrap();
        let plugins = tmp.path().join("plugins");

        let first = install_dir(&src, &plugins).unwrap();
        let dir = plugins.canonicalize().unwrap().join("meu-plugin");
        assert_eq!(first.dir, dir);
        assert!(first.replaced.is_none() && !first.kept_data);
        assert!(dir.join("bin/plugin").is_file() && dir.join("plugin.toml").is_file());
        assert!(!dir.join("link").exists() && !dir.join(".git").exists() && !dir.join("data").exists());
        assert!(first.skipped.iter().any(|s| s.starts_with("link: link simbólico")), "{:?}", first.skipped);
        assert!(first.skipped.iter().any(|s| s.starts_with("data: ")), "{:?}", first.skipped);
        // O modo de execução vem junto.
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(dir.join("bin/plugin")).unwrap().permissions().mode() & 0o111, 0o111);

        // O plugin grava em `data`; a reinstalação a preserva e diz o que mudou no manifesto.
        std::fs::create_dir(dir.join("data")).unwrap();
        std::fs::write(dir.join("data/estado"), "do plugin").unwrap();
        let novo = MANIFESTO.replace("0.1.0", "0.2.0") + "[permissions]\nnetwork = true\nscopes = [\"tasks:read\"]\n";
        std::fs::write(src.join("plugin.toml"), novo).unwrap();
        let second = install_dir(&src, &plugins).unwrap();
        assert!(second.kept_data);
        assert_eq!(std::fs::read_to_string(dir.join("data/estado")).unwrap(), "do plugin");
        assert_eq!(second.replaced.unwrap(), ["versão: 0.1.0 → 0.2.0", "rede: desligada → ligada", "escopos novos: tasks:read"]);
        // Nada de pasta de cópia sobrando.
        let left: Vec<_> = std::fs::read_dir(&plugins).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["meu-plugin"]);
    }

    #[test]
    fn origem_invalida_ou_a_propria_instalada_e_recusada() {
        let tmp = tempfile::tempdir().unwrap();
        let src = origem(tmp.path(), &MANIFESTO.replace("api = 1", "api = 3"));
        assert!(install_dir(&src, &tmp.path().join("plugins")).unwrap_err().contains("não é um plugin válido"));
        // A pasta instalada não é origem de si mesma.
        let plugins = tmp.path().join("plugins");
        std::fs::create_dir_all(&plugins).unwrap();
        let installed = plugins.join("meu-plugin");
        std::fs::rename(origem(tmp.path(), MANIFESTO), &installed).unwrap();
        let err = install_dir(&installed, &plugins).unwrap_err();
        assert!(err.contains("é a instalada") || err.contains("sandbox"), "{err}");
    }

    #[test]
    fn retrato_muda_quando_um_arquivo_muda_e_ignora_data() {
        let tmp = tempfile::tempdir().unwrap();
        let src = origem(tmp.path(), MANIFESTO);
        let before = source_snapshot(&src);
        std::fs::write(src.join("data/outro"), "x").unwrap();
        std::fs::write(src.join(".git/HEAD"), "x").unwrap();
        assert_eq!(source_snapshot(&src), before, "data e ocultos não contam");
        std::fs::write(src.join("bin/plugin"), "#!/bin/sh\necho mudou\n").unwrap();
        assert_ne!(source_snapshot(&src), before);
    }

    #[test]
    fn remover_apaga_a_pasta_inteira_sem_seguir_link() {
        let tmp = tempfile::tempdir().unwrap();
        let plugins = tmp.path().join("plugins");
        std::fs::create_dir_all(plugins.join("meu-plugin/data")).unwrap();
        std::fs::write(plugins.join("meu-plugin/data/estado"), "x").unwrap();
        // Um link dentro da pasta apontando para fora: o alvo fica.
        let fora = tmp.path().join("fora");
        std::fs::create_dir(&fora).unwrap();
        std::fs::write(fora.join("arquivo"), "fica").unwrap();
        av_fake_cli::symlink(&fora, &plugins.join("meu-plugin/link"));
        assert!(installed_manifest(&plugins, "meu-plugin").unwrap().is_err(), "sem plugin.toml é inválido");
        remove_installed(&plugins, "meu-plugin").unwrap();
        assert!(!plugins.join("meu-plugin").exists());
        assert_eq!(std::fs::read_to_string(fora.join("arquivo")).unwrap(), "fica");
        assert_eq!(std::fs::read_dir(&plugins).unwrap().count(), 0, "nada sobrando");
        assert!(remove_installed(&plugins, "meu-plugin").unwrap_err().contains("não existe"));
        assert!(remove_installed(&plugins, "..").is_err());
        assert!(installed_manifest(&plugins, "meu-plugin").is_none());
    }

    #[test]
    fn target_do_cargo_so_fica_de_fora_com_cargo_toml() {
        assert_eq!(skip_reason("target", true, true), Some("pasta de build do Cargo"));
        assert_eq!(skip_reason("target", true, false), None);
        assert_eq!(skip_reason("target", false, true), None);
        assert_eq!(skip_reason("data", false, false), None);
        assert!(skip_reason(".env", false, false).is_some());
    }
}
