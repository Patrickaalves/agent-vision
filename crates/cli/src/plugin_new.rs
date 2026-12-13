//! `av plugin new`: gera a pasta de um plugin a partir dos modelos embutidos na CLI
//! (`crates/cli/templates/plugin/`, e o código Rust de `crates/plugin-sdk/examples/modelo.rs`, que compila como
//! exemplo do SDK com todas as contribuições).
//!
//! - **O SDK vai junto:** no Rust, uma cópia do `av-plugin-sdk` em `sdk/`; o plugin compila sem o repositório.
//! - **Os modelos são de linha:** `{{nome}}` vira o valor, e uma linha com `{{#flag}}` (ou `{{^flag}}`) abre um
//!   trecho que só fica com a flag ligada (desligada), até a linha com `{{/flag}}`. As linhas das marcas saem.
//! - **O resultado passa no `av plugin validate`** (o teste confere cada combinação), e nada é executado.

use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use clap::ValueEnum;

/// A linguagem do plugin gerado.
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum Lang {
    /// Rust, sobre o `av-plugin-sdk` (copiado para `sdk/`).
    Rust,
}

/// O que o plugin oferece (`[contributes]` do manifesto).
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum Contribution {
    /// Recebe as mudanças das tarefas.
    Events,
    /// Ferramentas para os agents.
    Tools,
    /// Fonte de work items.
    WorkItems,
}

/// Um arquivo gerado: caminho relativo, conteúdo e se é executável.
#[derive(Debug, Clone)]
pub struct File {
    pub path: PathBuf,
    pub content: String,
    pub executable: bool,
}

const MANIFEST: &str = include_str!("../templates/plugin/plugin.toml");
const SCHEMA: &str = include_str!("../templates/plugin/settings.schema.json");
const README: &str = include_str!("../templates/plugin/README.md");
const RUST_CARGO: &str = include_str!("../templates/plugin/rust/Cargo.toml");
const RUST_SDK_CARGO: &str = include_str!("../templates/plugin/rust/sdk-Cargo.toml");
const RUST_BIN: &str = include_str!("../templates/plugin/rust/bin-plugin");
const RUST_GITIGNORE: &str = include_str!("../templates/plugin/rust/gitignore");
const RUST_MAIN: &str = include_str!("../../plugin-sdk/examples/modelo.rs");
const RUST_SDK: &str = include_str!("../../plugin-sdk/src/lib.rs");

/// O nome legível a partir do id (`meu-plugin` → `Meu plugin`).
fn display_name(id: &str) -> String {
    let words = id.replace('-', " ");
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// Os arquivos do plugin (função pura; [`generate`] grava).
pub fn files(id: &str, lang: Lang, contributes: &[Contribution]) -> Vec<File> {
    let has = |c: Contribution| contributes.contains(&c);
    let name = display_name(id);
    let label: String = name.chars().take(40).collect();
    let command = match lang {
        Lang::Rust => "[\"bin/plugin\"]".to_owned(),
    };
    // A ferramenta de exemplo conta as tarefas pela ponte, que pede `tasks:read`.
    let scopes = if has(Contribution::Tools) { "\"tasks:read\"" } else { "" };
    let vars = [
        ("id", id),
        ("name", &name),
        ("label", &label),
        ("command", &command),
        ("scopes", scopes),
        ("sdk_version", env!("CARGO_PKG_VERSION")),
    ];
    let flags = [
        ("events", has(Contribution::Events)),
        ("tools", has(Contribution::Tools)),
        ("work_items", has(Contribution::WorkItems)),
        ("rust", lang == Lang::Rust),
        ("modelo", false),
    ];
    let text = |template: &str| render(template, &vars, &flags);
    let file = |path: &str, content: String| File { path: path.into(), content, executable: false };
    let mut out = vec![
        file("plugin.toml", text(MANIFEST)),
        file("settings.schema.json", SCHEMA.to_owned()),
        file("README.md", text(README)),
    ];
    match lang {
        Lang::Rust => {
            out.push(file("Cargo.toml", text(RUST_CARGO)));
            out.push(file(".gitignore", RUST_GITIGNORE.to_owned()));
            out.push(file("src/main.rs", text(RUST_MAIN)));
            out.push(file("sdk/Cargo.toml", text(RUST_SDK_CARGO)));
            // O SDK vai como está: os `{{...}}` dele são texto.
            out.push(file("sdk/src/lib.rs", RUST_SDK.to_owned()));
            out.push(File { executable: true, ..file("bin/plugin", text(RUST_BIN)) });
        }
    }
    out
}

/// Aplica o modelo: troca `{{nome}}` e guarda ou tira os trechos das flags.
pub fn render(template: &str, vars: &[(&str, &str)], flags: &[(&str, bool)]) -> String {
    let flag = |name: &str| flags.iter().find(|(n, _)| *n == name).is_some_and(|(_, on)| *on);
    // Cada trecho aberto: se o que está dentro fica.
    let mut stack: Vec<bool> = Vec::new();
    let mut out = String::new();
    for line in template.split_inclusive('\n') {
        if let Some((kind, name)) = marker(line) {
            match kind {
                '#' => stack.push(flag(name)),
                '^' => stack.push(!flag(name)),
                _ => {
                    stack.pop();
                }
            }
            continue;
        }
        if stack.iter().all(|keep| *keep) {
            let mut line = line.to_owned();
            for (key, value) in vars {
                line = line.replace(&format!("{{{{{key}}}}}"), value);
            }
            out.push_str(&line);
        }
    }
    out
}

/// A marca de trecho da linha: `{{#nome}}`, `{{^nome}}` ou `{{/nome}}`, com `nome` em `[a-z_]`.
fn marker(line: &str) -> Option<(char, &str)> {
    let start = line.find("{{")?;
    let rest = &line[start + 2..];
    let kind = rest.chars().next().filter(|c| matches!(c, '#' | '^' | '/'))?;
    let end = rest.find("}}")?;
    let name = &rest[1..end];
    (!name.is_empty() && name.chars().all(|c| c.is_ascii_lowercase() || c == '_')).then_some((kind, name))
}

/// Grava o plugin em `parent/<id>` (que não pode existir) e devolve a pasta.
pub fn generate(parent: &Path, id: &str, lang: Lang, contributes: &[Contribution]) -> anyhow::Result<PathBuf> {
    if !av_daemon::plugin_dev::valid_id(id) {
        bail!("id inválido: {id} (use ^[a-z][a-z0-9-]{{1,31}}$, como `meu-plugin`)");
    }
    if id == "github" && contributes.contains(&Contribution::WorkItems) {
        bail!("um plugin com o id `github` não pode ser fonte de work items (é o id da integração embutida)");
    }
    let dir = parent.join(id);
    if dir.exists() {
        bail!("{} já existe", dir.display());
    }
    for file in files(id, lang, contributes) {
        let path = dir.join(&file.path);
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder).with_context(|| format!("não deu para criar {}", folder.display()))?;
        }
        std::fs::write(&path, &file.content).with_context(|| format!("não deu para gravar {}", path.display()))?;
        #[cfg(unix)]
        if file.executable {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))?;
        }
    }
    Ok(dir)
}

/// Os próximos passos, depois de gerar.
pub fn next_steps(dir: &Path, id: &str, lang: Lang) -> String {
    let build = match lang {
        Lang::Rust => "cargo build --release && cp target/release/plugin bin/plugin\n  ",
    };
    format!(
        "plugin {id} gerado em {}\npróximos passos:\n  cd {}\n  {build}av plugin check --run .\n  av plugin dev .\n  av plugin enable {id}\n",
        dir.display(),
        dir.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modelo_troca_variaveis_e_guarda_so_os_trechos_ligados() {
        let template = "a {{id}}\n# {{#x}}\nx ligado\n# {{^y}}\nsem y\n# {{/y}}\n# {{/x}}\n<!-- {{#y}} -->\ny\n<!-- {{/y}} -->\nfim {{id}}\n";
        assert_eq!(render(template, &[("id", "p")], &[("x", true), ("y", false)]), "a p\nx ligado\nsem y\nfim p\n");
        assert_eq!(render(template, &[("id", "p")], &[("x", false), ("y", true)]), "a p\ny\nfim p\n");
        // `{{...}}` que não é marca fica como está.
        assert_eq!(render("as marcas `{{#...}}` saem\n", &[], &[]), "as marcas `{{#...}}` saem\n");
    }

    #[test]
    fn cada_combinacao_gerada_passa_no_validate() {
        let all = [Contribution::Events, Contribution::Tools, Contribution::WorkItems];
        for mask in 0..8u8 {
            let chosen: Vec<Contribution> = all.iter().enumerate().filter(|(i, _)| mask & (1 << i) != 0).map(|(_, c)| *c).collect();
            let tmp = tempfile::tempdir().unwrap();
            let dir = generate(tmp.path(), "meu-plugin", Lang::Rust, &chosen).unwrap();
            let v = av_daemon::plugin_dev::validate(&dir);
            assert!(v.error.is_none(), "{chosen:?}: {v:?}");
            #[cfg(target_os = "linux")]
            assert!(v.ok(), "{chosen:?}: {v:?}");
            let m = v.manifest.unwrap();
            assert_eq!(m.contributes.events, chosen.contains(&Contribution::Events));
            assert_eq!(m.contributes.tools, chosen.contains(&Contribution::Tools));
            assert_eq!(m.contributes.work_items.is_some(), chosen.contains(&Contribution::WorkItems));
            assert_eq!(m.name, "Meu plugin");
            let main = std::fs::read_to_string(dir.join("src/main.rs")).unwrap();
            assert!(!main.contains("{{") && !main.contains("modelo que o `av plugin new`"), "{main}");
            assert_eq!(main.contains("fn changes"), chosen.contains(&Contribution::Events));
            assert_eq!(main.contains("fn call_tool"), chosen.contains(&Contribution::Tools));
            assert_eq!(main.contains("fn list_work_items"), chosen.contains(&Contribution::WorkItems));
            assert!(std::fs::read_to_string(dir.join("sdk/src/lib.rs")).unwrap().contains("pub trait Plugin"));
        }
    }

    #[test]
    fn id_invalido_ou_pasta_existente_sao_recusados() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(generate(tmp.path(), "Meu", Lang::Rust, &[]).unwrap_err().to_string().contains("id inválido"));
        assert!(generate(tmp.path(), "github", Lang::Rust, &[Contribution::WorkItems]).is_err());
        generate(tmp.path(), "meu", Lang::Rust, &[]).unwrap();
        assert!(generate(tmp.path(), "meu", Lang::Rust, &[]).unwrap_err().to_string().contains("já existe"));
    }
}
