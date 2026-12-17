//! Local Hub: um proxy de desenvolvimento que sobe vários fronts juntos. Opcional e desligado por padrão
//! (Configurações → Serviços). Ligado, a janela Serviços sugere subir pelo hub cada front que ele conhece.
//!
//! # Regras
//!
//! - O hub é uma pasta **escolhida pelo usuário** com `src/index.js` e `local-hub.config.json`; os fronts dele saem
//!   desse arquivo e do `local-hub.config.local.json`, que o sobrepõe campo a campo, como o próprio hub faz:
//!   `{"frontends": {"<nome>": {"dir": "../pasta", "port": 4311}}}`, com `dir` relativo à pasta do hub.
//! - Como nos perfis de linguagem (`crate::service_profiles`), só sugere: nada é salvo nem executado, e o agent-vision
//!   nunca grava na pasta do hub.
//! - **O comando é montado aqui.** O nome do front só entra se tiver letras, números e `-_.`, e a pasta do hub vai na
//!   variável [`DIR_ENV`], que o shell lê entre aspas: caminho do usuário nunca é escrito no comando.
//! - Só um hub roda por vez, porque a porta do proxy é uma só. Para outros fronts, use o painel do hub ou acrescente os
//!   nomes ao comando do serviço.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::model::ServiceInput;
use crate::paths;
use crate::service_profiles::{MAX_FILE_BYTES, MAX_NAME, ServiceSuggestion};
use crate::shell::{ShellKind, Syntax};

pub const PROFILE: &str = "local-hub";
pub const LABEL: &str = "Local Hub";
const CONFIG: &str = "local-hub.config.json";
const LOCAL_CONFIG: &str = "local-hub.config.local.json";
const DIR_ENV: &str = "LOCAL_HUB_DIR";
const MAX_FRONTS: usize = 100;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[serde(default)]
#[ts(export, export_to = "core.ts")]
pub struct LocalHubSettings {
    pub enabled: bool,
    pub dir: String,
    /// Abrir o painel do hub no navegador quando ele sobe (`--open`).
    pub open_panel: bool,
}

impl Default for LocalHubSettings {
    fn default() -> Self {
        LocalHubSettings { enabled: false, dir: String::new(), open_panel: true }
    }
}

/// `GET /api/local-hub`: a escolha salva e o que o hub conhece.
#[derive(Debug, Clone, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct LocalHubStatus {
    pub settings: LocalHubSettings,
    /// Um projeto cadastrado que é um Local Hub, para preencher a pasta.
    pub detected: Option<String>,
    pub fronts: Vec<LocalHubFront>,
    /// Por que os fronts não puderam ser lidos.
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct LocalHubFront {
    pub name: String,
    pub dir: String,
    pub port: Option<u16>,
    /// A pasta existe nesta máquina.
    pub exists: bool,
}

#[derive(Default, Deserialize)]
struct Config {
    #[serde(default)]
    frontends: BTreeMap<String, Front>,
}

#[derive(Default, Deserialize)]
struct Front {
    dir: Option<String>,
    port: Option<u16>,
}

pub fn is_hub(dir: &Path) -> bool {
    dir.join(CONFIG).is_file() && dir.join("src/index.js").is_file()
}

/// Os fronts que o hub conhece, por nome.
pub fn fronts(hub: &Path) -> Result<Vec<LocalHubFront>, String> {
    if !is_hub(hub) {
        return Err(format!("a pasta não é um Local Hub: faltam {CONFIG} e src/index.js"));
    }
    let mut merged = read(&hub.join(CONFIG))?.frontends;
    let local = hub.join(LOCAL_CONFIG);
    if local.is_file() {
        for (name, over) in read(&local)?.frontends {
            let front = merged.entry(name).or_default();
            front.dir = over.dir.or(front.dir.take());
            front.port = over.port.or(front.port);
        }
    }
    Ok(merged
        .into_iter()
        .filter(|(name, _)| valid_name(name))
        .filter_map(|(name, front)| {
            let joined = hub.join(front.dir?);
            // Sem a pasta, fica o caminho como escrito: a tela mostra o que falta clonar.
            let found = paths::canonicalize(&joined).ok().filter(|dir| dir.is_dir());
            let exists = found.is_some();
            Some(LocalHubFront { name, dir: found.unwrap_or(joined).display().to_string(), port: front.port, exists })
        })
        .take(MAX_FRONTS)
        .collect())
}

fn read(file: &Path) -> Result<Config, String> {
    let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let size = std::fs::metadata(file).map_err(|e| format!("{name}: {e}"))?.len();
    if size > MAX_FILE_BYTES {
        return Err(format!("{name}: arquivo grande demais"));
    }
    let text = std::fs::read_to_string(file).map_err(|e| format!("{name}: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("{name}: {e}"))
}

/// Sem `-` no começo: viraria uma opção do hub.
fn valid_name(name: &str) -> bool {
    name.len() <= 40
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// Uma sugestão por front do hub que fica dentro do projeto.
pub fn suggestions(settings: &LocalHubSettings, project: &Path, syntax: Syntax) -> Vec<ServiceSuggestion> {
    if !settings.enabled {
        return Vec::new();
    }
    let hub = PathBuf::from(&settings.dir);
    let Ok(project) = paths::canonicalize(project) else { return Vec::new() };
    let program = match syntax.kind {
        ShellKind::Posix => format!("node \"${DIR_ENV}/src/index.js\""),
        ShellKind::PowerShell => format!("node \"$env:{DIR_ENV}/src/index.js\""),
        ShellKind::Cmd => format!("node \"%{DIR_ENV}%\\src\\index.js\""),
    };
    let open = if settings.open_panel { " --open" } else { "" };
    // Config com erro: a tela de Configurações mostra o motivo; aqui só não há o que sugerir.
    fronts(&hub)
        .unwrap_or_default()
        .into_iter()
        .filter(|front| front.exists)
        .filter_map(|front| {
            let cwd = Path::new(&front.dir).strip_prefix(&project).ok()?;
            let cwd = cwd.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            let name: String = format!("{} ({LABEL})", front.name).chars().take(MAX_NAME).collect();
            Some(ServiceSuggestion {
                input: ServiceInput {
                    name,
                    command: format!("{program} {}{open}", syntax.arg(&front.name)),
                    cwd,
                    env: BTreeMap::from([(DIR_ENV.to_owned(), settings.dir.clone())]),
                    ..ServiceInput::default()
                },
                profile: PROFILE.to_owned(),
                source: CONFIG.to_owned(),
                warning: None,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hub(root: &Path) -> PathBuf {
        let hub = root.join("meu hub");
        for dir in ["meu hub/src", "fronts/loja", "fronts/conta"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        std::fs::write(hub.join("src/index.js"), "").unwrap();
        std::fs::write(
            hub.join(CONFIG),
            r#"{"port":443,"frontends":{"menu":{"dir":"../fronts/menu","port":4310},"loja":{"dir":"../x","port":4311}}}"#,
        )
        .unwrap();
        std::fs::write(
            hub.join(LOCAL_CONFIG),
            r#"{"frontends":{"loja":{"dir":"../fronts/loja"},"conta":{"dir":"../fronts/conta","port":4312},
                "--all":{"dir":"../fronts/conta"},"a; rm":{"dir":"../fronts/conta"}}}"#,
        )
        .unwrap();
        paths::canonicalize(&hub).unwrap()
    }

    #[test]
    fn junta_os_dois_arquivos_e_recusa_nomes_perigosos() {
        let tmp = tempfile::tempdir().unwrap();
        let list = fronts(&hub(tmp.path())).unwrap();
        let seen: Vec<_> = list.iter().map(|f| (f.name.as_str(), f.port, f.exists)).collect();
        assert_eq!(seen, [("conta", Some(4312), true), ("loja", Some(4311), true), ("menu", Some(4310), false)]);
        assert!(fronts(tmp.path()).is_err());
    }

    #[test]
    fn sugere_so_os_fronts_do_projeto_e_so_ligado() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = hub(tmp.path()).display().to_string();
        let on = LocalHubSettings { enabled: true, dir: dir.clone(), open_panel: true };
        let loja = suggestions(&on, &tmp.path().join("fronts/loja"), Syntax::UNIX);
        assert_eq!(loja.len(), 1);
        assert_eq!(loja[0].input.command, "node \"$LOCAL_HUB_DIR/src/index.js\" loja --open");
        assert_eq!(loja[0].input.env.get(DIR_ENV), Some(&dir));
        assert_eq!(loja[0].input.cwd, "");

        let parent = suggestions(&LocalHubSettings { open_panel: false, ..on.clone() }, tmp.path(), Syntax::UNIX);
        let seen: Vec<_> = parent.iter().map(|s| (s.input.cwd.as_str(), s.input.command.ends_with("--open"))).collect();
        assert_eq!(seen, [("fronts/conta", false), ("fronts/loja", false)]);

        assert!(suggestions(&LocalHubSettings { enabled: false, ..on }, tmp.path(), Syntax::UNIX).is_empty());
    }
}
