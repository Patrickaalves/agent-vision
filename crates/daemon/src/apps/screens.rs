//! As telas dos apps instalados (item `screen`, `av_core::apps::screen`).
//!
//! - A instalação grava o arquivo da tela em `<dados>/apps/screens/<fonte>/<app>/<id>.yaml` ([`write`]), sem seguir
//!   link em nenhuma pasta do caminho; o registro do app guarda o caminho e o hash ([`CreatedKind::Screen`]).
//! - **Toda leitura confere a tela de novo** ([`view`]), com as regras do app guardadas no registro (os hosts de
//!   `permissions.network` e os itens que ele criou): o arquivo está na pasta de dados e pode ter mudado. Tela que não
//!   passa aparece na lista com o motivo e não é desenhada.
//! - Nada aqui executa ou busca algo: a resposta leva a tela conferida e os dados que ela pode citar (`app`,
//!   `config` e os itens criados).

use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use av_core::apps::installed::{CreatedKind, InstalledApp};
use av_core::apps::screen::{ScreenDoc, ScreenRules, parse_screen};
use av_core::apps::TrustLevel;
use av_core::nofollow::Dir;
use av_core::{Manager, ManagerError};
use serde::Serialize;
use uuid::Uuid;

type Result<T> = std::result::Result<T, ManagerError>;

fn invalid(message: impl Into<String>) -> ManagerError {
    ManagerError::Invalid(message.into())
}

/// As pastas, a partir de `<dados>`, em que ficam as telas de um app.
fn parts<'a>(source: &'a str, app: &'a str) -> [&'a str; 4] {
    ["apps", "screens", source, app]
}

/// Abre (e cria, se `create`) as pastas sem seguir link.
fn open_dir(data_dir: &Path, sub: &[&str], create: bool) -> std::io::Result<Dir> {
    if create {
        std::fs::create_dir_all(data_dir)?;
    }
    let mut folder = Dir::open(data_dir)?;
    let mut path = data_dir.to_path_buf();
    for part in sub {
        path.push(part);
        if create {
            match std::fs::symlink_metadata(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => std::fs::create_dir(&path)?,
                Err(e) => return Err(e),
                Ok(_) => {}
            }
        }
        folder = folder.open_dir(OsStr::new(part))?;
    }
    Ok(folder)
}

/// O caminho do arquivo da tela.
pub(crate) fn path_of(data_dir: &Path, source: &str, app: &str, id: &str) -> PathBuf {
    parts(source, app).iter().fold(data_dir.to_path_buf(), |dir, part| dir.join(part)).join(format!("{id}.yaml"))
}

/// Grava a tela (arquivo novo; um que já exista é trocado só se for arquivo comum) e devolve o caminho.
pub(crate) fn write(data_dir: &Path, source: &str, app: &str, id: &str, bytes: &[u8]) -> Result<PathBuf> {
    let file = format!("{id}.yaml");
    let refuse = |e: std::io::Error| invalid(format!("não deu para gravar a tela {id}: {e}"));
    let folder = open_dir(data_dir, &parts(source, app), true).map_err(refuse)?;
    let tmp = format!(".{file}.{}.tmp", Uuid::new_v4());
    let mut out = folder.create_new(OsStr::new(&tmp)).map_err(refuse)?;
    let written = out.write_all(bytes).and_then(|()| out.sync_all());
    drop(out);
    if let Err(e) = written {
        let _ = folder.remove_file(OsStr::new(&tmp));
        return Err(refuse(e));
    }
    // Uma tela que ficou de uma instalação anterior (editada e mantida na remoção) é trocada pela nova.
    if folder.kind(OsStr::new(&file)).is_ok() {
        let _ = folder.remove_file(OsStr::new(&file));
    }
    if let Err(e) = folder.rename(OsStr::new(&tmp), OsStr::new(&file)) {
        let _ = folder.remove_file(OsStr::new(&tmp));
        return Err(refuse(e));
    }
    Ok(path_of(data_dir, source, app, id))
}

/// O conteúdo da tela, sem seguir link; `None` se não existe ou não é arquivo comum.
pub(crate) fn read(data_dir: &Path, source: &str, app: &str, id: &str) -> std::io::Result<Option<Vec<u8>>> {
    let folder = match open_dir(data_dir, &parts(source, app), false) {
        Ok(folder) => folder,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let Some(mut handle) = folder.open_regular(OsStr::new(&format!("{id}.yaml")))? else { return Ok(None) };
    let mut bytes = Vec::new();
    Read::take(&mut handle, av_core::apps::screen::MAX_SCREEN_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    Ok(Some(bytes))
}

/// As regras de um app instalado: os hosts guardados e os itens que ele criou.
fn rules_of(record: &InstalledApp) -> ScreenRules {
    ScreenRules {
        hosts: record.hosts.clone(),
        items: record.created.iter().filter(|c| c.kind != CreatedKind::Screen).map(|c| c.item.clone()).collect(),
    }
}

/// Lê e confere uma tela de um app instalado.
fn load(data_dir: &Path, record: &InstalledApp, id: &str) -> std::result::Result<ScreenDoc, String> {
    let bytes = read(data_dir, &record.source, &record.app, id)
        .map_err(|e| format!("não deu para ler a tela: {e}"))?
        .ok_or_else(|| "o arquivo da tela não existe mais".to_owned())?;
    let text = String::from_utf8(bytes).map_err(|_| "a tela não é texto UTF-8".to_owned())?;
    match parse_screen(&text, &rules_of(record)) {
        Ok((doc, _)) if doc.id == id => Ok(doc),
        Ok((doc, _)) => Err(format!("o id da tela ({}) não é o do item ({id})", doc.id)),
        Err(ds) => Err(ds.iter().take(3).map(ToString::to_string).collect::<Vec<_>>().join("; ")),
    }
}

/// Uma tela na lista de «Telas de apps».
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ScreenEntry {
    pub installed: Uuid,
    pub source: String,
    pub app: String,
    pub app_name: String,
    pub version: String,
    pub trust: TrustLevel,
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub order: i64,
    /// Por que a tela não abre (arquivo sumido, tela que não passa na leitura).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn entries_of(data_dir: &Path, record: &InstalledApp) -> Vec<ScreenEntry> {
    let mut out: Vec<ScreenEntry> = record
        .created
        .iter()
        .filter(|c| c.kind == CreatedKind::Screen)
        .map(|c| {
            let id = c.item.strip_prefix("screen/").unwrap_or(&c.item).to_owned();
            let base = ScreenEntry {
                installed: record.id,
                source: record.source.clone(),
                app: record.app.clone(),
                app_name: record.name.clone(),
                version: record.version.clone(),
                trust: record.trust,
                id: id.clone(),
                title: c.label.clone(),
                summary: None,
                order: 0,
                error: None,
            };
            match load(data_dir, record, &id) {
                Ok(doc) => ScreenEntry { title: doc.title, summary: doc.summary, order: doc.order, ..base },
                Err(why) => ScreenEntry { error: Some(why), ..base },
            }
        })
        .collect();
    out.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.title.cmp(&b.title)));
    out
}

/// As telas de todos os apps instalados.
pub(crate) fn list(manager: &Manager, data_dir: &Path) -> Result<Vec<ScreenEntry>> {
    Ok(manager.installed_apps()?.iter().flat_map(|record| entries_of(data_dir, record)).collect())
}

/// Um item criado pelo app, como a tela o vê.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ScreenItem {
    pub item: String,
    pub kind: CreatedKind,
    pub label: String,
    /// Como achar o objeto: o id do preset ou do modelo, o nome da skill ou da conexão, o nome do workflow.
    pub target: String,
}

/// O que a tela pode citar além do próprio `data`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ScreenContext {
    pub app: serde_json::Value,
    pub config: serde_json::Value,
    pub items: Vec<ScreenItem>,
}

/// Uma tela aberta: a tela conferida, as outras telas do app, os hosts que os links podem abrir e os dados.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ScreenView {
    pub entry: ScreenEntry,
    pub screen: ScreenDoc,
    pub screens: Vec<ScreenEntry>,
    pub hosts: Vec<String>,
    pub context: ScreenContext,
}

/// Abre a tela `id` do app `source/app`. Tela que não passa na leitura é `400` com o motivo.
pub(crate) fn view(manager: &Manager, data_dir: &Path, source: &str, app: &str, id: &str) -> Result<ScreenView> {
    let record = manager
        .installed_app_by_name(source, app)?
        .ok_or_else(|| ManagerError::StoreNotFound(format!("app instalado {source}/{app}")))?;
    let screens = entries_of(data_dir, &record);
    let entry = screens
        .iter()
        .find(|e| e.id == id)
        .cloned()
        .ok_or_else(|| ManagerError::StoreNotFound(format!("tela {id} de {source}/{app}")))?;
    let screen = load(data_dir, &record, id).map_err(|why| invalid(format!("a tela {id} não abre: {why}")))?;
    let items = record
        .created
        .iter()
        .filter(|c| c.kind != CreatedKind::Screen)
        .map(|c| {
            // O workflow é guardado pelo caminho do arquivo; a tela só precisa do nome.
            let target = if c.kind == CreatedKind::Workflow {
                Path::new(&c.target).file_stem().and_then(OsStr::to_str).unwrap_or_default().to_owned()
            } else {
                c.target.clone()
            };
            ScreenItem { item: c.item.clone(), kind: c.kind, label: c.label.clone(), target }
        })
        .collect();
    let context = ScreenContext {
        app: serde_json::json!({
            "id": record.app,
            "name": record.name,
            "version": record.version,
            "source": record.source,
            "trust": record.trust,
            "installed_at": record.installed_at,
        }),
        config: serde_json::to_value(&record.config).unwrap_or_default(),
        items,
    };
    Ok(ScreenView { entry, screen, screens, hosts: record.hosts.clone(), context })
}
