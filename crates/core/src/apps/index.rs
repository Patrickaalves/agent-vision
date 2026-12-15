//! O `index.yaml` de uma fonte de apps (contrato 1): a loja, os apps e, por versão, o manifesto e os arquivos, cada um
//! com o SHA-256 (obrigatório) e o tamanho (opcional, conferido antes de baixar quando vem).
//!
//! ```yaml
//! contract: 1
//! store: { id: plataforma, name: Squad Plataforma }
//! apps:
//!   gh:
//!     summary: GitHub CLI com skills e workflows
//!     latest: 1.2.0
//!     versions:
//!       - version: 1.2.0
//!         manifest: apps/gh/1.2.0/app.yaml
//!         sha256: 3f9a...
//!         files:
//!           - { path: apps/gh/1.2.0/skills/gh-pr/SKILL.md, sha256: 9c1d..., size: 2380 }
//! ```
//!
//! Caminhos são relativos à base da fonte ([`super::safe_path`]). Contrato maior que o suportado é recusado com
//! «atualize o agent-vision»; campo desconhecido é erro, menos os `x-...`, que são livres.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use super::{
    INDEX_LIMITS, MAX_APP_BYTES, MAX_APP_FILES, MAX_FILE_BYTES, MAX_INDEX_BYTES, MAX_MANIFEST_BYTES, SemVer, VersionReq,
    normalize_sha256, parent_dir, safe_path, valid_app_id, valid_store_id,
};
use crate::workflows::parse::{Item, Node, Parser, Shape, join, pos, read_tree};
use crate::workflows::{Diagnostic, Pos, Rule};

/// O contrato que esta versão lê.
pub const CONTRACT: i64 = 1;
/// Apps num índice.
pub const MAX_APPS: usize = 5_000;
/// Versões de um app no índice.
pub const MAX_VERSIONS: usize = 200;

pub(super) const FILE_TOO_BIG: Rule = Rule::error("file_too_big", "Divida o conteúdo ou tire o que não é usado.");
pub(super) const EMPTY_FILE: Rule = Rule::error("empty_file", "Escreva o conteúdo do arquivo.");
const UNSUPPORTED_CONTRACT: Rule = Rule::error("unsupported_contract", "Atualize o agent-vision ou use `contract: 1`.");
pub(super) const INVALID_ID: Rule =
    Rule::error("invalid_id", "Use minúsculas, dígitos e hífen, começando por letra ou dígito.");
pub(super) const INVALID_VERSION: Rule = Rule::error("invalid_version", "Use uma versão SemVer, como `1.2.0`.");
pub(super) const INVALID_RANGE: Rule = Rule::error("invalid_range", "Use uma faixa como `^1.2`, `~1.2.3` ou `>=1.0 <2.0`.");
pub(super) const UNSAFE_PATH: Rule =
    Rule::error("unsafe_path", "Use um caminho relativo com `/`, sem `..`, sem `\\` e sem começar por `/`.");
const INVALID_HASH: Rule = Rule::error("invalid_hash", "Use o SHA-256 do arquivo, com 64 caracteres hexadecimais minúsculos.");
const DUPLICATE_VERSION: Rule = Rule::error("duplicate_version", "Deixe cada versão uma vez só.");
const DUPLICATE_PATH: Rule = Rule::error("duplicate_path", "Liste cada arquivo uma vez só.");
pub(super) const TOO_MANY: Rule = Rule::error("too_many", "Diminua a lista.");
pub(super) const INVALID_NUMBER: Rule = Rule::error("invalid_number", "Use um número inteiro maior ou igual a zero.");
const TOO_LARGE: Rule = Rule::error("too_large", "Diminua o arquivo ou divida o app.");
const LATEST_MISSING: Rule = Rule::warning("latest_missing", "Aponte `latest` para uma das versões listadas.");
const NO_VERSIONS: Rule = Rule::error("no_versions", "Liste ao menos uma versão do app.");

const TOP_FIELDS: &[&str] = &["contract", "store", "generated", "generator", "apps"];
const STORE_FIELDS: &[&str] = &["id", "name", "description", "owner", "contact", "homepage", "icon"];
const APP_FIELDS: &[&str] = &["summary", "tags", "types", "latest", "provides", "platforms", "versions"];
const VERSION_FIELDS: &[&str] = &["version", "manifest", "sha256", "size", "released", "files", "deprecated"];
const FILE_FIELDS: &[&str] = &["path", "sha256", "size"];

/// O índice de uma fonte.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct StoreIndex {
    pub contract: u32,
    pub store: StoreInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub generated: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub generator: Option<String>,
    /// Os apps, pelo id.
    pub apps: BTreeMap<String, CatalogApp>,
}

/// A loja, como o índice a descreve.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct StoreInfo {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub contact: String,
    #[serde(default)]
    pub homepage: String,
    /// Caminho relativo à base.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub icon: Option<String>,
}

/// Um app no índice, com as versões publicadas.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct CatalogApp {
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Os tipos de item, para o filtro sem baixar o manifesto.
    #[serde(default)]
    pub types: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub latest: Option<String>,
    #[serde(default)]
    pub provides: Vec<String>,
    #[serde(default)]
    pub platforms: Vec<String>,
    pub versions: Vec<IndexVersion>,
}

/// Uma versão publicada: o manifesto e os arquivos, com o hash de cada um.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct IndexVersion {
    pub version: String,
    /// O `app.yaml`, relativo à base; a pasta dele é a base dos caminhos do manifesto.
    pub manifest: String,
    /// SHA-256 do manifesto, em 64 hex.
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub released: Option<String>,
    #[serde(default)]
    pub files: Vec<IndexFile>,
    /// O motivo, quando a versão não deve mais ser instalada.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deprecated: Option<String>,
}

/// Um arquivo de uma versão.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct IndexFile {
    /// Relativo à base da fonte.
    pub path: String,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size: Option<u64>,
}

impl StoreIndex {
    /// A versão exata de um app.
    pub fn version(&self, app: &str, version: &str) -> Option<&IndexVersion> {
        let wanted = SemVer::parse(version)?;
        self.apps.get(app)?.versions.iter().find(|v| SemVer::parse(&v.version).is_some_and(|v| v == wanted))
    }

    /// A versão mais nova do app que cabe na faixa, fora as marcadas como `deprecated`.
    pub fn resolve(&self, app: &str, req: &VersionReq) -> Option<&IndexVersion> {
        self.apps
            .get(app)?
            .versions
            .iter()
            .filter(|v| v.deprecated.is_none())
            .filter_map(|v| SemVer::parse(&v.version).map(|parsed| (parsed, v)))
            .filter(|(parsed, _)| req.matches(parsed))
            .max_by(|a, b| a.0.cmp(&b.0))
            .map(|(_, v)| v)
    }
}

impl IndexVersion {
    /// A pasta do manifesto, base dos caminhos dos itens.
    pub fn dir(&self) -> &str {
        parent_dir(&self.manifest)
    }

    /// O arquivo do índice nesse caminho (relativo à base).
    pub fn file(&self, path: &str) -> Option<&IndexFile> {
        self.files.iter().find(|f| f.path == path)
    }

    /// Os arquivos dentro da pasta `dir` (relativa à base).
    pub fn files_under<'a>(&'a self, dir: &'a str) -> impl Iterator<Item = &'a IndexFile> + 'a {
        self.files.iter().filter(move |f| f.path.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/')))
    }
}

/// Lê o índice. `Ok` traz o índice e os avisos; `Err`, todos os problemas, com ao menos um erro.
pub fn parse_index(src: &str) -> Result<(StoreIndex, Vec<Diagnostic>), Vec<Diagnostic>> {
    if src.len() > MAX_INDEX_BYTES {
        let message = format!("índice grande demais ({} bytes; o limite é {} MiB)", src.len(), MAX_INDEX_BYTES >> 20);
        return Err(vec![FILE_TOO_BIG.at(Pos::NONE, "", message)]);
    }
    let src = src.strip_prefix('\u{feff}').unwrap_or(src);
    let root = read_tree(src, INDEX_LIMITS).map_err(|d| vec![d])?;
    let mut p = Parser::default();
    let index = read_index(&mut p, &root);
    finish(p, index)
}

/// O resultado da leitura: erro se algum diagnóstico for erro, senão o valor com os avisos.
pub(super) fn finish<T>(mut p: Parser, value: T) -> Result<(T, Vec<Diagnostic>), Vec<Diagnostic>> {
    crate::workflows::sort(&mut p.ds);
    if crate::workflows::has_errors(&p.ds) { Err(p.ds) } else { Ok((value, p.ds)) }
}

fn shape(accepted: &'static [&'static str]) -> Shape<'static> {
    Shape { accepted, unsupported: &[], foreign: None, extensions: true }
}

fn read_index(p: &mut Parser, root: &Item) -> StoreIndex {
    let mut index = StoreIndex::default();
    if matches!(root.value, Node::Null) {
        p.err(EMPTY_FILE, Pos::NONE, "", "o índice está vazio");
        return index;
    }
    let Some(f) = p.fields(root, "", &shape(TOP_FIELDS)) else { return index };
    p.require(&f, "", &["contract", "store", "apps"]);
    if let Some(v) = f.get("contract")
        && let Some(n) = p.integer(v, "contract")
    {
        if n == CONTRACT {
            index.contract = 1;
        } else if n > CONTRACT {
            p.err(UNSUPPORTED_CONTRACT, pos(v), "contract", format!("o contrato {n} é mais novo que o deste agent-vision; atualize-o"));
        } else {
            p.err(UNSUPPORTED_CONTRACT, pos(v), "contract", format!("contrato {n} desconhecido (use 1)"));
        }
    }
    if let Some(v) = f.get("store") {
        index.store = read_store(p, v);
    }
    index.generated = p.field_text(&f, "", "generated");
    index.generator = p.field_text(&f, "", "generator");
    if let Some(v) = f.get("apps") {
        index.apps = read_apps(p, v);
    }
    index
}

fn read_store(p: &mut Parser, item: &Item) -> StoreInfo {
    let mut store = StoreInfo::default();
    let Some(f) = p.fields(item, "store", &shape(STORE_FIELDS)) else { return store };
    p.require(&f, "store", &["id"]);
    if let Some(v) = f.get("id")
        && let Some(id) = p.text(v, "store.id")
    {
        if !valid_store_id(&id) {
            p.err(INVALID_ID, pos(v), "store.id", format!("id de loja inválido `{id}` (de 2 a 32 caracteres)"));
        }
        store.id = id;
    }
    let text = |p: &mut Parser, key| p.field_text(&f, "store", key).unwrap_or_default();
    store.name = text(p, "name");
    store.description = text(p, "description");
    store.owner = text(p, "owner");
    store.contact = text(p, "contact");
    store.homepage = text(p, "homepage");
    if let Some(v) = f.get("icon") {
        store.icon = rel_path(p, v, "store.icon");
    }
    store
}

fn read_apps(p: &mut Parser, item: &Item) -> BTreeMap<String, CatalogApp> {
    let mut apps = BTreeMap::new();
    let Node::Map(entries) = &item.value else {
        p.err(super::manifest::NOT_A_MAP, pos(item), "apps", "precisa ser um mapa de apps pelo id");
        return apps;
    };
    if entries.len() > MAX_APPS {
        p.err(TOO_MANY, pos(item), "apps", format!("apps demais ({}; o limite é {MAX_APPS})", entries.len()));
        return apps;
    }
    for (key, value) in entries {
        let id = key.value.as_str();
        if id.starts_with("x-") {
            continue;
        }
        let path = join("apps", id);
        if !valid_app_id(id) {
            let at = crate::workflows::parse::pos_of(&key.referenced);
            p.err(INVALID_ID, at, &path, format!("id de app inválido `{id}` (de 2 a 48 caracteres)"));
            continue;
        }
        if apps.contains_key(id) {
            let at = crate::workflows::parse::pos_of(&key.referenced);
            p.err(crate::apps::manifest::DUPLICATE_ITEM, at, &path, format!("app `{id}` repetido"));
            continue;
        }
        if let Some(app) = read_app(p, value, &path) {
            apps.insert(id.to_owned(), app);
        }
    }
    apps
}

fn read_app(p: &mut Parser, item: &Item, path: &str) -> Option<CatalogApp> {
    let f = p.fields(item, path, &shape(APP_FIELDS))?;
    p.require(&f, path, &["versions"]);
    let mut app = CatalogApp {
        summary: p.field_text(&f, path, "summary").unwrap_or_default(),
        ..CatalogApp::default()
    };
    for (key, list) in [("tags", &mut app.tags), ("types", &mut app.types), ("provides", &mut app.provides), ("platforms", &mut app.platforms)] {
        if let Some(v) = f.get(key) {
            *list = p.text_list(v, &join(path, key)).unwrap_or_default();
        }
    }
    if let Some(v) = f.get("latest") {
        app.latest = semver(p, v, &join(path, "latest"));
    }
    if let Some(v) = f.get("versions") {
        let at = join(path, "versions");
        if let Node::List(items) = &v.value
            && items.len() > MAX_VERSIONS
        {
            p.err(TOO_MANY, pos(v), &at, format!("versões demais ({}; o limite é {MAX_VERSIONS})", items.len()));
            return Some(app);
        }
        app.versions = p.list(v, &at, read_version);
        if matches!(&v.value, Node::List(items) if items.is_empty()) {
            p.err(NO_VERSIONS, pos(v), &at, "o app não tem nenhuma versão");
        }
        let mut seen = HashSet::new();
        for (i, version) in app.versions.iter().enumerate() {
            if let Some(parsed) = SemVer::parse(&version.version)
                && !seen.insert(parsed.to_string())
            {
                p.err(DUPLICATE_VERSION, Pos::NONE, &format!("{at}[{i}].version"), format!("a versão {} aparece duas vezes", version.version));
            }
        }
        if let Some(latest) = &app.latest
            && !app.versions.iter().any(|v| &v.version == latest)
        {
            let at = f.get("latest").map(pos).unwrap_or_default();
            p.err(LATEST_MISSING, at, &join(path, "latest"), format!("`latest` aponta para {latest}, que não está em `versions`"));
        }
    }
    Some(app)
}

fn read_version(p: &mut Parser, item: &Item, path: &str) -> Option<IndexVersion> {
    let f = p.fields(item, path, &shape(VERSION_FIELDS))?;
    p.require(&f, path, &["version", "manifest", "sha256"]);
    let mut version = IndexVersion::default();
    if let Some(v) = f.get("version") {
        version.version = semver(p, v, &join(path, "version")).unwrap_or_default();
    }
    if let Some(v) = f.get("manifest") {
        version.manifest = rel_path(p, v, &join(path, "manifest")).unwrap_or_default();
    }
    if let Some(v) = f.get("sha256") {
        version.sha256 = hash(p, v, &join(path, "sha256")).unwrap_or_default();
    }
    if let Some(v) = f.get("size") {
        version.size = size(p, v, &join(path, "size"), MAX_MANIFEST_BYTES as u64);
    }
    version.released = p.field_text(&f, path, "released");
    version.deprecated = p.field_text(&f, path, "deprecated");
    if let Some(v) = f.get("files") {
        let at = join(path, "files");
        if let Node::List(items) = &v.value
            && items.len() > MAX_APP_FILES
        {
            p.err(TOO_MANY, pos(v), &at, format!("arquivos demais ({}; o limite é {MAX_APP_FILES})", items.len()));
            return Some(version);
        }
        version.files = p.list(v, &at, read_file);
        let mut seen = HashSet::new();
        let mut total: u64 = 0;
        for (i, file) in version.files.iter().enumerate() {
            if !seen.insert(file.path.as_str()) || file.path == version.manifest {
                p.err(DUPLICATE_PATH, Pos::NONE, &format!("{at}[{i}].path"), format!("o arquivo {} aparece duas vezes", file.path));
            }
            total = total.saturating_add(file.size.unwrap_or(0));
        }
        if total > MAX_APP_BYTES {
            p.err(TOO_LARGE, pos(v), &at, format!("os arquivos somam {total} bytes; o limite é {} MiB", MAX_APP_BYTES >> 20));
        }
    }
    Some(version)
}

fn read_file(p: &mut Parser, item: &Item, path: &str) -> Option<IndexFile> {
    let f = p.fields(item, path, &shape(FILE_FIELDS))?;
    p.require(&f, path, &["path", "sha256"]);
    let mut file = IndexFile::default();
    if let Some(v) = f.get("path") {
        file.path = rel_path(p, v, &join(path, "path")).unwrap_or_default();
    }
    if let Some(v) = f.get("sha256") {
        file.sha256 = hash(p, v, &join(path, "sha256")).unwrap_or_default();
    }
    if let Some(v) = f.get("size") {
        file.size = size(p, v, &join(path, "size"), MAX_FILE_BYTES);
    }
    Some(file)
}

/// Um caminho relativo seguro ([`safe_path`]).
pub(super) fn rel_path(p: &mut Parser, item: &Item, path: &str) -> Option<String> {
    let text = p.text(item, path)?;
    match safe_path(&text) {
        Ok(()) => Some(text),
        Err(why) => {
            p.err(UNSAFE_PATH, pos(item), path, format!("caminho recusado `{text}`: {why}"));
            None
        }
    }
}

/// Uma versão SemVer completa.
pub(super) fn semver(p: &mut Parser, item: &Item, path: &str) -> Option<String> {
    let text = p.text(item, path)?;
    if SemVer::parse(&text).is_some() {
        Some(text)
    } else {
        p.err(INVALID_VERSION, pos(item), path, format!("`{text}` não é uma versão SemVer (como 1.2.0)"));
        None
    }
}

/// Uma faixa de versões ([`VersionReq`]).
pub(super) fn range(p: &mut Parser, item: &Item, path: &str) -> Option<String> {
    let text = p.text(item, path)?;
    if VersionReq::parse(&text).is_some() {
        Some(text)
    } else {
        p.err(INVALID_RANGE, pos(item), path, format!("`{text}` não é uma faixa de versões"));
        None
    }
}

fn hash(p: &mut Parser, item: &Item, path: &str) -> Option<String> {
    let text = p.text(item, path)?;
    let hex = normalize_sha256(&text);
    if hex.is_none() {
        p.err(INVALID_HASH, pos(item), path, format!("`{text}` não é um SHA-256 (64 hex minúsculos)"));
    }
    hex
}

fn size(p: &mut Parser, item: &Item, path: &str, max: u64) -> Option<u64> {
    let n = p.integer(item, path)?;
    let Ok(n) = u64::try_from(n) else {
        p.err(INVALID_NUMBER, pos(item), path, format!("`{n}` não é um tamanho válido"));
        return None;
    };
    if n > max {
        p.err(TOO_LARGE, pos(item), path, format!("{n} bytes passam do limite de {max} bytes"));
    }
    Some(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(c: char) -> String {
        c.to_string().repeat(64)
    }

    fn valido() -> String {
        format!(
            "contract: 1
store:
  id: plataforma
  name: Squad Plataforma
  x-interno: livre
generated: 2026-11-03T14:00:00Z
apps:
  gh:
    summary: GitHub CLI
    tags: [git, github]
    types: [skill, workflow]
    latest: 1.2.0
    versions:
      - version: 1.2.0
        manifest: apps/gh/1.2.0/app.yaml
        sha256: {a}
        size: 4210
        files:
          - {{ path: apps/gh/1.2.0/skills/gh-pr/SKILL.md, sha256: {b}, size: 2380 }}
      - version: 1.1.0
        manifest: apps/gh/1.1.0/app.yaml
        sha256: sha256:{c}
        deprecated: use a 1.2.0
",
            a = h('a'),
            b = h('b'),
            c = h('c')
        )
    }

    fn erros(src: &str) -> Vec<Diagnostic> {
        parse_index(src).expect_err("devia recusar")
    }

    #[test]
    fn indice_valido_passa() {
        let (index, warnings) = parse_index(&valido()).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(index.contract, 1);
        assert_eq!(index.store.id, "plataforma");
        let gh = &index.apps["gh"];
        assert_eq!(gh.versions.len(), 2);
        assert_eq!(gh.versions[1].sha256, h('c'), "o prefixo sha256: sai");
        let v = index.version("gh", "1.2.0").unwrap();
        assert_eq!(v.dir(), "apps/gh/1.2.0");
        assert_eq!(v.files_under("apps/gh/1.2.0/skills/gh-pr").count(), 1);
        assert_eq!(v.files_under("apps/gh/1.2.0/skills/gh").count(), 0, "prefixo não é pasta");
        let any = VersionReq::parse("^1").unwrap();
        assert_eq!(index.resolve("gh", &any).unwrap().version, "1.2.0");
        let old = VersionReq::parse("~1.1").unwrap();
        assert!(index.resolve("gh", &old).is_none(), "versão marcada como deprecated não é escolhida");
    }

    #[test]
    fn contrato_novo_pede_atualizar() {
        let src = valido().replace("contract: 1", "contract: 2");
        let ds = erros(&src);
        assert_eq!(ds[0].code, "unsupported_contract");
        assert!(ds[0].message.contains("atualize"), "{}", ds[0].message);
    }

    #[test]
    fn hash_obrigatorio_e_no_formato() {
        let sem_hash = valido().replace(&format!("        sha256: {}\n", h('a')), "");
        let ds = erros(&sem_hash);
        assert!(ds.iter().any(|d| d.code == "missing_field" && d.message.contains("sha256")), "{ds:?}");

        let ruim = valido().replace(&h('b'), "abc");
        assert_eq!(erros(&ruim)[0].code, "invalid_hash");
    }

    #[test]
    fn caminho_com_ponto_ponto_ou_absoluto_e_recusado() {
        for ruim in ["../fora/app.yaml", "/etc/app.yaml", "apps/../../x.yaml", "C:/x.yaml"] {
            let src = valido().replace("manifest: apps/gh/1.2.0/app.yaml", &format!("manifest: \"{ruim}\""));
            let d = &erros(&src)[0];
            assert_eq!(d.code, "unsafe_path", "{ruim}");
            assert_eq!(d.path, "apps.gh.versions[0].manifest");
            assert!(d.line > 0);
        }
    }

    #[test]
    fn versao_invalida_repetida_e_campo_desconhecido() {
        let ds = erros(&valido().replace("- version: 1.1.0", "- version: \"1.1\""));
        assert_eq!(ds[0].code, "invalid_version");
        let ds = erros(&valido().replace("- version: 1.1.0", "- version: 1.2.0"));
        assert!(ds.iter().any(|d| d.code == "duplicate_version"), "{ds:?}");
        let ds = erros(&valido().replace("    summary: GitHub CLI", "    sumary: GitHub CLI"));
        assert_eq!(ds[0].code, "unknown_field");
        assert!(ds[0].message.contains("`summary`"), "{}", ds[0].message);
        let ds = erros(&valido().replace("  gh:\n", "  GH:\n"));
        assert_eq!(ds[0].code, "invalid_id");
    }

    #[test]
    fn latest_fora_da_lista_e_aviso() {
        let (_, warnings) = parse_index(&valido().replace("latest: 1.2.0", "latest: 1.3.0")).unwrap();
        assert_eq!(warnings[0].code, "latest_missing");
    }
}
