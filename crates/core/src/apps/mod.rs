//! Loja de apps (ADR 0043): pacotes declarativos, sem código executável, cujos itens viram o que o agent-vision já
//! tem (skill, preset, conexão, modelo de tarefa, workflow, guia de ferramenta).
//!
//! - [`index`]: o `index.yaml` de uma fonte (contrato 1): a loja, os apps, as versões e o SHA-256 de cada arquivo.
//! - [`manifest`]: o `app.yaml` (`agents-hub/app@1`), com o mapeamento de cada tipo de item.
//! - [`installed`]: o plano que a pessoa confirma ([`installed::AppPlan`], com o `plan_hash`) e o registro do que
//!   ficou instalado (`installed_apps`, em `store/apps.rs`).
//! - Aqui: as fontes ([`AppSource`]), as regras de id, caminho e hash, e a SemVer ([`SemVer`], [`VersionReq`]).
//!
//! # Regras
//!
//! - **O core não tem rede** (ADR 0005): ler o índice e os arquivos de uma fonte é do daemon (`apps/fetch.rs`); aqui
//!   só se confere o texto e se monta o que vai ao banco e ao app.
//! - **Tudo o que vem da fonte é não confiável.** O YAML passa pela leitura estrita dos workflows (tetos de tamanho,
//!   profundidade e valores; sem âncora, alias, tag nem mesclagem). Caminho só relativo, com `/`, sem `..`, sem `\`,
//!   sem `:` e sem segmento vazio ([`safe_path`]); quem grava ainda confina o destino à pasta.
//! - **Nada é ignorado em silêncio**, como nos workflows: campo desconhecido é erro com a sugestão do nome mais
//!   parecido, e item de tipo fora da v1 (`screen`, `connector`, `adapter`) é recusado com o motivo. Só os campos
//!   `x-...` são livres e ficam de fora sem aviso.
//! - **SHA-256 por arquivo é obrigatório** no índice: o do manifesto e o de cada arquivo da versão.
//! - **Segredo nunca entra** no manifesto, no plano, no banco ou na resposta: só o nome (`secrets`), e a fonte se
//!   autentica pelo nome no cofre ([`SourceAuth::vault`]).
//! - Os códigos dos diagnósticos são estáveis, como os dos workflows ([`crate::workflows::Rule`]).

pub mod index;
pub mod installed;
pub mod manifest;

use std::cmp::Ordering;
use std::path::PathBuf;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub use crate::workflows::{Diagnostic, Severity, has_errors};
use crate::workflows::parse::TreeLimits;

/// Maior `index.yaml` aceito.
pub const MAX_INDEX_BYTES: usize = 4 * 1024 * 1024;
/// Maior `app.yaml` aceito.
pub const MAX_MANIFEST_BYTES: usize = 256 * 1024;
/// Maior arquivo de um app (os itens são texto).
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// Soma dos arquivos de uma versão de app.
pub const MAX_APP_BYTES: u64 = 20 * 1024 * 1024;
/// Arquivos de uma versão de app.
pub const MAX_APP_FILES: usize = 1000;
/// Caracteres de um caminho relativo.
pub const MAX_PATH_CHARS: usize = 512;

/// Os tetos da leitura do YAML do índice e do manifesto.
pub(crate) const INDEX_LIMITS: TreeLimits = TreeLimits { bytes: MAX_INDEX_BYTES, depth: 16, nodes: 400_000 };
pub(crate) const MANIFEST_LIMITS: TreeLimits = TreeLimits { bytes: MAX_MANIFEST_BYTES, depth: 16, nodes: 20_000 };

/// `^[a-z0-9][a-z0-9-]{1,47}$`: o id de um app, único na loja.
pub fn valid_app_id(id: &str) -> bool {
    word(id, 2, 48, b"-")
}

/// `^[a-z0-9][a-z0-9-]{1,31}$`: o id da loja no índice e o nome de uma fonte.
pub fn valid_store_id(id: &str) -> bool {
    word(id, 2, 32, b"-")
}

/// `^[a-z0-9][a-z0-9_-]{0,63}$`: o id de um item do manifesto.
pub fn valid_item_id(id: &str) -> bool {
    word(id, 1, 64, b"_-")
}

/// Minúsculas e dígitos, começando por um deles, com os `extra` no meio, de `min` a `max` bytes.
fn word(id: &str, min: usize, max: usize, extra: &[u8]) -> bool {
    let b = id.as_bytes();
    (min..=max).contains(&b.len())
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || extra.contains(c))
}

/// Nome de um segredo do cofre: `^[A-Za-z][A-Za-z0-9_-]{0,63}$`, ou escopado, `<fonte>/<app>/<nome>`.
// PENDENTE: cofre — com a frente do cofre na base, trocar por `crate::connections::valid_vault_name` (mesma regra).
pub fn valid_vault_name(name: &str) -> bool {
    let part = |s: &str| {
        let b = s.as_bytes();
        (1..=64).contains(&b.len()) && b[0].is_ascii_alphabetic() && b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    };
    let parts: Vec<&str> = name.split('/').collect();
    match parts.as_slice() {
        [only] => part(only),
        [source, app, secret] => part(source) && part(app) && part(secret),
        _ => false,
    }
}

/// Confere um caminho relativo vindo da fonte: com `/`, sem `..`, `.` sozinho, `\`, `:`, segmento vazio, começo em
/// `/`, controles ou mais de [`MAX_PATH_CHARS`] caracteres. O erro diz o motivo.
pub fn safe_path(path: &str) -> Result<(), &'static str> {
    if path.is_empty() {
        return Err("o caminho está vazio");
    }
    if path.chars().count() > MAX_PATH_CHARS {
        return Err("o caminho é longo demais");
    }
    if path.starts_with('/') || path.starts_with('~') {
        return Err("o caminho precisa ser relativo, sem `/` ou `~` no começo");
    }
    if path.contains('\\') || path.contains(':') {
        return Err("o caminho não pode ter `\\` nem `:` (use `/` e caminho relativo)");
    }
    if path.chars().any(char::is_control) {
        return Err("o caminho tem caracteres de controle");
    }
    for part in path.split('/') {
        match part {
            "" => return Err("o caminho tem um segmento vazio (`//` ou `/` no fim)"),
            "." | ".." => return Err("o caminho não pode ter `.` nem `..`"),
            _ => {}
        }
    }
    Ok(())
}

/// Junta um caminho relativo à pasta `dir` (também relativa, com `/`): `apps/gh/1.0.0` + `skills/a` vira
/// `apps/gh/1.0.0/skills/a`. Pasta vazia devolve o caminho.
pub fn join_path(dir: &str, path: &str) -> String {
    if dir.is_empty() { path.to_owned() } else { format!("{dir}/{path}") }
}

/// A pasta de um caminho relativo (`apps/gh/1.0.0/app.yaml` → `apps/gh/1.0.0`); vazia na raiz.
pub fn parent_dir(path: &str) -> &str {
    path.rfind('/').map_or("", |at| &path[..at])
}

/// O SHA-256 dos bytes, em 64 hex minúsculos (o formato do índice).
pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// O hash do índice normalizado: 64 hex minúsculos, com ou sem o prefixo `sha256:`. `None` se não for um.
pub fn normalize_sha256(text: &str) -> Option<String> {
    let hex = text.strip_prefix("sha256:").unwrap_or(text);
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))).then(|| hex.to_owned())
}

// ------------------------------------------------------------------------------------------------- fontes

/// Nome reservado ao catálogo oficial embutido no build (LO-6): nenhuma fonte cadastrada pode usá-lo.
pub const OFFICIAL_SOURCE: &str = "official";
/// Quantas fontes o daemon guarda.
pub const MAX_SOURCES: usize = 32;

/// O nível de confiança de uma fonte, mostrado no app. Fonte nova entra como `community`; só o token mestre muda.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum TrustLevel {
    #[default]
    Community,
    Trusted,
    Official,
}

/// Como a fonte se autentica: um cabeçalho com o segredo do cofre, pelo nome. O valor nunca fica aqui.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct SourceAuth {
    /// O cabeçalho (`Authorization`, `PRIVATE-TOKEN`, `X-JFrog-Art-Api`).
    pub header: String,
    /// O esquema antes do segredo (`Bearer`); sem ele, o cabeçalho leva só o segredo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scheme: Option<String>,
    /// O nome do segredo no cofre ([`valid_vault_name`]).
    pub vault: String,
}

/// Uma fonte de apps cadastrada (em `settings`, chave `app_sources`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct AppSource {
    /// O apelido: o nome completo de um app é `<apelido>/<app>`.
    pub name: String,
    /// A base `https://...` (com `/` no fim) ou uma pasta local ou de rede (caminho absoluto).
    pub location: String,
    pub trust: TrustLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub auth: Option<SourceAuth>,
    pub added_at: DateTime<Utc>,
}

/// O que a pessoa informa ao adicionar uma fonte. Não tem nível: fonte nova é sempre `community`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct SourceInput {
    pub name: String,
    pub location: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub auth: Option<SourceAuth>,
}

/// Onde a fonte está.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SourceLocation {
    /// A base `https://` (ou `http://` só em host local, para teste), sempre com `/` no fim.
    Remote(String),
    /// Uma pasta local ou de rede.
    Folder(PathBuf),
}

/// Hosts em que `http://` é aceito (servidor de teste na própria máquina).
pub fn loopback_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "[::1]")
}

/// Onde está a fonte: URL `https://` (ou `http://` em host local), `file:///...` ou caminho absoluto. Quem cola o
/// endereço do próprio `index.yaml` fica com a pasta dele.
pub fn source_location(location: &str) -> Result<SourceLocation, String> {
    let location = location.trim();
    let base = location.strip_suffix("index.yaml").unwrap_or(location);
    if let Some(rest) = base.strip_prefix("https://").or_else(|| base.strip_prefix("http://")) {
        let https = base.starts_with("https://");
        let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
        if authority.is_empty() || authority.contains('@') {
            return Err("endereço inválido: falta o host ou ele tem usuário e senha (use a autenticação pelo cofre)".into());
        }
        if base.contains(['?', '#']) || base.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("endereço inválido: sem espaço, `?` ou `#`".into());
        }
        let host = match authority.rfind(':') {
            Some(at) if !authority.ends_with(']') => &authority[..at],
            _ => authority,
        };
        if !https && !loopback_host(host) {
            return Err("fonte remota precisa de https (http só em localhost, para teste)".into());
        }
        let base = if base.ends_with('/') { base.to_owned() } else { format!("{base}/") };
        return Ok(SourceLocation::Remote(base));
    }
    if location.contains("://") && !location.starts_with("file:///") {
        return Err("use https://, file:/// ou o caminho de uma pasta".into());
    }
    let path = location.strip_prefix("file:///").map_or_else(|| PathBuf::from(location), |p| {
        // `file:///C:/x` no Windows; `file:///home/x` no Unix.
        if cfg!(windows) { PathBuf::from(p) } else { PathBuf::from(format!("/{p}")) }
    });
    let path = if path.file_name().is_some_and(|n| n == "index.yaml") { path.parent().map(PathBuf::from).unwrap_or(path) } else { path };
    if !path.is_absolute() {
        return Err("a pasta da fonte precisa de caminho absoluto".into());
    }
    Ok(SourceLocation::Folder(path))
}

/// Confere o pedido de nova fonte: apelido, lugar e autenticação. Devolve a fonte como fica guardada, `community`.
pub fn validate_source(input: SourceInput, now: DateTime<Utc>) -> Result<AppSource, String> {
    let name = input.name.trim().to_owned();
    if !valid_store_id(&name) {
        return Err(format!("apelido inválido: {name:?} (minúsculas, dígitos e -, de 2 a 32)"));
    }
    if name == OFFICIAL_SOURCE {
        return Err(format!("o apelido {OFFICIAL_SOURCE} é do catálogo oficial"));
    }
    let location = match source_location(&input.location)? {
        SourceLocation::Remote(url) => url,
        SourceLocation::Folder(path) => path.to_string_lossy().into_owned(),
    };
    let auth = match input.auth {
        None => None,
        Some(auth) => {
            if matches!(source_location(&location)?, SourceLocation::Folder(_)) {
                return Err("pasta local não usa autenticação: vale a do sistema".into());
            }
            Some(validate_auth(auth)?)
        }
    };
    Ok(AppSource { name, location, trust: TrustLevel::Community, auth, added_at: now })
}

/// Cabeçalhos que a autenticação de uma fonte não pode usar: são do próprio HTTP.
const RESERVED_HEADERS: &[&str] = &["host", "content-length", "content-type", "transfer-encoding", "connection", "cookie", "if-none-match"];

fn validate_auth(auth: SourceAuth) -> Result<SourceAuth, String> {
    let header = auth.header.trim().to_owned();
    let token = |s: &str, max: usize| !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !token(&header, 64) || RESERVED_HEADERS.contains(&header.to_ascii_lowercase().as_str()) {
        return Err(format!("cabeçalho de autenticação inválido: {header:?}"));
    }
    let scheme = auth.scheme.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    if scheme.as_deref().is_some_and(|s| !(s.len() <= 20 && s.bytes().all(|b| b.is_ascii_alphabetic()))) {
        return Err("esquema de autenticação inválido (só letras, como Bearer)".into());
    }
    let vault = auth.vault.trim().to_owned();
    if !valid_vault_name(&vault) {
        return Err(format!("{vault:?} não é nome de segredo do cofre"));
    }
    Ok(SourceAuth { header, scheme, vault })
}

// ------------------------------------------------------------------------------------------------- SemVer

/// Uma versão SemVer 2 (`1.2.3`, `1.2.3-beta.1+build`). A ordem segue a precedência da SemVer: o `build` não conta.
#[derive(Debug, Clone, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<String>,
    pub build: String,
}

impl SemVer {
    /// Lê a versão completa, sem `v` e sem zero à esquerda. `None` se não for SemVer.
    pub fn parse(text: &str) -> Option<Self> {
        let (rest, build) = match text.split_once('+') {
            Some((rest, build)) => (rest, ident_list(build, false)?.join(".")),
            None => (text, String::new()),
        };
        let (core, pre) = match rest.split_once('-') {
            Some((core, pre)) => (core, ident_list(pre, true)?),
            None => (rest, Vec::new()),
        };
        let mut nums = core.split('.');
        let (major, minor, patch) = (number(nums.next()?)?, number(nums.next()?)?, number(nums.next()?)?);
        if nums.next().is_some() {
            return None;
        }
        Some(Self { major, minor, patch, pre, build })
    }

    fn triple(&self) -> (u64, u64, u64) {
        (self.major, self.minor, self.patch)
    }
}

/// Um número sem zero à esquerda.
fn number(text: &str) -> Option<u64> {
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) || (text.len() > 1 && text.starts_with('0')) {
        return None;
    }
    text.parse().ok()
}

/// Identificadores separados por ponto (`beta.1`). No pré-lançamento, número não tem zero à esquerda.
fn ident_list(text: &str, pre: bool) -> Option<Vec<String>> {
    let parts: Vec<String> = text.split('.').map(str::to_owned).collect();
    let ok = parts.iter().all(|p| {
        !p.is_empty()
            && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && !(pre && p.len() > 1 && p.starts_with('0') && p.bytes().all(|b| b.is_ascii_digit()))
    });
    ok.then_some(parts)
}

impl PartialEq for SemVer {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        self.triple().cmp(&other.triple()).then_with(|| match (self.pre.is_empty(), other.pre.is_empty()) {
            (true, true) => Ordering::Equal,
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            (false, false) => {
                for (a, b) in self.pre.iter().zip(&other.pre) {
                    let order = match (a.parse::<u64>(), b.parse::<u64>()) {
                        (Ok(x), Ok(y)) => x.cmp(&y),
                        (Ok(_), Err(_)) => Ordering::Less,
                        (Err(_), Ok(_)) => Ordering::Greater,
                        (Err(_), Err(_)) => a.cmp(b),
                    };
                    if order != Ordering::Equal {
                        return order;
                    }
                }
                self.pre.len().cmp(&other.pre.len())
            }
        })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl std::fmt::Display for SemVer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)?;
        if !self.pre.is_empty() {
            write!(f, "-{}", self.pre.join("."))?;
        }
        if !self.build.is_empty() {
            write!(f, "+{}", self.build)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Op {
    Eq,
    Gt,
    Ge,
    Lt,
    Le,
}

/// Uma faixa de versões, como no npm e no Cargo: `^1.2`, `~1.2.3`, `>=1.0 <2.0` (ou com vírgula), `1.2.3` (exata),
/// `1.2` (qualquer 1.2.x), `*`. Versão de pré-lançamento só entra se a faixa citar uma do mesmo `x.y.z`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionReq {
    comparators: Vec<(Op, SemVer)>,
}

impl VersionReq {
    /// Qualquer versão (sem pré-lançamento).
    pub const ANY: VersionReq = VersionReq { comparators: Vec::new() };

    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        if text.is_empty() || text == "*" {
            return Some(Self::ANY);
        }
        let mut comparators = Vec::new();
        for token in text.split([',', ' ']).filter(|t| !t.is_empty()) {
            let (op, rest) = ["^", "~", ">=", "<=", ">", "<", "="]
                .iter()
                .find_map(|op| token.strip_prefix(op).map(|rest| (*op, rest)))
                .unwrap_or(("", token));
            let rest = rest.strip_prefix('v').unwrap_or(rest);
            let (version, parts) = partial(rest)?;
            let next = |level: usize| -> SemVer {
                let mut v = SemVer { pre: Vec::new(), build: String::new(), ..version.clone() };
                match level {
                    0 => (v.major, v.minor, v.patch) = (v.major + 1, 0, 0),
                    1 => (v.minor, v.patch) = (v.minor + 1, 0),
                    _ => v.patch += 1,
                }
                v
            };
            match (op, parts) {
                ("^", _) => {
                    let level = if version.major > 0 || parts == 1 {
                        0
                    } else if version.minor > 0 || parts == 2 {
                        1
                    } else {
                        2
                    };
                    comparators.push((Op::Ge, version.clone()));
                    comparators.push((Op::Lt, next(level)));
                }
                ("~", _) => {
                    comparators.push((Op::Ge, version.clone()));
                    comparators.push((Op::Lt, next(if parts == 1 { 0 } else { 1 })));
                }
                ("" | "=", 3) => comparators.push((Op::Eq, version)),
                ("" | "=", _) => {
                    comparators.push((Op::Ge, version.clone()));
                    comparators.push((Op::Lt, next(parts - 1)));
                }
                (">=", _) => comparators.push((Op::Ge, version)),
                (">", 3) => comparators.push((Op::Gt, version)),
                (">", _) => comparators.push((Op::Ge, next(parts - 1))),
                ("<", _) => comparators.push((Op::Lt, version)),
                ("<=", 3) => comparators.push((Op::Le, version)),
                ("<=", _) => comparators.push((Op::Lt, next(parts - 1))),
                _ => return None,
            }
        }
        Some(Self { comparators })
    }

    pub fn matches(&self, version: &SemVer) -> bool {
        let pre_ok = version.pre.is_empty()
            || self.comparators.iter().any(|(_, v)| !v.pre.is_empty() && v.triple() == version.triple());
        pre_ok
            && self.comparators.iter().all(|(op, v)| match op {
                Op::Eq => version == v,
                Op::Gt => version > v,
                Op::Ge => version >= v,
                Op::Lt => version < v,
                Op::Le => version <= v,
            })
    }
}

/// Uma versão possivelmente parcial (`1`, `1.2`, `1.2.3-rc.1`) e quantas partes ela tinha.
fn partial(text: &str) -> Option<(SemVer, usize)> {
    if let Some(full) = SemVer::parse(text) {
        return Some((full, 3));
    }
    let nums: Vec<&str> = text.split('.').collect();
    if nums.is_empty() || nums.len() > 2 {
        return None;
    }
    let major = number(nums[0])?;
    let minor = nums.get(1).map(|m| number(m)).unwrap_or(Some(0))?;
    Some((SemVer { major, minor, patch: 0, pre: Vec::new(), build: String::new() }, nums.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(text: &str) -> SemVer {
        SemVer::parse(text).unwrap()
    }

    #[test]
    fn semver_le_e_ordena() {
        assert_eq!(v("1.2.3").to_string(), "1.2.3");
        assert_eq!(v("1.0.0-beta.2+abc").to_string(), "1.0.0-beta.2+abc");
        for ruim in ["1.2", "01.2.3", "1.2.3.4", "v1.2.3", "1.2.3-", "1.2.3-01", "a.b.c", "", "1.2.3+"] {
            assert!(SemVer::parse(ruim).is_none(), "{ruim}");
        }
        let mut list: Vec<SemVer> =
            ["1.0.0", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-beta", "1.0.0-beta.11", "1.0.0-beta.2", "0.9.9"].map(v).into();
        list.sort();
        let order: Vec<String> = list.iter().map(ToString::to_string).collect();
        assert_eq!(order, ["0.9.9", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0"]);
        assert_eq!(v("1.0.0+a"), v("1.0.0+b"), "build não conta");
    }

    #[test]
    fn faixas_de_versao() {
        let cases = [
            ("^1.2", "1.9.0", true),
            ("^1.2", "2.0.0", false),
            ("^1.2", "1.1.9", false),
            ("^0.8", "0.8.3", true),
            ("^0.8", "0.9.0", false),
            ("^0.0.3", "0.0.4", false),
            ("~1.2.3", "1.2.9", true),
            ("~1.2.3", "1.3.0", false),
            (">=1.0 <2.0", "1.5.0", true),
            (">=1.0, <2.0", "2.0.0", false),
            ("1.2", "1.2.7", true),
            ("1.2.3", "1.2.4", false),
            ("*", "3.0.0", true),
            ("*", "3.0.0-rc.1", false),
            (">=1.0.0-rc.1", "1.0.0-rc.2", true),
            ("^1.0", "1.1.0-rc.1", false),
            ("<=1.2", "1.2.9", true),
            (">1.2", "1.2.9", false),
        ];
        for (req, version, expected) in cases {
            let parsed = VersionReq::parse(req).unwrap_or_else(|| panic!("{req}"));
            assert_eq!(parsed.matches(&v(version)), expected, "{req} ~ {version}");
        }
        for ruim in ["^", "abc", "1.2.3.4", ">=x", "=>1"] {
            assert!(VersionReq::parse(ruim).is_none(), "{ruim}");
        }
    }

    #[test]
    fn caminhos_seguros() {
        for ok in ["app.yaml", "skills/gh-pr/SKILL.md", "apps/gh/1.2.0/workflows/a.yaml"] {
            assert!(safe_path(ok).is_ok(), "{ok}");
        }
        for ruim in ["", "/etc/passwd", "../fora", "a/../b", "a/./b", "C:/x", "a\\b", "a//b", "a/", "~/x", "a\u{0}b"] {
            assert!(safe_path(ruim).is_err(), "{ruim:?}");
        }
        assert_eq!(join_path("apps/gh/1.0.0", "skills/a"), "apps/gh/1.0.0/skills/a");
        assert_eq!(parent_dir("apps/gh/1.0.0/app.yaml"), "apps/gh/1.0.0");
        assert_eq!(parent_dir("app.yaml"), "");
    }

    #[test]
    fn ids_e_hashes() {
        assert!(valid_app_id("gh") && valid_app_id("cartao-de-ponto"));
        assert!(!valid_app_id("g") && !valid_app_id("Gh") && !valid_app_id("-gh") && !valid_app_id("g_h"));
        assert!(valid_item_id("a") && valid_item_id("gh_pr-1"));
        let hash = sha256_hex(b"abc");
        assert_eq!(hash, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(normalize_sha256(&format!("sha256:{hash}")), Some(hash.clone()));
        assert_eq!(normalize_sha256(&hash.to_uppercase()), None);
        assert!(valid_vault_name("loja_token") && valid_vault_name("plataforma/gh/token"));
        assert!(!valid_vault_name("1x") && !valid_vault_name("a/b") && !valid_vault_name(""));
    }

    #[test]
    fn fonte_nova_entra_como_community() {
        let now = Utc::now();
        let input = SourceInput {
            name: "plataforma".into(),
            location: "https://arquivos.empresa/lojas/plataforma/index.yaml".into(),
            auth: Some(SourceAuth { header: "Authorization".into(), scheme: Some("Bearer".into()), vault: "empresa".into() }),
        };
        let source = validate_source(input, now).unwrap();
        assert_eq!(source.trust, TrustLevel::Community);
        assert_eq!(source.location, "https://arquivos.empresa/lojas/plataforma/");

        let ruim = |location: &str| validate_source(SourceInput { name: "x1".into(), location: location.into(), auth: None }, now);
        assert!(ruim("http://arquivos.empresa/loja").is_err(), "http fora do host local");
        assert!(ruim("http://127.0.0.1:8080/loja").is_ok());
        assert!(ruim("https://user:senha@host/loja").is_err());
        assert!(ruim("ftp://host/loja").is_err());
        assert!(ruim("relativa/pasta").is_err());
        let official = SourceInput { name: OFFICIAL_SOURCE.into(), location: "https://a.b/".into(), auth: None };
        assert!(validate_source(official, now).is_err());
        let header = SourceInput {
            name: "x1".into(),
            location: "https://a.b/".into(),
            auth: Some(SourceAuth { header: "Host".into(), scheme: None, vault: "a".into() }),
        };
        assert!(validate_source(header, now).is_err());
    }
}
