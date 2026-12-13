//! Extrair um plugin empacotado em `.tar.gz` (`av plugin install <arquivo>`). O arquivo é conteúdo não
//! confiável:
//!
//! - **Recusa o arquivo inteiro** quando uma entrada tem caminho absoluto, `..`, prefixo de unidade, ou é link
//!   (simbólico ou físico), dispositivo ou fifo: só arquivo comum e pasta passam. Nada de `unpack` do tar, que
//!   pularia ou ajustaria a entrada em vez de recusar.
//! - **Numa pasta nova**, em que a extração só cria (`create_new`): uma entrada repetida é erro, e como
//!   nenhum link é criado, nenhum caminho sai da pasta.
//! - **Modo** só `0755` ou `0644` (o bit de execução do dono decide); nada de setuid, dono ou data.
//! - Os mesmos tetos de entradas e bytes da cópia de uma pasta (o gzip é lido em fluxo, contado depois de
//!   descomprimido).

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use super::install::{MAX_BYTES, MAX_ENTRIES};

/// Extrai `archive` (tar comprimido com gzip) em `dest`, que precisa estar vazia. Devolve a raiz do plugin:
/// `dest`, se o `plugin.toml` está no topo, ou a única pasta do topo, se ele está nela.
pub fn extract_tar_gz(archive: &Path, dest: &Path) -> Result<PathBuf, String> {
    let file = std::fs::File::open(archive).map_err(|e| format!("não deu para abrir {}: {e}", archive.display()))?;
    // As mensagens citam nomes de dentro do arquivo: vão limpas para o terminal.
    extract(flate2::read::GzDecoder::new(file), dest).map_err(|e| super::printable(&e))?;
    plugin_root(dest)
}

fn extract(reader: impl Read, dest: &Path) -> Result<(), String> {
    let mut tar = tar::Archive::new(reader);
    let mut entries = 0usize;
    let mut bytes = 0u64;
    for entry in tar.entries().map_err(|e| format!("arquivo .tar.gz ilegível: {e}"))? {
        let mut entry = entry.map_err(|e| format!("arquivo .tar.gz ilegível: {e}"))?;
        let kind = entry.header().entry_type();
        // Cabeçalhos de extensão que não são arquivos (o tar já aplica os de nome longo à entrada seguinte).
        if matches!(kind, tar::EntryType::XGlobalHeader | tar::EntryType::XHeader | tar::EntryType::GNULongName | tar::EntryType::GNULongLink) {
            continue;
        }
        let raw = entry.path().map_err(|e| format!("caminho ilegível no arquivo: {e}"))?.into_owned();
        let relative = safe_path(&raw)?;
        entries += 1;
        if entries > MAX_ENTRIES {
            return Err(format!("o arquivo passa de {MAX_ENTRIES} entradas"));
        }
        let Some(relative) = relative else { continue };
        let target = dest.join(&relative);
        match kind {
            tar::EntryType::Directory => {
                std::fs::create_dir_all(&target).map_err(|e| format!("não deu para criar {}: {e}", relative.display()))?;
            }
            tar::EntryType::Regular | tar::EntryType::Continuous => {
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| format!("não deu para criar {}: {e}", parent.display()))?;
                }
                let mode = entry.header().mode().unwrap_or(0o644);
                let mut out = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)
                    .map_err(|e| format!("{}: {e} (entrada repetida?)", relative.display()))?;
                let left = MAX_BYTES.saturating_sub(bytes);
                let copied = std::io::copy(&mut (&mut entry).take(left + 1), &mut out)
                    .map_err(|e| format!("não deu para extrair {}: {e}", relative.display()))?;
                bytes += copied;
                if bytes > MAX_BYTES {
                    return Err(format!("o arquivo passa de {} MiB descomprimido", MAX_BYTES / 1024 / 1024));
                }
                set_mode(&target, mode)?;
            }
            other => {
                return Err(format!(
                    "{} é {} no arquivo: só arquivos comuns e pastas são aceitos (nada de links)",
                    relative.display(),
                    describe(other)
                ));
            }
        }
    }
    Ok(())
}

/// O caminho de uma entrada, só com nomes normais (`.` é ignorado). `None`: a própria raiz (`./`).
fn safe_path(raw: &Path) -> Result<Option<PathBuf>, String> {
    let mut out = PathBuf::new();
    for component in raw.components() {
        match component {
            Component::Normal(name) => out.push(name),
            Component::CurDir => {}
            Component::ParentDir => return Err(format!("{}: caminho com `..` no arquivo", raw.display())),
            Component::RootDir | Component::Prefix(_) => return Err(format!("{}: caminho absoluto no arquivo", raw.display())),
        }
    }
    Ok((!out.as_os_str().is_empty()).then_some(out))
}

fn describe(kind: tar::EntryType) -> &'static str {
    match kind {
        tar::EntryType::Symlink => "um link simbólico",
        tar::EntryType::Link => "um link físico",
        tar::EntryType::Char | tar::EntryType::Block => "um dispositivo",
        tar::EntryType::Fifo => "um fifo",
        _ => "um tipo de entrada desconhecido",
    }
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let mode = if mode & 0o100 != 0 { 0o755 } else { 0o644 };
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).map_err(|e| format!("{}: {e}", path.display()))
}

#[cfg(not(unix))]
fn set_mode(_path: &Path, _mode: u32) -> Result<(), String> {
    Ok(())
}

/// A pasta do plugin dentro do que foi extraído.
fn plugin_root(dest: &Path) -> Result<PathBuf, String> {
    if dest.join(super::MANIFEST_FILE).is_file() {
        return Ok(dest.to_owned());
    }
    let entries: Vec<PathBuf> = std::fs::read_dir(dest)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .map(|e| e.path())
        .collect();
    match entries.as_slice() {
        [only] if only.is_dir() && only.join(super::MANIFEST_FILE).is_file() => Ok(only.clone()),
        _ => Err(format!("o arquivo não tem {} no topo nem numa única pasta do topo", super::MANIFEST_FILE)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Monta um `.tar.gz` com as entradas pedidas (escritas à mão no cabeçalho, para poder fazer as ruins).
    fn archive(entries: &[(&str, tar::EntryType, &[u8], Option<&str>)]) -> Vec<u8> {
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
        for (path, kind, data, link) in entries {
            let mut header = tar::Header::new_gnu();
            // `set_path` recusa `..` e absoluto: escreve o nome cru para testar a recusa.
            let name = path.as_bytes();
            header.as_old_mut().name[..name.len()].copy_from_slice(name);
            header.set_entry_type(*kind);
            header.set_size(data.len() as u64);
            header.set_mode(if path.ends_with(".sh") || path.contains("bin/") { 0o4755 } else { 0o644 });
            if let Some(link) = link {
                header.set_link_name(link).unwrap();
            }
            header.set_cksum();
            builder.append(&header, *data).unwrap();
        }
        builder.into_inner().unwrap().finish().unwrap()
    }

    fn extract_bytes(bytes: &[u8]) -> (tempfile::TempDir, Result<PathBuf, String>) {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("p.tar.gz");
        std::fs::write(&file, bytes).unwrap();
        let dest = tmp.path().join("dest");
        std::fs::create_dir(&dest).unwrap();
        let result = extract_tar_gz(&file, &dest);
        (tmp, result)
    }

    const MANIFESTO: &[u8] = b"id = \"meu\"\n";

    #[test]
    fn extrai_arquivos_e_pastas_e_acha_a_raiz() {
        let bytes = archive(&[
            ("meu/", tar::EntryType::Directory, b"", None),
            ("meu/plugin.toml", tar::EntryType::Regular, MANIFESTO, None),
            ("./meu/bin/plugin", tar::EntryType::Regular, b"#!/bin/sh\n", None),
        ]);
        let (_tmp, root) = extract_bytes(&bytes);
        let root = root.unwrap();
        assert!(root.ends_with("dest/meu"));
        assert_eq!(std::fs::read(root.join("plugin.toml")).unwrap(), MANIFESTO);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // Sem setuid: só 0755.
            assert_eq!(std::fs::metadata(root.join("bin/plugin")).unwrap().permissions().mode() & 0o7777, 0o755);
            assert_eq!(std::fs::metadata(root.join("plugin.toml")).unwrap().permissions().mode() & 0o7777, 0o644);
        }
        // No topo também vale.
        let (_tmp, root) = extract_bytes(&archive(&[("plugin.toml", tar::EntryType::Regular, MANIFESTO, None)]));
        assert!(root.unwrap().ends_with("dest"));
    }

    #[test]
    fn recusa_link_caminho_absoluto_ponto_ponto_e_repetido() {
        let casos: [(Vec<u8>, &str); 5] = [
            (archive(&[("../fora", tar::EntryType::Regular, b"x", None)]), "`..`"),
            (archive(&[("/etc/x", tar::EntryType::Regular, b"x", None)]), "absoluto"),
            (archive(&[("meu/link", tar::EntryType::Symlink, b"", Some("/etc/passwd"))]), "link simbólico"),
            (archive(&[("meu/duro", tar::EntryType::Link, b"", Some("meu/plugin.toml"))]), "link físico"),
            (
                archive(&[("plugin.toml", tar::EntryType::Regular, MANIFESTO, None), ("plugin.toml", tar::EntryType::Regular, b"y", None)]),
                "repetida",
            ),
        ];
        for (bytes, motivo) in casos {
            let (tmp, result) = extract_bytes(&bytes);
            let err = result.unwrap_err();
            assert!(err.contains(motivo), "{motivo}: {err}");
            assert!(!tmp.path().join("fora").exists());
        }
        let (_tmp, result) = extract_bytes(b"isto nao e gzip");
        assert!(result.unwrap_err().contains("ilegível"));
        let (_tmp, result) = extract_bytes(&archive(&[("leia-me", tar::EntryType::Regular, b"x", None)]));
        assert!(result.unwrap_err().contains("plugin.toml"));
    }
}
