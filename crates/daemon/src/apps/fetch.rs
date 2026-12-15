//! A busca do índice e dos arquivos de uma fonte de apps (ADR 0043). O core não tem rede: o texto chega aqui e é
//! conferido por `av_core::apps`.
//!
//! - **Índice** (`<base>/index.yaml`): guardado por fonte em `<cache>/index/<fonte>.yaml`, com o `ETag` e a hora da
//!   busca ao lado (`.json`). Dentro do prazo ([`INDEX_MAX_AGE`]) não vai à rede; depois, manda `If-None-Match` e
//!   reaproveita o guardado no `304`. Sem rede, usa o guardado com o aviso.
//! - **Versão reescrita:** o hash de cada `app@versão` visto fica guardado; a mesma versão com outro hash vira
//!   alerta ([`FetchedIndex::rewritten`]) e o hash visto primeiro continua valendo até a pessoa aceitar
//!   ([`Fetcher::accept_rewrite`]).
//! - **Arquivos** (o manifesto e os de cada versão): endereçados pelo SHA-256 em `<cache>/sha256/<2 letras>/<hash>`,
//!   então o mesmo arquivo de duas versões ou de duas fontes é baixado uma vez. **Todos são conferidos antes de
//!   qualquer gravação**: um hash diferente do índice aborta a leitura toda, e nada vai para o cache.
//! - **Tetos** antes de ler: o tamanho declarado no índice e os limites de `av_core::apps`; o que passa do teto na
//!   leitura é cortado e recusado. Prazo total por pedido ([`TIMEOUT`]).
//! - **Autenticação** pelo nome no cofre ([`super::sources::SecretResolver`]): o cabeçalho vai só para a origem
//!   da base (esquema, host e porta). **Redirecionamento para outra origem segue sem o cabeçalho**, e cada salto
//!   passa de novo pela regra de endereço (`https`, ou `http` só em host local). O valor nunca vai para log nem
//!   mensagem de erro.
//! - **Pasta local ou de rede:** lida sem seguir link (`av_core::nofollow`), um nome por vez.
//! - **A fonte `official`** é o catálogo embutido no build ([`super::catalog`]): índice e arquivos vêm do binário,
//!   sem rede nem cache, e cada arquivo é conferido pelo hash como os das outras fontes.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::io::Read;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use av_core::apps::index::{IndexVersion, StoreIndex, parse_index};
use av_core::apps::manifest::{AppManifest, parse_manifest};
use av_core::apps::{self, AppSource, SourceLocation, sha256_hex};
use av_core::ManagerError;
use chrono::{DateTime, Utc};
use reqwest::header::{ETAG, HeaderValue, IF_NONE_MATCH, LOCATION};
use reqwest::{Client, StatusCode, Url, redirect::Policy};
use serde::{Deserialize, Serialize};

use super::sources::SecretResolver;

/// Prazo de um pedido à fonte, com os redirecionamentos.
pub(crate) const TIMEOUT: Duration = Duration::from_secs(30);
/// Por quanto tempo o índice guardado vale sem perguntar à fonte.
pub(crate) const INDEX_MAX_AGE: Duration = Duration::from_secs(10 * 60);
/// Redirecionamentos seguidos num pedido.
const MAX_HOPS: usize = 5;

/// Por que a busca falhou. Nenhuma mensagem leva segredo.
#[derive(Debug, thiserror::Error)]
pub(crate) enum FetchError {
    /// A fonte ou o pedido não servem (endereço, segredo que falta no cofre).
    #[error("{0}")]
    Invalid(String),
    /// A fonte não respondeu como devia.
    #[error("{0}")]
    Network(String),
    /// Um arquivo não confere com o índice (hash ou tamanho): nada foi gravado.
    #[error("{0}")]
    Integrity(String),
    /// O índice ou o manifesto não passam na leitura.
    #[error("{0}")]
    Content(String),
    /// Falha do disco do daemon (o cache).
    #[error("{0}")]
    Disk(String),
}

impl From<FetchError> for ManagerError {
    fn from(e: FetchError) -> Self {
        match e {
            FetchError::Disk(message) => ManagerError::Internal(anyhow::anyhow!(message)),
            other => ManagerError::Invalid(other.to_string()),
        }
    }
}

type Result<T> = std::result::Result<T, FetchError>;

/// O índice lido de uma fonte.
#[derive(Debug, Clone)]
pub(crate) struct FetchedIndex {
    pub index: StoreIndex,
    /// Avisos da leitura e o da versão reescrita, para mostrar.
    pub warnings: Vec<String>,
    /// `(app, versão)` publicadas de novo com outro hash.
    pub rewritten: Vec<(String, String)>,
    /// Quando o índice foi buscado na fonte.
    pub fetched_at: DateTime<Utc>,
    /// Veio do cache (no prazo, `304` ou sem rede).
    pub from_cache: bool,
}

/// Uma versão de app baixada e conferida.
#[derive(Debug, Clone)]
pub(crate) struct FetchedApp {
    pub manifest: AppManifest,
    /// SHA-256 do `app.yaml`, como no índice.
    pub manifest_sha256: String,
    /// Os bytes do `app.yaml`.
    pub manifest_bytes: Vec<u8>,
    /// Os arquivos da versão, pelo caminho relativo à base, já conferidos.
    pub files: BTreeMap<String, Vec<u8>>,
    pub warnings: Vec<String>,
}

/// O que fica ao lado do índice guardado.
#[derive(Debug, Default, Serialize, Deserialize)]
struct IndexMeta {
    /// O lugar da fonte quando foi buscado; outro lugar com o mesmo apelido começa do zero.
    location: String,
    #[serde(default)]
    etag: Option<String>,
    #[serde(default)]
    fetched_at: Option<DateTime<Utc>>,
    /// `app@versão` → o primeiro SHA-256 visto do manifesto.
    #[serde(default)]
    seen: BTreeMap<String, String>,
}

enum Got {
    Body(Vec<u8>, Option<String>),
    NotModified,
}

/// Quem busca: a pasta do cache e o cofre.
#[derive(Clone)]
pub(crate) struct Fetcher {
    cache: PathBuf,
    secrets: Arc<dyn SecretResolver>,
    timeout: Duration,
    max_age: Duration,
    /// Nomes resolvidos à mão (só os testes, para dois «hosts» no mesmo servidor local).
    resolve: Vec<(String, SocketAddr)>,
}

impl Fetcher {
    /// `cache` é `<dados>/apps/cache`.
    pub(crate) fn new(cache: PathBuf, secrets: Arc<dyn SecretResolver>) -> Self {
        Self { cache, secrets, timeout: TIMEOUT, max_age: INDEX_MAX_AGE, resolve: Vec::new() }
    }

    #[cfg(test)]
    pub(crate) fn resolving(mut self, host: &str, addr: SocketAddr) -> Self {
        self.resolve.push((host.to_owned(), addr));
        self
    }

    #[cfg(test)]
    pub(crate) fn with_max_age(mut self, max_age: Duration) -> Self {
        self.max_age = max_age;
        self
    }

    /// O índice da fonte. `refresh` pergunta à fonte mesmo dentro do prazo.
    pub(crate) async fn index(&self, source: &AppSource, refresh: bool) -> Result<FetchedIndex> {
        if source.name == apps::OFFICIAL_SOURCE {
            return Ok(FetchedIndex {
                index: super::catalog::index().clone(),
                warnings: Vec::new(),
                rewritten: Vec::new(),
                fetched_at: Utc::now(),
                from_cache: true,
            });
        }
        let location = apps::source_location(&source.location).map_err(FetchError::Invalid)?;
        let (meta_path, body_path) = self.index_paths(&source.name)?;
        let mut meta: IndexMeta = std::fs::read(&meta_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .filter(|m: &IndexMeta| m.location == source.location)
            .unwrap_or_else(|| IndexMeta { location: source.location.clone(), ..IndexMeta::default() });
        let cached = meta.fetched_at.and_then(|_| read_capped(&body_path, apps::MAX_INDEX_BYTES).ok());
        let mut warnings = Vec::new();
        let fresh = meta.fetched_at.is_some_and(|at| {
            Utc::now().signed_duration_since(at).to_std().is_ok_and(|age| age < self.max_age)
        });
        let (body, from_cache) = match (&cached, fresh && !refresh) {
            (Some(body), true) => (body.clone(), true),
            _ => match &location {
                SourceLocation::Folder(dir) => {
                    let dir = dir.clone();
                    let body = blocking(move || read_folder(&dir, "index.yaml", apps::MAX_INDEX_BYTES)).await?;
                    meta.etag = None;
                    (body, false)
                }
                SourceLocation::Remote(base) => {
                    let etag = cached.as_ref().and(meta.etag.as_deref());
                    match self.get(source, base, &file_url(base, "index.yaml")?, apps::MAX_INDEX_BYTES, etag).await {
                        Ok(Got::Body(body, etag)) => {
                            meta.etag = etag;
                            (body, false)
                        }
                        Ok(Got::NotModified) => match &cached {
                            Some(body) => (body.clone(), true),
                            None => return Err(FetchError::Network("a fonte respondeu 304 sem um índice guardado".into())),
                        },
                        Err(FetchError::Network(e)) if cached.is_some() => {
                            warnings.push(format!("sem resposta da fonte ({e}); usando o índice guardado"));
                            (cached.clone().unwrap_or_default(), true)
                        }
                        Err(e) => return Err(e),
                    }
                }
            },
        };
        let text = String::from_utf8(body.clone()).map_err(|_| FetchError::Content("o índice não é texto UTF-8".into()))?;
        let (index, diagnostics) = parse_index(&text).map_err(|ds| FetchError::Content(describe("índice", &ds)))?;
        warnings.extend(diagnostics.iter().map(ToString::to_string));
        let mut rewritten = Vec::new();
        for (app, entry) in &index.apps {
            for version in &entry.versions {
                let key = format!("{app}@{}", version.version);
                match meta.seen.get(&key) {
                    Some(first) if *first != version.sha256 => {
                        warnings.push(format!("versão reescrita: {app} {} mudou de conteúdo com o mesmo número", version.version));
                        rewritten.push((app.clone(), version.version.clone()));
                    }
                    Some(_) => {}
                    None => {
                        meta.seen.insert(key, version.sha256.clone());
                    }
                }
            }
        }
        if !from_cache {
            meta.fetched_at = Some(Utc::now());
            write_atomic(&body_path, &body)?;
        }
        write_atomic(&meta_path, &serde_json::to_vec(&meta).unwrap_or_default())?;
        Ok(FetchedIndex { index, warnings, rewritten, fetched_at: meta.fetched_at.unwrap_or_else(Utc::now), from_cache })
    }

    /// Aceita o conteúdo novo de uma versão reescrita: o hash `sha256` passa a ser o visto.
    // PENDENTE: aceitar a versão reescrita ainda não tem rota nem botão; até lá, a versão fica recusada no plano.
    #[cfg_attr(not(test), allow(dead_code, reason = "aceitar a versão reescrita ainda não tem rota"))]
    pub(crate) fn accept_rewrite(&self, source: &str, app: &str, version: &str, sha256: &str) -> Result<()> {
        let (meta_path, _) = self.index_paths(source)?;
        let mut meta: IndexMeta = std::fs::read(&meta_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .ok_or_else(|| FetchError::Invalid(format!("a fonte {source} ainda não foi lida")))?;
        meta.seen.insert(format!("{app}@{version}"), sha256.to_owned());
        write_atomic(&meta_path, &serde_json::to_vec(&meta).unwrap_or_default())
    }

    /// Baixa (ou tira do cache) o manifesto e os arquivos de uma versão e confere todos. Só grava no cache depois
    /// de conferir tudo.
    pub(crate) async fn version(&self, source: &AppSource, app: &str, version: &IndexVersion) -> Result<FetchedApp> {
        if version.files.len() > apps::MAX_APP_FILES {
            return Err(FetchError::Integrity(format!("{app} {} tem arquivos demais", version.version)));
        }
        let official = source.name == apps::OFFICIAL_SOURCE;
        let location = if official {
            None
        } else {
            Some(apps::source_location(&source.location).map_err(FetchError::Invalid)?)
        };
        let wanted = std::iter::once((&version.manifest, &version.sha256, version.size, apps::MAX_MANIFEST_BYTES))
            .chain(version.files.iter().map(|f| (&f.path, &f.sha256, f.size, apps::MAX_FILE_BYTES as usize)));
        let mut got: Vec<(String, String, Vec<u8>, bool)> = Vec::new();
        let mut total: u64 = 0;
        for (path, sha, size, max) in wanted {
            if size.is_some_and(|s| s > max as u64) {
                return Err(FetchError::Integrity(format!("{path} passa do limite de {max} bytes")));
            }
            let max = size.map_or(max, |s| s as usize);
            // A oficial vem do binário: nada a baixar nem a guardar no cache.
            let (bytes, from_cache) = match (&location, self.cached(sha)) {
                (None, _) => {
                    let bytes = super::catalog::file(path).ok_or_else(|| FetchError::Integrity(format!("{path} não está no catálogo oficial")))?;
                    (bytes.to_vec(), true)
                }
                (Some(_), Some(bytes)) => (bytes, true),
                (Some(location), None) => (self.read(source, location, path, max).await?, false),
            };
            if sha256_hex(&bytes) != *sha {
                return Err(FetchError::Integrity(format!(
                    "o arquivo {path} não confere com o índice da fonte {} (SHA-256 diferente); nada foi gravado",
                    source.name
                )));
            }
            if size.is_some_and(|s| s != bytes.len() as u64) {
                return Err(FetchError::Integrity(format!("o arquivo {path} não tem o tamanho do índice; nada foi gravado")));
            }
            total += bytes.len() as u64;
            if total > apps::MAX_APP_BYTES {
                return Err(FetchError::Integrity(format!("{app} passa de {} MiB", apps::MAX_APP_BYTES >> 20)));
            }
            got.push((path.clone(), sha.clone(), bytes, from_cache));
        }
        // Tudo conferido: só agora o que veio de fora vai para o cache.
        for (_, sha, bytes, from_cache) in &got {
            if !from_cache {
                let path = self.blob_path(sha);
                write_atomic(&path, bytes)?;
            }
        }
        let mut got = got.into_iter();
        let (_, manifest_sha256, manifest_bytes, _) = got.next().unwrap_or_default();
        let text = std::str::from_utf8(&manifest_bytes).map_err(|_| FetchError::Content("o app.yaml não é texto UTF-8".into()))?;
        let (manifest, diagnostics) = parse_manifest(text).map_err(|ds| FetchError::Content(describe(&format!("app.yaml de {app}"), &ds)))?;
        if manifest.id != app || manifest.version != version.version {
            return Err(FetchError::Content(format!(
                "o app.yaml diz {} {}, e o índice, {app} {}",
                manifest.id, manifest.version, version.version
            )));
        }
        Ok(FetchedApp {
            manifest,
            manifest_sha256,
            manifest_bytes,
            files: got.map(|(path, _, bytes, _)| (path, bytes)).collect(),
            warnings: diagnostics.iter().map(ToString::to_string).collect(),
        })
    }

    fn index_paths(&self, source: &str) -> Result<(PathBuf, PathBuf)> {
        if !apps::valid_store_id(source) && source != apps::OFFICIAL_SOURCE {
            return Err(FetchError::Invalid(format!("apelido de fonte inválido: {source:?}")));
        }
        let dir = self.cache.join("index");
        Ok((dir.join(format!("{source}.json")), dir.join(format!("{source}.yaml"))))
    }

    fn blob_path(&self, sha: &str) -> PathBuf {
        self.cache.join("sha256").join(&sha[..2]).join(sha)
    }

    /// O arquivo do cache, se existe e ainda confere; o que não confere sai do cache.
    pub(crate) fn cached(&self, sha: &str) -> Option<Vec<u8>> {
        if apps::normalize_sha256(sha).as_deref() != Some(sha) {
            return None;
        }
        let path = self.blob_path(sha);
        let bytes = read_capped(&path, apps::MAX_FILE_BYTES.max(apps::MAX_MANIFEST_BYTES as u64) as usize).ok()?;
        if sha256_hex(&bytes) == sha {
            Some(bytes)
        } else {
            let _ = std::fs::remove_file(path);
            None
        }
    }

    async fn read(&self, source: &AppSource, location: &SourceLocation, path: &str, max: usize) -> Result<Vec<u8>> {
        apps::safe_path(path).map_err(|why| FetchError::Content(format!("caminho recusado {path}: {why}")))?;
        match location {
            SourceLocation::Folder(dir) => {
                let (dir, path) = (dir.clone(), path.to_owned());
                blocking(move || read_folder(&dir, &path, max)).await
            }
            SourceLocation::Remote(base) => match self.get(source, base, &file_url(base, path)?, max, None).await? {
                Got::Body(body, _) => Ok(body),
                Got::NotModified => Err(FetchError::Network(format!("a fonte respondeu 304 para {path}"))),
            },
        }
    }

    fn client(&self) -> Result<Client> {
        let mut builder = Client::builder()
            .redirect(Policy::none())
            .referer(false)
            .user_agent(concat!("agent-vision/", env!("CARGO_PKG_VERSION")));
        for (host, addr) in &self.resolve {
            builder = builder.resolve(host, *addr);
        }
        builder.build().map_err(|e| FetchError::Network(format!("não deu para preparar o cliente HTTP: {e}")))
    }

    /// `GET` com os redirecionamentos seguidos à mão: o cabeçalho de autenticação só vai para a origem da base.
    async fn get(&self, source: &AppSource, base: &str, url: &Url, max: usize, etag: Option<&str>) -> Result<Got> {
        let work = self.follow(source, base, url.clone(), max, etag);
        tokio::time::timeout(self.timeout, work)
            .await
            .map_err(|_| FetchError::Network(format!("a fonte {} demorou demais para responder", source.name)))?
    }

    async fn follow(&self, source: &AppSource, base: &str, mut url: Url, max: usize, etag: Option<&str>) -> Result<Got> {
        let base = Url::parse(base).map_err(|_| FetchError::Invalid("endereço da fonte inválido".into()))?;
        // O segredo é pedido uma vez, antes da primeira conexão; sem ele no cofre, a fonte com autenticação para
        // aqui. O cofre fala com o chaveiro do sistema, que bloqueia: fora do runtime.
        let auth = match &source.auth {
            Some(auth) => {
                let (secrets, name) = (self.secrets.clone(), auth.vault.clone());
                Some((auth, blocking(move || secrets.resolve(&name).map_err(FetchError::Invalid)).await?))
            }
            None => None,
        };
        let client = self.client()?;
        let shown = |url: &Url| url.path().to_owned();
        for _ in 0..=MAX_HOPS {
            check_url(&url)?;
            let mut request = client.get(url.clone());
            if let Some(etag) = etag {
                request = request.header(IF_NONE_MATCH, etag);
            }
            if let Some((auth, secret)) = &auth
                && same_origin(&url, &base)
            {
                let value = match &auth.scheme {
                    Some(scheme) => format!("{scheme} {}", secret.expose()),
                    None => secret.expose().to_owned(),
                };
                let mut value = HeaderValue::from_str(&value)
                    .map_err(|_| FetchError::Invalid(format!("o segredo {} não cabe num cabeçalho HTTP", auth.vault)))?;
                value.set_sensitive(true);
                request = request.header(auth.header.as_str(), value);
            }
            let mut response = request
                .send()
                .await
                .map_err(|e| FetchError::Network(format!("falha ao buscar {} na fonte {}: {}", shown(&url), source.name, e.without_url())))?;
            let status = response.status();
            if status == StatusCode::NOT_MODIFIED {
                return Ok(Got::NotModified);
            }
            if status.is_redirection() {
                let next = response
                    .headers()
                    .get(LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| FetchError::Network("redirecionamento sem destino".into()))?;
                url = url.join(next).map_err(|_| FetchError::Network("redirecionamento inválido".into()))?;
                continue;
            }
            if !status.is_success() {
                return Err(FetchError::Network(format!("a fonte {} respondeu {} para {}", source.name, status.as_u16(), shown(&url))));
            }
            let etag = response.headers().get(ETAG).and_then(|v| v.to_str().ok()).map(str::to_owned);
            let body = crate::mcp_client::read_body(&mut response, max).await.map_err(|e| match e {
                crate::mcp_client::BodyError::TooLarge => FetchError::Integrity(format!("{} passa do limite de {max} bytes", shown(&url))),
                crate::mcp_client::BodyError::Transport(e) => FetchError::Network(format!("falha ao ler {}: {e}", shown(&url))),
            })?;
            return Ok(Got::Body(body, etag));
        }
        Err(FetchError::Network("redirecionamentos demais".into()))
    }
}

/// A URL de um arquivo da fonte: a base mais o caminho, um segmento por vez (com escape).
fn file_url(base: &str, path: &str) -> Result<Url> {
    let mut url = Url::parse(base).map_err(|_| FetchError::Invalid("endereço da fonte inválido".into()))?;
    url.path_segments_mut()
        .map_err(|_| FetchError::Invalid("endereço da fonte inválido".into()))?
        .pop_if_empty()
        .extend(path.split('/'));
    Ok(url)
}

/// `https`, ou `http` só em host local; sem usuário na URL.
fn check_url(url: &Url) -> Result<()> {
    let host = url.host_str().unwrap_or_default();
    let local = apps::loopback_host(host) || host == "::1";
    let ok = match url.scheme() {
        "https" => true,
        "http" => local,
        _ => false,
    };
    if !ok || !url.username().is_empty() || url.password().is_some() {
        return Err(FetchError::Invalid(format!("endereço recusado: {}://{host} (use https)", url.scheme())));
    }
    Ok(())
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

/// Os diagnósticos de um texto da fonte numa mensagem (os primeiros).
fn describe(what: &str, diagnostics: &[av_core::apps::Diagnostic]) -> String {
    let shown: Vec<String> = diagnostics.iter().take(5).map(ToString::to_string).collect();
    let more = diagnostics.len().saturating_sub(shown.len());
    let tail = if more > 0 { format!(" (e mais {more})") } else { String::new() };
    format!("{what} recusado: {}{tail}", shown.join("; "))
}

/// Lê um arquivo da pasta da fonte sem seguir link, um nome por vez, até `max` bytes.
fn read_folder(dir: &Path, rel: &str, max: usize) -> Result<Vec<u8>> {
    apps::safe_path(rel).map_err(|why| FetchError::Content(format!("caminho recusado {rel}: {why}")))?;
    let io = |e: std::io::Error| match e.kind() {
        std::io::ErrorKind::NotFound => FetchError::Content(format!("a fonte não tem o arquivo {rel}")),
        _ => FetchError::Content(format!("não deu para ler {rel} na pasta da fonte: {e}")),
    };
    let mut folder = av_core::nofollow::Dir::open(dir).map_err(io)?;
    let parts: Vec<&str> = rel.split('/').collect();
    let (name, parents) = parts.split_last().ok_or_else(|| FetchError::Content("caminho vazio".into()))?;
    for part in parents {
        folder = folder.open_dir(OsStr::new(part)).map_err(io)?;
    }
    let file = folder
        .open_regular(OsStr::new(name))
        .map_err(io)?
        .ok_or_else(|| FetchError::Content(format!("{rel} não é um arquivo comum na fonte (link?)")))?;
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes).map_err(io)?;
    if bytes.len() > max {
        return Err(FetchError::Integrity(format!("{rel} passa do limite de {max} bytes")));
    }
    Ok(bytes)
}

fn read_capped(path: &Path, max: usize) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)?.take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max {
        return Err(std::io::Error::other("arquivo do cache grande demais"));
    }
    Ok(bytes)
}

/// Grava por arquivo temporário e `rename`: quem lê vê o antigo ou o novo, nunca a metade.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let disk = |e: std::io::Error| FetchError::Disk(format!("não deu para gravar no cache de apps ({}): {e}", path.display()));
    let dir = path.parent().ok_or_else(|| FetchError::Disk("caminho do cache sem pasta".into()))?;
    std::fs::create_dir_all(dir).map_err(disk)?;
    let tmp = dir.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, bytes).map_err(disk)?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        disk(e)
    })
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(work).await.map_err(|e| FetchError::Disk(format!("leitura interrompida: {e}")))?
}

#[cfg(test)]
pub(crate) mod tests {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use axum::Router;
    use axum::extract::{Request, State};
    use axum::http::{HeaderMap, StatusCode as Status};
    use axum::response::{IntoResponse, Response};

    use super::super::sources::{SourceSecret, empty_vault};
    use super::*;
    use av_core::apps::{SourceAuth, TrustLevel};

    /// O que o servidor de teste recebeu: o caminho e o cabeçalho de autenticação de cada pedido.
    #[derive(Default)]
    pub(crate) struct Seen {
        pub requests: Vec<(String, String, Option<String>)>,
    }

    /// Arquivos servidos por caminho, redirecionamentos e o `ETag` do índice.
    #[derive(Clone, Default)]
    pub(crate) struct Served {
        pub files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
        pub redirects: Arc<Mutex<HashMap<String, String>>>,
        pub seen: Arc<Mutex<Seen>>,
    }

    impl Served {
        pub(crate) fn put(&self, path: &str, bytes: &[u8]) {
            self.files.lock().unwrap().insert(path.to_owned(), bytes.to_vec());
        }

        pub(crate) fn redirect(&self, path: &str, to: &str) {
            self.redirects.lock().unwrap().insert(path.to_owned(), to.to_owned());
        }

        pub(crate) fn hits(&self, path: &str) -> usize {
            self.seen.lock().unwrap().requests.iter().filter(|(_, p, _)| p == path).count()
        }

        pub(crate) fn auth_of(&self, host: &str, path: &str) -> Option<Option<String>> {
            let seen = self.seen.lock().unwrap();
            seen.requests.iter().rev().find(|(h, p, _)| h == host && p == path).map(|(_, _, a)| a.clone())
        }
    }

    async fn serve(State(s): State<Served>, headers: HeaderMap, request: Request) -> Response {
        let path = request.uri().path().trim_start_matches('/').to_owned();
        let host = headers.get("host").and_then(|h| h.to_str().ok()).unwrap_or_default().split(':').next().unwrap_or_default().to_owned();
        let auth = headers.get("x-loja-token").and_then(|h| h.to_str().ok()).map(str::to_owned);
        s.seen.lock().unwrap().requests.push((host, path.clone(), auth));
        if let Some(to) = s.redirects.lock().unwrap().get(&path) {
            return (Status::FOUND, [("location", to.clone())]).into_response();
        }
        let Some(bytes) = s.files.lock().unwrap().get(&path).cloned() else {
            return Status::NOT_FOUND.into_response();
        };
        let etag = format!("\"{}\"", &sha256_hex(&bytes)[..16]);
        if headers.get("if-none-match").and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
            return Status::NOT_MODIFIED.into_response();
        }
        (Status::OK, [("etag", etag)], bytes).into_response()
    }

    /// Sobe o servidor HTTP de teste em `127.0.0.1` e devolve o endereço.
    pub(crate) async fn server(served: Served) -> SocketAddr {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = Router::new().fallback(serve).with_state(served);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        addr
    }

    /// Um cofre falso com um segredo só.
    pub(crate) struct FakeVault;

    impl SecretResolver for FakeVault {
        fn resolve(&self, name: &str) -> std::result::Result<SourceSecret, String> {
            match name {
                "loja" => Ok(SourceSecret::new("segredo-da-loja")),
                other => Err(format!("o segredo {other} não está definido")),
            }
        }
    }

    pub(crate) fn source(name: &str, location: String, auth: bool) -> AppSource {
        AppSource {
            name: name.into(),
            location,
            trust: TrustLevel::Community,
            auth: auth.then(|| SourceAuth { header: "X-Loja-Token".into(), scheme: None, vault: "loja".into() }),
            added_at: Utc::now(),
        }
    }

    pub(crate) const MANIFEST: &str = "schema: agent-vision/app@1\nid: exemplo\nversion: 1.0.0\nname: Exemplo\nsummary: s\nitems:\n  - { type: skill, id: exemplo, path: skills/exemplo }\n";
    pub(crate) const SKILL: &str = "---\nname: exemplo\ndescription: Uma skill de exemplo.\n---\n\n# Exemplo\n";

    /// O índice com um app (`exemplo` 1.0.0) e os hashes dos arquivos dados.
    pub(crate) fn index_for(manifest: &str, skill_sha: &str) -> String {
        format!(
            "contract: 1\nstore: {{ id: loja }}\napps:\n  exemplo:\n    summary: s\n    versions:\n      - version: 1.0.0\n        manifest: apps/exemplo/app.yaml\n        sha256: {}\n        files:\n          - {{ path: apps/exemplo/skills/exemplo/SKILL.md, sha256: {skill_sha} }}\n",
            sha256_hex(manifest.as_bytes())
        )
    }

    pub(crate) fn publish(served: &Served) {
        served.put("index.yaml", index_for(MANIFEST, &sha256_hex(SKILL.as_bytes())).as_bytes());
        served.put("apps/exemplo/app.yaml", MANIFEST.as_bytes());
        served.put("apps/exemplo/skills/exemplo/SKILL.md", SKILL.as_bytes());
    }

    fn blobs(cache: &Path) -> usize {
        let Ok(dirs) = std::fs::read_dir(cache.join("sha256")) else { return 0 };
        dirs.flatten().map(|d| std::fs::read_dir(d.path()).map(|f| f.count()).unwrap_or(0)).sum()
    }

    #[tokio::test]
    async fn apps_baixa_confere_e_reaproveita_o_cache() {
        let served = Served::default();
        publish(&served);
        let addr = server(served.clone()).await;
        let tmp = tempfile::tempdir().unwrap();
        let fetcher = Fetcher::new(tmp.path().join("cache"), empty_vault()).with_max_age(Duration::ZERO);
        let src = source("loja", format!("http://127.0.0.1:{}/", addr.port()), false);

        let first = fetcher.index(&src, false).await.unwrap();
        assert!(!first.from_cache && first.rewritten.is_empty());
        let version = first.index.version("exemplo", "1.0.0").unwrap().clone();
        let app = fetcher.version(&src, "exemplo", &version).await.unwrap();
        assert_eq!(app.manifest.id, "exemplo");
        assert_eq!(app.files["apps/exemplo/skills/exemplo/SKILL.md"], SKILL.as_bytes());
        assert_eq!(blobs(&tmp.path().join("cache")), 2);

        // Segunda vez: o índice volta com 304 e os arquivos saem do cache, sem pedido.
        let again = fetcher.index(&src, true).await.unwrap();
        assert!(again.from_cache, "If-None-Match com o ETag guardado");
        fetcher.version(&src, "exemplo", &version).await.unwrap();
        assert_eq!(served.hits("apps/exemplo/app.yaml"), 1, "o cache foi reaproveitado");
        assert_eq!(served.hits("apps/exemplo/skills/exemplo/SKILL.md"), 1);
        assert_eq!(served.hits("index.yaml"), 2);
    }

    #[tokio::test]
    async fn apps_hash_errado_aborta_sem_gravar() {
        let served = Served::default();
        publish(&served);
        served.put("apps/exemplo/skills/exemplo/SKILL.md", b"---\nname: exemplo\n---\nalterado no servidor\n");
        let addr = server(served).await;
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache");
        let fetcher = Fetcher::new(cache.clone(), empty_vault());
        let src = source("loja", format!("http://127.0.0.1:{}/", addr.port()), false);
        let index = fetcher.index(&src, false).await.unwrap();
        let version = index.index.version("exemplo", "1.0.0").unwrap();
        let err = fetcher.version(&src, "exemplo", version).await.unwrap_err();
        assert!(matches!(err, FetchError::Integrity(_)), "{err}");
        assert!(err.to_string().contains("SKILL.md"), "{err}");
        assert_eq!(blobs(&cache), 0, "nem o manifesto, que conferia, foi gravado");
    }

    #[tokio::test]
    async fn apps_redirecionamento_para_outro_host_vai_sem_o_cabecalho() {
        let served = Served::default();
        publish(&served);
        let addr = server(served.clone()).await;
        let port = addr.port();
        // O índice fica no mesmo host; o manifesto redireciona para outro host (mesmo servidor, outro nome).
        served.redirect("apps/exemplo/app.yaml", &format!("http://localhost:{port}/espelho/app.yaml"));
        served.put("espelho/app.yaml", MANIFEST.as_bytes());
        served.redirect("apps/exemplo/skills/exemplo/SKILL.md", "/espelho/SKILL.md");
        served.put("espelho/SKILL.md", SKILL.as_bytes());
        let tmp = tempfile::tempdir().unwrap();
        let loopback: SocketAddr = ([127, 0, 0, 1], 0).into();
        let fetcher = Fetcher::new(tmp.path().join("cache"), Arc::new(FakeVault)).resolving("localhost", loopback);
        let src = source("loja", format!("http://127.0.0.1:{port}/"), true);
        let index = fetcher.index(&src, false).await.unwrap();
        fetcher.version(&src, "exemplo", index.index.version("exemplo", "1.0.0").unwrap()).await.unwrap();

        let secret = Some(Some("segredo-da-loja".to_owned()));
        assert_eq!(served.auth_of("127.0.0.1", "index.yaml"), secret, "a origem da base recebe o cabeçalho");
        assert_eq!(served.auth_of("127.0.0.1", "apps/exemplo/app.yaml"), secret);
        assert_eq!(served.auth_of("localhost", "espelho/app.yaml"), Some(None), "outro host: sem o cabeçalho");
        assert_eq!(served.auth_of("127.0.0.1", "espelho/SKILL.md"), secret, "redirecionamento no mesmo host mantém");
    }

    #[tokio::test]
    async fn apps_versao_reescrita_vira_alerta() {
        let served = Served::default();
        publish(&served);
        let addr = server(served.clone()).await;
        let tmp = tempfile::tempdir().unwrap();
        let fetcher = Fetcher::new(tmp.path().join("cache"), empty_vault());
        let src = source("loja", format!("http://127.0.0.1:{}/", addr.port()), false);
        assert!(fetcher.index(&src, false).await.unwrap().rewritten.is_empty());

        let outro = MANIFEST.replace("name: Exemplo", "name: Outro");
        served.put("index.yaml", index_for(&outro, &sha256_hex(SKILL.as_bytes())).as_bytes());
        let second = fetcher.index(&src, true).await.unwrap();
        assert_eq!(second.rewritten, [("exemplo".to_owned(), "1.0.0".to_owned())]);
        assert!(second.warnings.iter().any(|w| w.contains("versão reescrita")), "{:?}", second.warnings);
        // Continua avisando até a pessoa aceitar.
        assert_eq!(fetcher.index(&src, true).await.unwrap().rewritten.len(), 1);
        fetcher.accept_rewrite("loja", "exemplo", "1.0.0", &sha256_hex(outro.as_bytes())).unwrap();
        assert!(fetcher.index(&src, true).await.unwrap().rewritten.is_empty());
    }

    #[tokio::test]
    async fn apps_fonte_em_pasta_local() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("loja");
        std::fs::create_dir_all(dir.join("apps/exemplo/skills/exemplo")).unwrap();
        std::fs::write(dir.join("index.yaml"), index_for(MANIFEST, &sha256_hex(SKILL.as_bytes()))).unwrap();
        std::fs::write(dir.join("apps/exemplo/app.yaml"), MANIFEST).unwrap();
        std::fs::write(dir.join("apps/exemplo/skills/exemplo/SKILL.md"), SKILL).unwrap();
        let fetcher = Fetcher::new(tmp.path().join("cache"), empty_vault());
        let src = source("pasta", dir.to_string_lossy().into_owned(), false);
        let index = fetcher.index(&src, false).await.unwrap();
        let app = fetcher.version(&src, "exemplo", index.index.version("exemplo", "1.0.0").unwrap()).await.unwrap();
        assert_eq!(app.manifest.items.len(), 1);

        // Hash errado também aborta numa pasta.
        std::fs::write(dir.join("apps/exemplo/skills/exemplo/SKILL.md"), "mexido").unwrap();
        std::fs::remove_dir_all(tmp.path().join("cache/sha256")).unwrap();
        let err = fetcher.version(&src, "exemplo", index.index.version("exemplo", "1.0.0").unwrap()).await.unwrap_err();
        assert!(matches!(err, FetchError::Integrity(_)), "{err}");
    }

    #[tokio::test]
    async fn apps_fonte_com_segredo_que_falta_no_cofre_para_antes_da_rede() {
        let served = Served::default();
        publish(&served);
        let addr = server(served.clone()).await;
        let tmp = tempfile::tempdir().unwrap();
        let fetcher = Fetcher::new(tmp.path().join("cache"), empty_vault());
        let src = source("loja", format!("http://127.0.0.1:{}/", addr.port()), true);
        let err = fetcher.index(&src, false).await.unwrap_err();
        assert!(err.to_string().contains("cofre"), "{err}");
        assert_eq!(served.hits("index.yaml"), 0);
    }

    #[test]
    fn apps_endereco_e_origem() {
        assert!(check_url(&Url::parse("https://loja.empresa/a").unwrap()).is_ok());
        assert!(check_url(&Url::parse("http://loja.empresa/a").unwrap()).is_err());
        assert!(check_url(&Url::parse("http://localhost:8080/a").unwrap()).is_ok());
        assert!(check_url(&Url::parse("https://u:p@loja.empresa/a").unwrap()).is_err());
        assert!(check_url(&Url::parse("file:///etc/passwd").unwrap()).is_err());
        let a = Url::parse("https://a.b/x").unwrap();
        assert!(same_origin(&a, &Url::parse("https://a.b:443/y").unwrap()));
        assert!(!same_origin(&a, &Url::parse("https://a.b:8443/x").unwrap()));
        assert!(!same_origin(&a, &Url::parse("https://c.b/x").unwrap()));
        assert_eq!(file_url("https://a.b/loja/", "apps/x#1/app.yaml").unwrap().as_str(), "https://a.b/loja/apps/x%231/app.yaml");
    }
}
