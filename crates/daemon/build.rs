//! Embute apenas os arquivos explicitamente enumerados no catálogo oficial.
//! A compilação normal não exige Python, rede nem a execução de plugins.
use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

fn main() {
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("../../plugins");
    let file = root.join("catalog.json");
    println!("cargo:rerun-if-changed={}", file.display());
    let catalog: serde_json::Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    assert_eq!(catalog["version"], 1);
    let mut code = String::from("&[\n");
    for plugin in catalog["plugins"].as_array().unwrap() {
        let id = plugin["id"].as_str().unwrap();
        for entry in plugin["files"].as_array().unwrap() {
            let name = entry["path"].as_str().unwrap();
            let mut path = root.clone();
            for part in std::iter::once(id).chain(name.split('/')) {
                assert!(
                    !part.is_empty()
                        && !part.starts_with('.')
                        && part
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                );
                path.push(part);
                assert!(!path.is_symlink());
            }
            assert!(path.is_file());
            println!("cargo:rerun-if-changed={}", path.display());
            let hash = Sha256::digest(fs::read(&path).unwrap())
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            assert_eq!(
                entry["sha256"], hash,
                "atualize o catálogo com python3 scripts/plugin-catalog.py"
            );
            let executable = entry["executable"].as_bool().unwrap();
            code.push_str(&format!(
                "({id:?}, {name:?}, include_bytes!({path:?}), {executable}),\n"
            ));
        }
    }
    code.push(']');
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("catalog.rs"),
        code,
    )
    .unwrap();
}
