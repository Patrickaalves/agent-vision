//! Importa e exporta o `.code-workspace` do VS Code.
//!
//! # Regras
//!
//! - O arquivo é só uma forma de entrada e saída: o espaço de trabalho continua no banco, e nada fica em sincronia.
//! - Quem chama é o token mestre (as rotas não têm linha em `scopes.rs`): elas leem e gravam no disco do usuário. Só
//!   arquivos com a extensão `.code-workspace` são lidos ou gravados.
//! - Importar cadastra as pastas que faltam e não tira nada: num espaço de mesmo nome, só acrescenta projetos. Uma
//!   pasta que não existe, ou de outra máquina (`uri`), volta em `missing`.
//! - Exportar por cima de um arquivo que existe exige `overwrite` e troca só `folders`: `settings`, `extensions` e o resto
//!   ficam. Os comentários do arquivo se perdem.

use std::io::Write;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::{Manager, ManagerError, Result};
use crate::{Project, Workspace, paths};

pub(super) const EXTENSION: &str = "code-workspace";
const MAX_BYTES: u64 = 1024 * 1024;
const MAX_FOLDERS: usize = 200;

/// O espaço depois de importar, quantos projetos foram cadastrados agora e as pastas do arquivo que ficaram de fora.
#[derive(Debug, Serialize)]
pub struct WorkspaceImport {
    pub workspace: Workspace,
    pub added: usize,
    pub missing: Vec<String>,
}

fn invalid(message: impl Into<String>) -> ManagerError {
    ManagerError::Invalid(message.into())
}

pub(super) fn is_workspace_file(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case(EXTENSION))
}

/// O JSON que o VS Code aceita: com comentários e vírgula antes de fechar. Trocados por espaço, a posição dos erros se mantém.
fn plain_json(text: &str) -> String {
    let mut out: Vec<char> = text.trim_start_matches('\u{feff}').chars().collect();
    let (mut i, mut comma) = (0, None);
    while i < out.len() {
        match (out[i], out.get(i + 1)) {
            ('"', _) => {
                comma = None;
                i += 1;
                while i < out.len() && out[i] != '"' {
                    i += if out[i] == '\\' { 2 } else { 1 };
                }
            }
            ('/', Some('/')) => {
                while i < out.len() && out[i] != '\n' {
                    out[i] = ' ';
                    i += 1;
                }
                continue;
            }
            ('/', Some('*')) => {
                let end = (i + 2..out.len()).find(|&j| out[j] == '*' && out.get(j + 1) == Some(&'/')).map_or(out.len(), |j| j + 2);
                for c in &mut out[i..end] {
                    if *c != '\n' {
                        *c = ' ';
                    }
                }
                i = end;
                continue;
            }
            (',', _) => comma = Some(i),
            ('}' | ']', _) => {
                if let Some(at) = comma.take() {
                    out[at] = ' ';
                }
            }
            (c, _) if !c.is_whitespace() => comma = None,
            _ => {}
        }
        i += 1;
    }
    out.into_iter().collect()
}

fn read(file: &Path) -> Result<Map<String, Value>> {
    let fail = |e: std::io::Error| invalid(format!("não foi possível ler {}: {e}", file.display()));
    let meta = std::fs::metadata(file).map_err(fail)?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err(invalid(format!("{} não é um arquivo de até 1 MiB", file.display())));
    }
    let text = std::fs::read_to_string(file).map_err(fail)?;
    match serde_json::from_str(&plain_json(&text)) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(invalid(format!("{} não é um espaço de trabalho do VS Code", file.display()))),
        Err(e) => Err(invalid(format!("{} não é um JSON válido: {e}", file.display()))),
    }
}

/// A pasta de uma entrada de `folders`; o caminho relativo parte da pasta do arquivo.
fn folder_dir(base: &Path, folder: &Value) -> Option<PathBuf> {
    let path = folder.get("path")?.as_str().filter(|p| !p.is_empty())?;
    paths::canonicalize(base.join(path)).ok().filter(|p| p.is_dir())
}

fn folders(doc: &Map<String, Value>) -> &[Value] {
    doc.get("folders").and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// `dir` a partir de `base`, com `/`, como o VS Code escreve. Em outra unidade do Windows não há caminho relativo.
fn relative(dir: &Path, base: &Path) -> String {
    let (to, from): (Vec<_>, Vec<_>) = (dir.components().collect(), base.components().collect());
    let shared = to.iter().zip(&from).take_while(|(a, b)| a == b).count();
    if shared == 0 {
        return dir.display().to_string();
    }
    let up = from[shared..].iter().map(|_| Component::ParentDir);
    let path: PathBuf = up.chain(to[shared..].iter().copied()).collect();
    if path.as_os_str().is_empty() { ".".into() } else { paths::to_slash(&path) }
}

/// O nome do espaço como nome de arquivo, também no Windows.
fn file_name(name: &str) -> String {
    let safe: String = name.chars().map(|c| if c.is_control() || r#"/\:*?"<>|"#.contains(c) { '-' } else { c }).collect();
    let safe = safe.trim_matches(|c: char| c == '.' || c.is_whitespace());
    format!("{}.{EXTENSION}", if safe.is_empty() { "workspace" } else { safe })
}

/// Grava ao lado e troca: uma falha no meio não estraga o arquivo que existia. Sem `overwrite`, nunca troca um.
fn write(file: &Path, doc: &Map<String, Value>, overwrite: bool) -> Result<()> {
    let fail = |e: std::io::Error| invalid(format!("não foi possível gravar {}: {e}", file.display()));
    let mut text = serde_json::to_string_pretty(doc).map_err(anyhow::Error::from)?.replace("\r\n", "\n");
    text.push('\n');
    if !overwrite {
        let mut new = std::fs::OpenOptions::new().write(true).create_new(true).open(file).map_err(fail)?;
        return new.write_all(text.as_bytes()).map_err(fail);
    }
    let temp = file.with_file_name(format!(".av-{}.tmp", Uuid::new_v4()));
    let done = std::fs::write(&temp, text)
        .and_then(|()| std::fs::set_permissions(&temp, std::fs::metadata(file)?.permissions()))
        .and_then(|()| std::fs::rename(&temp, file));
    if done.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    done.map_err(fail)
}

impl Manager {
    /// Cria um espaço com as pastas de um `.code-workspace`, ou as acrescenta ao que já tem o nome do arquivo.
    pub fn import_code_workspace(&self, path: &str) -> Result<WorkspaceImport> {
        let file = paths::expand_home(path);
        if !is_workspace_file(&file) {
            return Err(invalid("escolha um arquivo .code-workspace"));
        }
        let doc = read(&file)?;
        let file = paths::canonicalize(&file).map_err(anyhow::Error::from)?;
        let base = file.parent().ok_or_else(|| invalid("arquivo sem pasta"))?;
        let entries = folders(&doc);
        if entries.len() > MAX_FOLDERS {
            return Err(invalid(format!("o arquivo tem mais de {MAX_FOLDERS} pastas")));
        }
        let mut missing = Vec::new();
        let mut found = Vec::new();
        for entry in entries {
            match folder_dir(base, entry) {
                Some(dir) => found.push((dir, entry.get("name").and_then(Value::as_str).map(str::to_owned))),
                None => {
                    let text = entry.get("path").or_else(|| entry.get("uri")).and_then(Value::as_str);
                    missing.push(text.unwrap_or("?").to_owned());
                }
            }
        }
        if found.is_empty() {
            return Err(invalid(format!("nenhuma pasta de {} existe nesta máquina", file.display())));
        }
        let name: String = file.file_stem().unwrap_or_default().to_string_lossy().trim().chars().take(100).collect();
        let mut projects = self.projects()?;
        let (mut added, mut ids) = (0, Vec::new());
        for (dir, name) in found {
            let known = projects.iter().find(|p| paths::same(&p.path, &dir.to_string_lossy())).map(|p| p.id);
            ids.push(match known {
                Some(id) => id,
                None => {
                    let project = self.insert_project(Uuid::new_v4(), &dir, name, None)?;
                    added += 1;
                    projects.push(project);
                    projects[projects.len() - 1].id
                }
            });
        }
        let old = self.workspaces()?.into_iter().find(|w| w.name.to_lowercase() == name.to_lowercase());
        let id = old.as_ref().map(|w| w.id);
        let mut space = old.unwrap_or_else(|| Workspace { name, ..Workspace::default() });
        space.projects.extend(ids);
        Ok(WorkspaceImport { workspace: self.save_workspace(id, space)?, added, missing })
    }

    /// Grava o espaço num `.code-workspace` e devolve o caminho. `path` é o arquivo ou a pasta onde ele fica, com o nome do espaço.
    pub fn export_code_workspace(&self, id: Uuid, path: &str, overwrite: bool) -> Result<String> {
        let space = self.workspaces()?.into_iter().find(|w| w.id == id).ok_or_else(|| invalid("espaço de trabalho não encontrado"))?;
        let mut file = paths::expand_home(path);
        if path.trim().is_empty() {
            return Err(invalid("escolha a pasta do arquivo"));
        }
        if file.is_dir() {
            file.push(file_name(&space.name));
        } else if !is_workspace_file(&file) {
            return Err(invalid(format!("a pasta não existe: {}", file.display())));
        }
        let exists = file.symlink_metadata().is_ok();
        if exists && !overwrite {
            return Err(ManagerError::Conflict(format!("{} já existe", file.display())));
        }
        // Num link, vale o arquivo de verdade: é a pasta dele que o VS Code usa nos caminhos.
        let file = if exists {
            paths::canonicalize(&file).map_err(anyhow::Error::from)?
        } else {
            let parent = file.parent().filter(|p| p.is_dir()).ok_or_else(|| invalid(format!("a pasta não existe: {}", file.display())))?;
            paths::canonicalize(parent).map_err(anyhow::Error::from)?.join(file.file_name().unwrap_or_default())
        };
        let base = file.parent().unwrap_or(Path::new("")).to_owned();
        let mut doc = if exists { read(&file)? } else { Map::from_iter([("folders".into(), json!([])), ("settings".into(), json!({}))]) };
        let mut members: Vec<Project> = self.projects()?.into_iter().filter(|p| space.projects.contains(&p.id)).collect();
        members.sort_by_key(|p| p.name.to_lowercase());
        // A entrada que já aponta para um projeto do espaço fica como está, na ordem dela.
        let mut list = Vec::new();
        for entry in folders(&doc) {
            let Some(dir) = folder_dir(&base, entry) else { continue };
            if let Some(at) = members.iter().position(|p| paths::same(&p.path, &dir.to_string_lossy())) {
                members.remove(at);
                list.push(entry.clone());
            }
        }
        for project in members {
            let dir = Path::new(&project.path);
            let mut entry = json!({ "path": relative(dir, &base) });
            if dir.file_name().is_none_or(|n| n.to_string_lossy() != project.name) {
                entry["name"] = json!(project.name);
            }
            list.push(entry);
        }
        doc.insert("folders".into(), Value::Array(list));
        write(&file, &doc, exists)?;
        Ok(file.display().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, PathBuf, Manager) {
        let tmp = tempfile::tempdir().unwrap();
        let root = paths::canonicalize(tmp.path()).unwrap();
        for dir in ["dev/back", "dev/front", "dev/extra", "spaces"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        let manager = Manager::with_binaries(crate::Store::in_memory().unwrap(), Default::default()).unwrap();
        (tmp, root, manager)
    }

    fn json_of(file: &Path) -> Value {
        serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
    }

    #[test]
    fn json_com_comentarios_e_virgula_sobrando() {
        let text = "\u{feff}{ // um\n \"a\": \"x // não é, ]\\\"\", /* , */ \"b\": [1, 2, /* fim */ ], }";
        assert_eq!(serde_json::from_str::<Value>(&plain_json(text)).unwrap(), json!({ "a": "x // não é, ]\"", "b": [1, 2] }));
        // Um arquivo cortado no meio só falha na leitura do JSON.
        for text in ["\"abc\\", "/*", "/", "{\"a\": /* x"] {
            assert!(serde_json::from_str::<Value>(&plain_json(text)).is_err());
        }
    }

    #[test]
    fn importa_pastas_relativas_conta_as_que_faltam_e_repetir_so_acrescenta() {
        let (_tmp, root, m) = setup();
        let back = m.add_project(&root.join("dev/back").display().to_string(), None).unwrap();
        let file = root.join("spaces/Loja.code-workspace");
        std::fs::write(&file, r#"{ "folders": [{"path": "../dev/back"}, {"path": "../dev/front", "name": "Site"}, {"path": "../dev/sumiu"}, {"uri": "vscode-remote://x/y"}], }"#).unwrap();
        let done = m.import_code_workspace(file.to_str().unwrap()).unwrap();
        assert_eq!((done.workspace.name.as_str(), done.added, done.workspace.projects.len()), ("Loja", 1, 2));
        assert_eq!(done.missing, ["../dev/sumiu", "vscode-remote://x/y"]);
        assert!(done.workspace.projects.contains(&back.id));
        assert!(m.projects().unwrap().iter().any(|p| p.name == "Site"));

        std::fs::write(&file, r#"{"folders": [{"path": "../dev/extra"}]}"#).unwrap();
        let again = m.import_code_workspace(file.to_str().unwrap()).unwrap();
        assert_eq!((again.workspace.id, again.workspace.projects.len()), (done.workspace.id, 3));
        assert_eq!(m.workspaces().unwrap().len(), 1);
    }

    #[test]
    fn um_arquivo_que_nao_serve_nao_cadastra_nada() {
        let (_tmp, root, m) = setup();
        for (name, text) in [("a.json", "{}"), ("b.code-workspace", "{"), ("c.code-workspace", "[]"), ("d.code-workspace", r#"{"folders":[{"path":"nada"}]}"#)] {
            let file = root.join("spaces").join(name);
            std::fs::write(&file, text).unwrap();
            assert!(matches!(m.import_code_workspace(file.to_str().unwrap()), Err(ManagerError::Invalid(_))), "{name}");
        }
        assert!(m.projects().unwrap().is_empty() && m.workspaces().unwrap().is_empty());
    }

    #[test]
    fn exporta_com_caminhos_relativos_e_por_cima_preserva_o_resto() {
        let (_tmp, root, m) = setup();
        let add = |dir: &str, name: Option<&str>| m.add_project(&root.join(dir).display().to_string(), name.map(Into::into)).unwrap().id;
        let projects = vec![add("dev/back", None), add("dev/front", Some("Site"))];
        let space = m.save_workspace(None, Workspace { name: "Loja: web".into(), projects, ..Workspace::default() }).unwrap();
        let dir = root.join("spaces").display().to_string();
        let file = PathBuf::from(m.export_code_workspace(space.id, &dir, false).unwrap());
        assert_eq!(file, root.join("spaces/Loja- web.code-workspace"));
        assert_eq!(json_of(&file), json!({ "folders": [{ "path": "../dev/back" }, { "path": "../dev/front", "name": "Site" }], "settings": {} }));

        let kept = r#"{ "folders": [{"path": "../dev/extra"}, {"name": "web", "path": "../dev/front"}], "settings": {"a": 1}, "extensions": {"recommendations": ["x"]} }"#;
        std::fs::write(&file, kept).unwrap();
        assert!(matches!(m.export_code_workspace(space.id, &dir, false), Err(ManagerError::Conflict(_))));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), kept);
        m.export_code_workspace(space.id, &dir, true).unwrap();
        assert_eq!(
            json_of(&file),
            json!({ "folders": [{ "name": "web", "path": "../dev/front" }, { "path": "../dev/back" }], "settings": { "a": 1 }, "extensions": { "recommendations": ["x"] } })
        );

        // Um arquivo ilegível não é trocado, e nada sobra na pasta.
        std::fs::write(&file, "{").unwrap();
        assert!(m.export_code_workspace(space.id, &dir, true).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{");
        assert!(m.export_code_workspace(space.id, &root.join("spaces/x.txt").display().to_string(), true).is_err());
        assert_eq!(std::fs::read_dir(root.join("spaces")).unwrap().count(), 1);
    }
}
