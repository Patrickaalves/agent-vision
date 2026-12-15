//! Embute apenas os arquivos explicitamente enumerados nos catálogos oficiais: o dos plugins
//! (`plugins/catalog.json`) e o dos apps (`apps/catalog.json`). Um arquivo cujo SHA-256 (ou tamanho) não
//! bate com o catálogo faz o build falhar. A compilação normal não exige Python, rede nem a execução de plugins.
use sha2::{Digest, Sha256};
use std::{env, fs, path::Path, path::PathBuf};

fn main() {
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("catalog.rs"), plugins(&manifest_dir.join("../../plugins"))).unwrap();
    fs::write(out.join("apps_catalog.rs"), apps(&manifest_dir.join("../../apps"))).unwrap();
}

/// O SHA-256 do arquivo, em hex minúsculo.
fn sha256(path: &Path) -> String {
    Sha256::digest(fs::read(path).unwrap())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
}

/// O caminho dentro de `root`, um segmento por vez: sem vazio, sem `.` no começo (nem `..`), só letras,
/// dígitos, `-`, `_` e `.`, e sem link em nenhum ponto. Precisa ser um arquivo.
fn checked_path<'a>(root: &Path, parts: impl IntoIterator<Item = &'a str>) -> PathBuf {
    let mut path = root.to_path_buf();
    for part in parts {
        assert!(
            !part.is_empty()
                && !part.starts_with('.')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
            "caminho recusado no catálogo: {part:?}"
        );
        path.push(part);
        assert!(!path.is_symlink(), "link recusado no catálogo: {}", path.display());
    }
    assert!(path.is_file(), "arquivo do catálogo não existe: {}", path.display());
    println!("cargo:rerun-if-changed={}", path.display());
    path
}

fn plugins(root: &Path) -> String {
    let file = root.join("catalog.json");
    println!("cargo:rerun-if-changed={}", file.display());
    let catalog: serde_json::Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    assert_eq!(catalog["version"], 1);
    let mut code = String::from("&[\n");
    for plugin in catalog["plugins"].as_array().unwrap() {
        let id = plugin["id"].as_str().unwrap();
        for entry in plugin["files"].as_array().unwrap() {
            let name = entry["path"].as_str().unwrap();
            let path = checked_path(root, std::iter::once(id).chain(name.split('/')));
            assert_eq!(
                entry["sha256"],
                sha256(&path),
                "atualize o catálogo com python3 scripts/plugin-catalog.py"
            );
            let executable = entry["executable"].as_bool().unwrap();
            code.push_str(&format!(
                "({id:?}, {name:?}, include_bytes!({path:?}), {executable}),\n"
            ));
        }
    }
    code.push(']');
    code
}

/// O catálogo oficial de apps: o índice (contrato 1) com o manifesto e os arquivos de cada versão. Cada arquivo é
/// conferido pelo SHA-256 e pelo tamanho e embutido pelo caminho relativo a `apps/` (o do índice).
fn apps(root: &Path) -> String {
    let file = root.join("catalog.json");
    println!("cargo:rerun-if-changed={}", file.display());
    let catalog: serde_json::Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    assert_eq!(catalog["contract"], 1, "apps/catalog.json precisa de contract: 1");
    assert_eq!(catalog["store"]["id"], "official");
    let mut code = String::from("&[\n");
    for (id, app) in catalog["apps"].as_object().unwrap() {
        for version in app["versions"].as_array().unwrap() {
            let manifest = std::iter::once((&version["manifest"], &version["sha256"], &version["size"]));
            let files = version["files"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| (&f["path"], &f["sha256"], &f["size"]));
            for (name, hash, size) in manifest.chain(files) {
                let name = name.as_str().unwrap();
                assert!(
                    name.starts_with(&format!("{id}/")),
                    "{name} fica fora da pasta do app {id}"
                );
                let path = checked_path(root, name.split('/'));
                assert_eq!(
                    *hash,
                    sha256(&path),
                    "{name} não confere com apps/catalog.json; atualize com python3 scripts/plugin-catalog.py"
                );
                if let Some(size) = size.as_u64() {
                    assert_eq!(
                        size,
                        fs::metadata(&path).unwrap().len(),
                        "{name} não tem o tamanho de apps/catalog.json; atualize com python3 scripts/plugin-catalog.py"
                    );
                }
                code.push_str(&format!("({name:?}, include_bytes!({path:?})),\n"));
            }
        }
    }
    code.push(']');
    code
}
