//! Leitor e gravador das preferências e da foto compartilhadas, sem dependência do Tauri.
//!
//! A leitura limita os bytes e varre a profundidade antes de interpretar o JSON. Só examina a
//! raiz para decidir o formato; os valores e campos desconhecidos são preservados. As versões
//! usam os mesmos bytes da leitura. Gravações revalidam o estado sob uma trava de pasta com
//! preparos existentes; a cópia é renomeada antes do principal e cada arquivo é sincronizado.
//! A retomada conta listas idênticas, remove somente nomes observados e nunca cria arquivo dentro
//! da trava. As operações usam `data_dir` recebido pelo shell e todos os testes usam diretórios
//! temporários.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, value::RawValue};
use sha2::{Digest, Sha256};

const SETTINGS: &str = "app-settings.json";
const BACKUP: &str = "app-settings.backup.json";
const CORRUPT: &str = "app-settings.corrupt.json";
const WALLPAPER: &str = "app-wallpaper";
const LOCK: &str = "app-settings.lock";
const MAX_FILE: usize = 262_144;
const MAX_FIELDS: usize = 512;
const MAX_DEPTH: usize = 16;
const MAX_FILE_DEPTH: usize = 100;
const MAX_NUMBER: f64 = 9_007_199_254_740_991.0;
const MAX_WALLPAPER: usize = 12_582_912;
const FORMAT: u64 = 1;
const LOCK_ABANDONED_AFTER: usize = 100;
const LOCK_GIVE_UP_AFTER: usize = 200;
const RENAME_RETRIES: u8 = 20;
const CORRUPT_TEMP_PREFIX: &str = "app-settings.corrupt.tmp-";
const POLL: Duration = Duration::from_millis(50);
const READ_RETRY: Duration = Duration::from_millis(20);
static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AppError {
    pub code: String,
    pub message: String,
}
impl AppError {
    pub(super) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
    pub(super) fn io(error: impl std::fmt::Display) -> Self {
        Self::new("io", error.to_string())
    }
}
type Result<T> = std::result::Result<T, AppError>;

#[derive(Clone)]
pub struct AppSettings {
    dir: PathBuf,
}
impl AppSettings {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            dir: data_dir.to_owned(),
        }
    }
    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    pub fn read(&self) -> Result<Value> {
        let (found, root, version) = self.read_state()?;
        let settings = root_settings(&root)?;
        Ok(
            serde_json::json!({"found":found,"settings":settings,"version":version,"wallpaper":self.wallpaper_version()?}),
        )
    }
    pub fn version(&self) -> Result<Value> {
        Ok(
            serde_json::json!({"version":self.settings_version()?,"wallpaper":self.wallpaper_version()?}),
        )
    }
    fn read_state(&self) -> Result<(Found, Value, Option<String>)> {
        match read_settings(&self.path(SETTINGS))? {
            Parsed::Missing => {
                let (found, root, _) = self.read_copy()?;
                Ok((found, root, None))
            }
            Parsed::Corrupt(bytes) => {
                let (found, root, _) = self.read_copy()?;
                Ok((found, root, Some(hex(&Sha256::digest(bytes)))))
            }
            Parsed::Unsupported => Err(AppError::new(
                "unsupported",
                "app-settings.json não pode ser usado por esta versão",
            )),
            Parsed::Valid(root, bytes) => Ok((Found::Ok, root, Some(hex(&Sha256::digest(bytes))))),
        }
    }
    fn read_copy(&self) -> Result<(Found, Value, Option<Vec<u8>>)> {
        match read_settings(&self.path(BACKUP))? {
            Parsed::Missing | Parsed::Corrupt(_) => Ok((
                Found::None,
                serde_json::json!({"format":FORMAT,"settings":{}}),
                None,
            )),
            Parsed::Unsupported => Err(AppError::new(
                "unsupported",
                "a cópia não pode ser usada por esta versão",
            )),
            Parsed::Valid(root, _) => Ok((Found::Copy, root, None)),
        }
    }
    pub fn merge(&self, set: Value) -> Result<Value> {
        self.change(set, false)
    }
    pub fn fill(&self, set: Value) -> Result<Value> {
        self.change(set, true)
    }
    fn change(&self, set: Value, fill: bool) -> Result<Value> {
        let incoming = validate_set(set)?;
        self.with_lock(|lock| {
            let (found, mut root, corrupt, read_version) = match read_settings(&self.path(SETTINGS))? {
                Parsed::Missing => { let (found, root, _) = self.read_copy()?; (found, root, None, None) },
                Parsed::Corrupt(bytes) => { let (found, root, _) = self.read_copy()?; let version = Some(hex(&Sha256::digest(&bytes))); (found, root, Some(bytes), version) },
                Parsed::Unsupported => return Err(AppError::new("unsupported", "app-settings.json não pode ser usado por esta versão")),
                Parsed::Valid(root, bytes) => (Found::Ok, root, None, Some(hex(&Sha256::digest(bytes)))),
            };
            let mut settings = root_settings(&root)?;
            let before = settings.clone();
            let added = incoming.iter().filter_map(|(k,v)| {
                if fill && settings.contains_key(k) { None } else {
                    if settings.get(k).is_none_or(|old| !same_value(old, v)) { settings.insert(k.clone(), v.clone()); }
                    Some(k.clone())
                }
            }).collect::<Vec<_>>();
            let should_write = found == Found::Copy || settings.iter().any(|(k,v)| before.get(k).is_none_or(|old| !same_value(old,v)));
            let mut written_version = read_version;
            if should_write {
                root.as_object_mut().ok_or_else(||AppError::new("unsupported","raiz inválida"))?.insert("settings".into(),Value::Object(settings.clone()));
                let bytes = serialize_settings(&root)?;
                if bytes.len() > MAX_FILE { return Err(AppError::new("too_large", "o arquivo de preferências excede 256 KiB")); }
                if let Some(original) = corrupt { write_plain_atomic(&self.path(CORRUPT), &original)?; }
                write_settings_locked(&self.dir, lock, &bytes)?;
                written_version = Some(hex(&Sha256::digest(&bytes)));
            }
            let result = serde_json::json!({"found":found,"settings":settings,"version":written_version,"wallpaper":self.wallpaper_version()?});
            if fill { let mut result = result; result["added"] = serde_json::json!(added); Ok(result) } else { Ok(result) }
        })
    }
    pub fn wallpaper_read(&self) -> Result<Value> {
        for attempt in 0..5 {
            match File::open(self.path(WALLPAPER)) {
                Ok(mut file) => {
                    let meta = match file.metadata() {
                        Ok(meta) => meta,
                        Err(error) if retry_read(&error, attempt) => {
                            std::thread::sleep(READ_RETRY);
                            continue;
                        }
                        Err(error) => return Err(AppError::io(error)),
                    };
                    let version = file_version(&meta);
                    let len = meta.len() as usize;
                    if len == 0 || len > MAX_WALLPAPER {
                        return Ok(serde_json::json!({"version":version,"type":null,"data":null}));
                    }
                    let mut bytes = vec![0; len];
                    if let Err(error) = file.read_exact(&mut bytes) {
                        if retry_read(&error, attempt) {
                            std::thread::sleep(READ_RETRY);
                            continue;
                        }
                        return Err(AppError::io(error));
                    }
                    let kind = image_type(&bytes);
                    let data =
                        kind.map(|_| base64::engine::general_purpose::STANDARD.encode(bytes));
                    return Ok(serde_json::json!({"version":version,"type":kind,"data":data}));
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(serde_json::json!({"version":null,"type":null,"data":null}));
                }
                Err(error) if retry_read(&error, attempt) => {
                    std::thread::sleep(READ_RETRY);
                    continue;
                }
                Err(error) => return Err(AppError::io(error)),
            }
        }
        Err(AppError::new("io", "não foi possível ler a foto em uso"))
    }
    pub fn wallpaper_replace(&self, data: Value, only_if_absent: Option<Value>) -> Result<Value> {
        let encoded = data
            .as_str()
            .ok_or_else(|| AppError::new("invalid", "data deve ser base64"))?;
        if encoded.len() > 16_777_216 {
            return Err(AppError::new("too_large", "a foto excede o limite"));
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|e| AppError::new("invalid", e.to_string()))?;
        if base64::engine::general_purpose::STANDARD.encode(&bytes) != encoded {
            return Err(AppError::new("invalid", "base64 inválido"));
        }
        if bytes.len() > MAX_WALLPAPER {
            return Err(AppError::new("too_large", "a foto excede 12 MiB"));
        }
        image_type(&bytes)
            .ok_or_else(|| AppError::new("invalid", "a foto precisa ser PNG, JPEG ou WebP"))?;
        let only = match only_if_absent {
            None => false,
            Some(Value::Bool(value)) => value,
            Some(_) => return Err(AppError::new("invalid", "onlyIfAbsent deve ser booleano")),
        };
        self.with_lock(|lock| {
            let target = self.path(WALLPAPER);
            if only && target.try_exists().map_err(AppError::io)? {
                return Ok(
                    serde_json::json!({"version":self.wallpaper_version()?,"written":false}),
                );
            }
            write_single_locked(&self.dir, lock, &bytes, WALLPAPER)?;
            Ok(serde_json::json!({"version":self.wallpaper_version()?,"written":true}))
        })
    }
    pub fn wallpaper_remove(&self) -> Result<Value> {
        self.with_lock(|lock| {
            write_single_locked(&self.dir, lock, &[], WALLPAPER)?;
            Ok(serde_json::json!({"version":self.wallpaper_version()?,"written":true}))
        })
    }
    fn settings_version(&self) -> Result<Option<String>> {
        match read_limited(&self.path(SETTINGS), MAX_FILE) {
            Ok(Some(bytes)) => Ok(Some(hex(&Sha256::digest(bytes)))),
            Ok(None) => Ok(None),
            Err(error) if error.code == "too_large" => Ok(Some("too-large".into())),
            Err(error) => Err(error),
        }
    }
    fn wallpaper_version(&self) -> Result<Option<String>> {
        for attempt in 0..5 {
            match File::open(self.path(WALLPAPER)) {
                Ok(file) => match file.metadata() {
                    Ok(metadata) => return Ok(Some(file_version(&metadata))),
                    Err(error) if retry_read(&error, attempt) => std::thread::sleep(READ_RETRY),
                    Err(error) => return Err(AppError::io(error)),
                },
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(error) if retry_read(&error, attempt) => std::thread::sleep(READ_RETRY),
                Err(error) => return Err(AppError::io(error)),
            }
        }
        Err(AppError::new("io", "nao foi possivel ler a versao da foto"))
    }
    fn with_lock<T>(&self, operation: impl FnOnce(&LockOwner) -> Result<T>) -> Result<T> {
        let created = !self.dir.exists();
        fs::create_dir_all(&self.dir).map_err(AppError::io)?;
        #[cfg(unix)]
        if created {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o700))
                .map_err(AppError::io)?;
        }
        #[cfg(not(unix))]
        let _ = created;
        let lock = acquire(&self.dir)?;
        let result = operation(&lock);
        lock.release();
        result
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Found {
    Ok,
    Copy,
    None,
}
impl serde::Serialize for Found {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(match self {
            Self::Ok => "ok",
            Self::Copy => "copy",
            Self::None => "none",
        })
    }
}
enum Parsed {
    Missing,
    Corrupt(Vec<u8>),
    Unsupported,
    Valid(Value, Vec<u8>),
}
fn read_limited(path: &Path, limit: usize) -> Result<Option<Vec<u8>>> {
    for attempt in 0..5 {
        let opened = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) if retry_read(&error, attempt) => {
                std::thread::sleep(READ_RETRY);
                continue;
            }
            Err(error) => return Err(AppError::io(error)),
        };
        let len = match opened.metadata() {
            Ok(metadata) => metadata.len(),
            Err(error) if retry_read(&error, attempt) => {
                std::thread::sleep(READ_RETRY);
                continue;
            }
            Err(error) => return Err(AppError::io(error)),
        };
        if len > limit as u64 {
            return Err(AppError::new("too_large", "arquivo excede o limite"));
        }
        let mut file = opened;
        let mut bytes = Vec::with_capacity(len as usize);
        match file.read_to_end(&mut bytes) {
            Ok(_) if bytes.len() <= limit => return Ok(Some(bytes)),
            Ok(_) => return Err(AppError::new("too_large", "arquivo excede o limite")),
            Err(error) if retry_read(&error, attempt) => std::thread::sleep(READ_RETRY),
            Err(error) => return Err(AppError::io(error)),
        }
    }
    Err(AppError::new("io", "nao foi possivel ler o arquivo"))
}
fn read_settings(path: &Path) -> Result<Parsed> {
    let Some(bytes) = read_limited(path, MAX_FILE).map_err(|e| {
        if e.code == "too_large" {
            AppError::new("unsupported", e.message)
        } else {
            e
        }
    })?
    else {
        return Ok(Parsed::Missing);
    };
    if std::str::from_utf8(&bytes).is_err() {
        return Ok(Parsed::Corrupt(bytes));
    }
    let parse_bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
    if too_deep(parse_bytes, MAX_FILE_DEPTH) {
        return Ok(Parsed::Unsupported);
    }
    let raw = match serde_json::from_slice::<BTreeMap<String, Box<RawValue>>>(parse_bytes) {
        Ok(v) => v,
        Err(_) => return Ok(Parsed::Corrupt(bytes)),
    };
    let Some(format) = raw.get("format") else {
        return Ok(Parsed::Corrupt(bytes));
    };
    let Ok(format) = serde_json::from_str::<f64>(format.get()) else {
        return Ok(Parsed::Corrupt(bytes));
    };
    if !format.is_finite() {
        return Ok(Parsed::Corrupt(bytes));
    }
    if format > FORMAT as f64 {
        return Ok(Parsed::Unsupported);
    }
    if format != FORMAT as f64 {
        return Ok(Parsed::Corrupt(bytes));
    }
    let root = match serde_json::from_slice::<Value>(parse_bytes) {
        Ok(Value::Object(o)) => Value::Object(o),
        _ => return Ok(Parsed::Corrupt(bytes)),
    };
    if !root.get("settings").is_some_and(Value::is_object) {
        return Ok(Parsed::Corrupt(bytes));
    }
    Ok(Parsed::Valid(root, bytes))
}
fn too_deep(bytes: &[u8], limit: usize) -> bool {
    let (mut depth, mut quoted, mut escaped) = (0usize, false, false);
    for &b in bytes {
        if quoted {
            if escaped {
                escaped = false
            } else if b == b'\\' {
                escaped = true
            } else if b == b'"' {
                quoted = false
            }
            continue;
        }
        match b {
            b'"' => quoted = true,
            b'[' | b'{' => {
                depth += 1;
                if depth > limit {
                    return true;
                }
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => (),
        }
    }
    false
}
fn root_settings(root: &Value) -> Result<Map<String, Value>> {
    root.get("settings")
        .and_then(Value::as_object)
        .cloned()
        .ok_or_else(|| AppError::new("unsupported", "settings não é um objeto"))
}
fn validate_set(set: Value) -> Result<Map<String, Value>> {
    let map = set
        .as_object()
        .ok_or_else(|| AppError::new("invalid", "set deve ser um objeto"))?;
    if map.len() > MAX_FIELDS {
        return Err(AppError::new("invalid", "set tem mais de 512 campos"));
    }
    for (k, v) in map {
        if k.is_empty()
            || k.len() > 64
            || !k.as_bytes()[0].is_ascii_alphabetic()
            || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            return Err(AppError::new(
                "invalid",
                format!("nome de campo inválido: {k}"),
            ));
        }
        validate_value(v, 0)?;
    }
    Ok(map.clone())
}
fn validate_value(v: &Value, depth: usize) -> Result<()> {
    match v {
        Value::Array(a) => {
            if depth + 1 > MAX_DEPTH {
                return Err(AppError::new("invalid", "valor muito profundo"));
            }
            for x in a {
                validate_value(x, depth + 1)?
            }
        }
        Value::Object(o) => {
            if depth + 1 > MAX_DEPTH {
                return Err(AppError::new("invalid", "valor muito profundo"));
            }
            for x in o.values() {
                validate_value(x, depth + 1)?
            }
        }
        Value::Number(n)
            if n.as_f64()
                .is_none_or(|f| !f.is_finite() || f.abs() > MAX_NUMBER) =>
        {
            return Err(AppError::new("invalid", "número fora do limite"));
        }
        Value::Number(_) => (),
        _ => (),
    }
    Ok(())
}
fn same_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same_value(a, b))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, a)| y.get(k).is_some_and(|b| same_value(a, b)))
        }
        _ => a == b,
    }
}
fn serialize_settings(root: &Value) -> Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec_pretty(root).map_err(AppError::io)?;
    bytes.push(b'\n');
    Ok(bytes)
}
fn image_type(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}
fn file_version(meta: &fs::Metadata) -> String {
    let nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    format!("{}-{nanos}", meta.len())
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn retry_read(error: &std::io::Error, attempt: u8) -> bool {
    if attempt >= 4 {
        return false;
    }
    #[cfg(windows)]
    {
        matches!(error.raw_os_error(), Some(5 | 32))
    }
    #[cfg(not(windows))]
    {
        let _ = error;
        false
    }
}

struct LockOwner {
    dir: PathBuf,
    token: String,
}
impl LockOwner {
    fn release(&self) {
        let lock = self.dir.join(LOCK);
        let _ = fs::remove_file(lock.join(&self.token));
        let _ = fs::remove_file(lock.join(format!("{}.copy", self.token)));
        let _ = fs::remove_dir(lock);
    }
}
fn token() -> String {
    let mut random = [0u8; 16];
    if getrandom::fill(&mut random).is_ok() {
        return hex(&random);
    }
    let n = TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut h = Sha256::new();
    h.update(now.to_le_bytes());
    h.update(std::process::id().to_le_bytes());
    h.update(n.to_le_bytes());
    hex(&h.finalize())[..32].to_owned()
}
fn create_preparation(dir: &Path) -> Result<Option<(String, PathBuf)>> {
    let token = token();
    let prep = dir.join(format!("{LOCK}.{token}"));
    fs::create_dir(&prep).map_err(AppError::io)?;
    let result = (|| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            match fs::set_permissions(&prep, fs::Permissions::from_mode(0o700)) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(AppError::io(error)),
            }
        }
        for name in [&token, &format!("{token}.copy")] {
            let path = prep.join(name);
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_file) => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        match _file.set_permissions(fs::Permissions::from_mode(0o600)) {
                            Ok(()) => {}
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                                return Ok(None);
                            }
                            Err(error) => return Err(AppError::io(error)),
                        }
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(AppError::io(error)),
            }
        }
        Ok(Some((token.clone(), prep.clone())))
    })();
    if result.is_err() || result.as_ref().is_ok_and(Option::is_none) {
        let _ = fs::remove_dir_all(&prep);
    }
    result
}
fn acquire(dir: &Path) -> Result<LockOwner> {
    let lock = dir.join(LOCK);
    let mut preparation = create_preparation(dir)?;
    let (mut previous, mut repeated) = (Vec::<String>::new(), 0usize);
    for _ in 0..LOCK_GIVE_UP_AFTER {
        let Some((token, prep)) = preparation.take() else {
            preparation = create_preparation(dir)?;
            std::thread::sleep(POLL);
            continue;
        };
        match fs::rename(&prep, &lock) {
            Ok(()) => {
                clean_preparations(dir);
                return Ok(LockOwner {
                    dir: dir.to_owned(),
                    token,
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let _ = fs::remove_dir_all(&prep);
                preparation = create_preparation(dir)?;
            }
            Err(error) if lock_contention(&error) => {
                let listed = fs::read_dir(&lock).and_then(|entries| {
                    entries
                        .map(|entry| {
                            entry.map(|entry| entry.file_name().to_string_lossy().into_owned())
                        })
                        .collect::<std::io::Result<Vec<_>>>()
                });
                if let Ok(mut names) = listed {
                    names.sort();
                    if names.is_empty() {
                        let _ = fs::remove_dir(&lock);
                        previous.clear();
                        repeated = 0;
                    } else {
                        if names == previous {
                            repeated += 1;
                        } else {
                            previous = names.clone();
                            repeated = 1;
                        }
                        if repeated >= LOCK_ABANDONED_AFTER {
                            let _ = recover_listed_lock_files(&lock, &names);
                            previous.clear();
                            repeated = 0;
                        }
                    }
                }
                preparation = Some((token, prep));
            }
            Err(error) => {
                let _ = fs::remove_dir_all(&prep);
                return Err(AppError::io(error));
            }
        }
        if preparation.is_none() {
            preparation = create_preparation(dir)?;
        }
        std::thread::sleep(POLL);
    }
    if let Some((_, prep)) = preparation {
        let _ = fs::remove_dir_all(prep);
    }
    Err(AppError::new("busy", "nao foi possivel pegar a trava"))
}
fn lock_contention(error: &std::io::Error) -> bool {
    if matches!(
        error.kind(),
        std::io::ErrorKind::AlreadyExists
            | std::io::ErrorKind::DirectoryNotEmpty
            | std::io::ErrorKind::PermissionDenied
            | std::io::ErrorKind::ResourceBusy
    ) {
        return true;
    }
    #[cfg(windows)]
    {
        error.raw_os_error() == Some(32)
    }
    #[cfg(not(windows))]
    {
        false
    }
}
fn recover_listed_lock_files(lock: &Path, names: &[String]) -> bool {
    let mut ordered = names.to_vec();
    ordered.sort();
    for name in ordered {
        match fs::remove_file(lock.join(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return false,
        }
    }
    fs::remove_dir(lock).is_ok()
}
fn clean_preparations(dir: &Path) {
    clean_preparations_at(dir, SystemTime::now())
}
fn clean_preparations_at(dir: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let stale = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age > Duration::from_secs(3600));
        if !stale {
            continue;
        }
        if name.starts_with(&format!("{LOCK}.")) {
            let _ = fs::remove_dir_all(entry.path());
        } else if name.starts_with(CORRUPT_TEMP_PREFIX) {
            let _ = fs::remove_file(entry.path());
        }
    }
}
fn write_settings_locked(dir: &Path, owner: &LockOwner, bytes: &[u8]) -> Result<()> {
    write_settings_locked_fail_at(dir, owner, bytes, None)
}
fn write_settings_locked_fail_at(
    dir: &Path,
    owner: &LockOwner,
    bytes: &[u8],
    fail_at: Option<u8>,
) -> Result<()> {
    write_locked_file(owner, &format!("{}.copy", owner.token), bytes)?;
    if fail_at == Some(1) {
        return Err(AppError::new(
            "io",
            "falha simulada após gravar a cópia temporária",
        ));
    }
    write_locked_file(owner, &owner.token, bytes)?;
    if fail_at == Some(2) {
        return Err(AppError::new(
            "io",
            "falha simulada após gravar o principal temporário",
        ));
    }
    replace_with_retry(
        &owner.dir.join(LOCK).join(format!("{}.copy", owner.token)),
        &dir.join(BACKUP),
    )?;
    if fail_at == Some(3) {
        return Err(AppError::new("io", "falha simulada após trocar a cópia"));
    }
    replace_with_retry(
        &owner.dir.join(LOCK).join(&owner.token),
        &dir.join(SETTINGS),
    )?;
    Ok(())
}
fn write_single_locked(dir: &Path, owner: &LockOwner, bytes: &[u8], target: &str) -> Result<()> {
    write_locked_file(owner, &owner.token, bytes)?;
    replace_with_retry(&owner.dir.join(LOCK).join(&owner.token), &dir.join(target))
}
fn write_locked_file(owner: &LockOwner, name: &str, bytes: &[u8]) -> Result<()> {
    let path = owner.dir.join(LOCK).join(name);
    let mut file = OpenOptions::new().write(true).open(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::new("busy", "a trava foi retomada durante a gravação")
        } else {
            AppError::io(e)
        }
    })?;
    file.set_len(0).map_err(AppError::io)?;
    file.write_all(bytes).map_err(AppError::io)?;
    file.sync_all().map_err(AppError::io)?;
    Ok(())
}
fn replace_with_retry(from: &Path, to: &Path) -> Result<()> {
    for attempt in 0..RENAME_RETRIES {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(AppError::new(
                    "busy",
                    "a trava foi retomada durante a gravação",
                ));
            }
            #[cfg(windows)]
            Err(e) if attempt + 1 < RENAME_RETRIES && matches!(e.raw_os_error(), Some(5 | 32)) => {
                std::thread::sleep(POLL)
            }
            Err(e) => return Err(AppError::io(e)),
        }
    }
    Err(AppError::new("io", "não foi possível trocar o arquivo"))
}
fn write_plain_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let temp = path.with_extension(format!("tmp-{}", token()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(AppError::io)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(AppError::io)?;
        }
        file.write_all(bytes).map_err(AppError::io)?;
        file.sync_all().map_err(AppError::io)?;
        replace_with_retry(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::Barrier;

    fn temp() -> (tempfile::TempDir, AppSettings) {
        let dir = tempfile::tempdir().unwrap();
        let settings = AppSettings::new(dir.path());
        (dir, settings)
    }
    fn expand(value: &Value) -> Value {
        if let (Some(text), Some(count)) = (
            value.get("$repeat").and_then(Value::as_str),
            value.get("times").and_then(Value::as_u64),
        ) {
            return Value::String(text.repeat(count as usize));
        }
        if let Some(count) = value.get("$fields").and_then(Value::as_u64) {
            return Value::Object(
                (0..count)
                    .map(|i| (format!("f{i}"), Value::from(0)))
                    .collect(),
            );
        }
        match value {
            Value::Array(a) => Value::Array(a.iter().map(expand).collect()),
            Value::Object(o) => {
                Value::Object(o.iter().map(|(k, v)| (k.clone(), expand(v))).collect())
            }
            v => v.clone(),
        }
    }
    fn bytes(spec: &Value) -> Vec<u8> {
        let mut out = if let Some(v) = spec.get("text").and_then(Value::as_str) {
            v.as_bytes().to_vec()
        } else if let Some(v) = spec.get("json") {
            serde_json::to_vec(&expand(v)).unwrap()
        } else if let Some(v) = spec.get("base64").and_then(Value::as_str) {
            base64::engine::general_purpose::STANDARD.decode(v).unwrap()
        } else if let Some(v) = spec.get("repeat").and_then(Value::as_str) {
            v.as_bytes().to_vec()
        } else {
            Vec::new()
        };
        if let Some(times) = spec.get("times").and_then(Value::as_u64) {
            let once = out.clone();
            out.clear();
            for _ in 0..times {
                out.extend_from_slice(&once);
            }
        }
        if let Some(pad) = spec.get("padTo").and_then(Value::as_u64) {
            out.resize(pad as usize, b' ');
        }
        out
    }
    fn assert_keys(value: &Value, allowed: &[&str], label: &str) {
        let object = value
            .as_object()
            .unwrap_or_else(|| panic!("{label} precisa ser objeto"));
        for key in object.keys() {
            assert!(
                allowed.contains(&key.as_str()),
                "{label}: chave desconhecida {key}"
            );
        }
    }
    fn partial_eq(actual: &Value, expected: &Value) -> bool {
        match expected {
            Value::Object(obj) => obj.iter().all(|(k, v)| {
                actual.get(k).is_some_and(|a| {
                    if k == "settings" {
                        same_json(a, v)
                    } else if k == "added" {
                        let mut actual = a.as_array().cloned().unwrap_or_default();
                        let mut expected = v.as_array().cloned().unwrap_or_default();
                        actual.sort_by_key(Value::to_string);
                        expected.sort_by_key(Value::to_string);
                        actual == expected
                    } else {
                        partial_eq(a, v)
                    }
                })
            }),
            Value::Array(want) => actual.as_array().is_some_and(|got| {
                got.len() == want.len() && got.iter().zip(want).all(|(a, b)| partial_eq(a, b))
            }),
            Value::Number(_) => same_value(actual, expected),
            _ => actual == expected,
        }
    }
    fn same_json(actual: &Value, expected: &Value) -> bool {
        match (actual, expected) {
            (Value::Number(_), Value::Number(_)) => same_value(actual, expected),
            (Value::Array(a), Value::Array(b)) => {
                a.len() == b.len() && a.iter().zip(b).all(|(x, y)| same_json(x, y))
            }
            (Value::Object(a), Value::Object(b)) => {
                a.len() == b.len()
                    && a.iter()
                        .all(|(k, x)| b.get(k).is_some_and(|y| same_json(x, y)))
            }
            _ => actual == expected,
        }
    }
    fn operation(s: &AppSettings, op: &str, input: &Value) -> Result<Value> {
        match op {
            "read" => s.read(),
            "version" => s.version(),
            "merge" => s.merge(input.get("set").cloned().unwrap_or(Value::Null)),
            "fill" => s.fill(input.get("set").cloned().unwrap_or(Value::Null)),
            "wallpaper_read" => s.wallpaper_read(),
            "wallpaper_replace" => s.wallpaper_replace(
                input.get("data").cloned().unwrap_or(Value::Null),
                input.get("onlyIfAbsent").cloned(),
            ),
            "wallpaper_remove" => s.wallpaper_remove(),
            _ => panic!("op desconhecida: {op}"),
        }
    }

    #[test]
    fn executa_todos_os_casos_de_arquivo_do_contrato() {
        let contract: Value =
            serde_json::from_str(include_str!("../../../contract/app-settings.cases.json"))
                .unwrap();
        assert_keys(
            &contract,
            &["contract", "about", "constants", "cases", "http"],
            "contrato",
        );
        let constants = &contract["constants"];
        assert_keys(
            constants,
            &[
                "settingsFile",
                "backupFile",
                "corruptFile",
                "wallpaperFile",
                "lockDir",
                "format",
                "maxSettingsBytes",
                "maxFieldsPerRequest",
                "maxValueDepth",
                "maxFileDepth",
                "maxNumber",
                "maxWallpaperBytes",
                "fieldName",
                "lockPollMs",
                "lockAbandonedAfterPolls",
                "lockGiveUpAfterPolls",
                "renameRetries",
                "renameRetryMs",
            ],
            "constants",
        );
        assert_eq!(constants["settingsFile"], SETTINGS);
        assert_eq!(constants["backupFile"], BACKUP);
        assert_eq!(constants["corruptFile"], CORRUPT);
        assert_eq!(constants["wallpaperFile"], WALLPAPER);
        assert_eq!(constants["lockDir"], LOCK);
        assert_eq!(constants["format"], FORMAT);
        assert_eq!(constants["maxSettingsBytes"], MAX_FILE);
        assert_eq!(constants["maxFieldsPerRequest"], MAX_FIELDS);
        assert_eq!(constants["maxValueDepth"], MAX_DEPTH);
        assert_eq!(constants["maxFileDepth"], MAX_FILE_DEPTH);
        assert_eq!(constants["maxNumber"], MAX_NUMBER);
        assert_eq!(constants["maxWallpaperBytes"], MAX_WALLPAPER);
        assert_eq!(
            constants["lockPollMs"],
            Value::from(POLL.as_millis() as u64)
        );
        assert_eq!(constants["lockAbandonedAfterPolls"], LOCK_ABANDONED_AFTER);
        assert_eq!(constants["lockGiveUpAfterPolls"], LOCK_GIVE_UP_AFTER);
        assert_eq!(constants["renameRetries"], RENAME_RETRIES);
        assert_eq!(
            constants["renameRetryMs"],
            Value::from(POLL.as_millis() as u64)
        );
        for case in contract["cases"].as_array().unwrap() {
            assert_keys(case, &["name", "files", "steps", "after", "slow"], "caso");
            let (_dir, settings) = temp();
            if let Some(files) = case["files"].as_object() {
                for (name, spec) in files {
                    if spec.is_null() {
                        continue;
                    }
                    let path = settings.path(name);
                    assert_keys(
                        spec,
                        &["json", "text", "base64", "dir", "padTo", "repeat", "times"],
                        "files",
                    );
                    if let Some(parent) = path.parent() {
                        fs::create_dir_all(parent).unwrap();
                    }
                    if spec.get("dir").and_then(Value::as_bool) == Some(true) {
                        fs::create_dir_all(path).unwrap();
                    } else {
                        fs::write(path, bytes(spec)).unwrap();
                    }
                }
            }
            for step in case["steps"].as_array().unwrap() {
                assert_keys(
                    step,
                    &["op", "input", "expect", "error", "version", "wallpaper"],
                    "step",
                );
                let op = step["op"].as_str().unwrap();
                let input = step.get("input").unwrap_or(&Value::Null);
                if input.is_object() {
                    assert_keys(
                        input,
                        if op.starts_with("wallpaper") {
                            &["data", "onlyIfAbsent"][..]
                        } else {
                            &["set"][..]
                        },
                        "input",
                    );
                }
                if let Some(expect) = step.get("expect") {
                    assert_keys(
                        expect,
                        &[
                            "found",
                            "settings",
                            "version",
                            "wallpaper",
                            "added",
                            "type",
                            "data",
                            "written",
                        ],
                        "expect",
                    );
                }
                let version_before = settings.settings_version().unwrap();
                let wallpaper_before = settings.wallpaper_version().unwrap();
                let result = operation(&settings, op, &expand(input));
                if let Some(code) = step.get("error").and_then(Value::as_str) {
                    assert_eq!(result.unwrap_err().code, code, "{} / {op}", case["name"]);
                    continue;
                }
                let actual = result.unwrap_or_else(|e| {
                    panic!("{} / {op}: {} {}", case["name"], e.code, e.message)
                });
                if let Some(expected) = step.get("expect") {
                    let clean = expected
                        .as_object()
                        .unwrap()
                        .iter()
                        .filter(|(_, v)| {
                            !v.is_string() || !matches!(v.as_str(), Some("same" | "changed"))
                        })
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect::<Map<_, _>>();
                    assert!(
                        partial_eq(&actual, &Value::Object(clean)),
                        "{} / {op}\nesperado: {}\nobtido: {}",
                        case["name"],
                        expected,
                        actual
                    );
                }
                if let Some(marker) = step.get("version").and_then(Value::as_str) {
                    assert!(
                        matches!(marker, "same" | "changed"),
                        "marcador version desconhecido: {marker}"
                    );
                    let now = actual
                        .get("version")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned);
                    assert_eq!(
                        now != version_before,
                        marker == "changed",
                        "{} / {op}",
                        case["name"]
                    );
                }
                if let Some(marker) = step.get("wallpaper").and_then(Value::as_str) {
                    assert!(
                        matches!(marker, "same" | "changed"),
                        "marcador wallpaper desconhecido: {marker}"
                    );
                    let result_key = if matches!(op, "read" | "version") {
                        "wallpaper"
                    } else {
                        "version"
                    };
                    let now = actual
                        .get(result_key)
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned);
                    assert_eq!(
                        now != wallpaper_before,
                        marker == "changed",
                        "{} / {op} / wallpaper",
                        case["name"]
                    );
                }
            }
            if let Some(after) = case.get("after").and_then(Value::as_object) {
                for (name, want) in after {
                    if !want.is_null() {
                        assert_keys(
                            want,
                            &["json", "text", "base64", "dir", "padTo", "repeat", "times"],
                            "after",
                        );
                    }
                    let path = settings.path(name);
                    if want.is_null() {
                        assert!(!path.exists(), "{} / {name} deveria faltar", case["name"]);
                        continue;
                    }
                    if let Some(json) = want.get("json") {
                        let got: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
                        assert!(partial_eq(&got, json), "{} / {name}", case["name"])
                    } else if want.get("dir").and_then(Value::as_bool) == Some(true) {
                        assert!(path.is_dir(), "{} / {name}", case["name"])
                    } else {
                        assert_eq!(
                            fs::read(&path).unwrap(),
                            bytes(want),
                            "{} / {name}",
                            case["name"]
                        )
                    }
                }
            }
            let expected_lock_paths = case
                .get("after")
                .and_then(Value::as_object)
                .map(|after| {
                    after
                        .keys()
                        .filter(|name| {
                            name.as_str() == LOCK
                                || name.starts_with(&format!("{LOCK}/"))
                                || name.starts_with(&format!("{LOCK}."))
                        })
                        .cloned()
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            for entry in fs::read_dir(settings.dir.as_path()).unwrap() {
                let entry = entry.unwrap();
                let name = entry.file_name().to_string_lossy().into_owned();
                if name == LOCK || name.starts_with(&format!("{LOCK}.")) {
                    assert!(
                        expected_lock_paths.iter().any(|expected| expected == &name
                            || expected.starts_with(&format!("{name}/"))),
                        "{}: sobrou trava/preparo {name}",
                        case["name"]
                    );
                    if entry.file_type().unwrap().is_dir() {
                        for child in fs::read_dir(entry.path()).unwrap() {
                            let child = child.unwrap();
                            let child_name =
                                format!("{name}/{}", child.file_name().to_string_lossy());
                            assert!(
                                expected_lock_paths.contains(&child_name),
                                "{}: sobrou trava/preparo {child_name}",
                                case["name"]
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn grava_concorrente_em_campos_diferentes_preserva_os_dois() {
        let (_dir, s) = temp();
        let barrier = Arc::new(Barrier::new(3));
        let mut joins = Vec::new();
        for (key, value) in [("theme", "dark"), ("language", "pt-BR")] {
            let s = s.clone();
            let b = barrier.clone();
            joins.push(std::thread::spawn(move || {
                b.wait();
                s.merge(serde_json::json!({key:value})).unwrap();
            }));
        }
        barrier.wait();
        for j in joins {
            j.join().unwrap();
        }
        assert_eq!(
            s.read().unwrap()["settings"],
            serde_json::json!({"theme":"dark","language":"pt-BR"})
        );
    }

    #[test]
    fn subprocess_worker() {
        let Some(mode) = std::env::var_os("AV_APP_SETTINGS_WORKER") else {
            return;
        };
        let dir = PathBuf::from(std::env::var_os("AV_APP_SETTINGS_DIR").unwrap());
        let settings = AppSettings::new(&dir);
        let mode = mode.to_string_lossy();
        if let Some(key) = mode.strip_prefix("merge:") {
            let mut events = None;
            if let Some(control) = std::env::var_os("AV_APP_SETTINGS_CONTROL") {
                let control = PathBuf::from(control);
                fs::write(control.join("rust.ready"), []).unwrap();
                while !control.join("go").exists() {
                    std::thread::sleep(Duration::from_millis(2));
                }
                events = Some(
                    OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(control.join("events.log"))
                        .unwrap(),
                );
            }
            for value in 0..24 {
                let mut set = Map::new();
                set.insert(key.to_owned(), Value::from(value));
                set.insert(format!("{key}_{value}"), Value::from(value));
                settings.merge(Value::Object(set)).unwrap();
                if let Some(events) = events.as_mut() {
                    events.write_all(b"R\n").unwrap();
                    std::thread::sleep(Duration::from_millis(60));
                }
            }
            return;
        }
        let stage: u8 = mode.strip_prefix("dead:").unwrap().parse().unwrap();
        let owner = acquire(&dir).unwrap();
        if stage >= 1 {
            write_locked_file(
                &owner,
                &format!("{}.copy", owner.token),
                b"{\"format\":1,\"settings\":{\"stage\":1}}",
            )
            .unwrap();
        }
        if stage >= 2 {
            write_locked_file(
                &owner,
                &owner.token,
                b"{\"format\":1,\"settings\":{\"stage\":2}}",
            )
            .unwrap();
        }
        if stage >= 3 {
            replace_with_retry(
                &owner.dir.join(LOCK).join(format!("{}.copy", owner.token)),
                &dir.join(BACKUP),
            )
            .unwrap();
        }
        std::process::exit(0);
    }

    fn spawn_worker(
        dir: &Path,
        mode: &str,
        extra: &[(&str, &std::ffi::OsStr)],
    ) -> std::process::Child {
        let mut command = std::process::Command::new(std::env::current_exe().unwrap());
        command
            .arg("subprocess_worker")
            .env("AV_APP_SETTINGS_WORKER", mode)
            .env("AV_APP_SETTINGS_DIR", dir)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped());
        for (key, value) in extra {
            command.env(key, value);
        }
        command.spawn().unwrap()
    }

    fn worker(dir: &Path, mode: &str) {
        let status = spawn_worker(dir, mode, &[]).wait().unwrap();
        assert!(status.success(), "subprocesso {mode} falhou");
    }

    struct ChildSlot(Option<std::process::Child>);
    impl ChildSlot {
        fn new(child: std::process::Child) -> Self {
            Self(Some(child))
        }
        fn exited(&mut self) -> Option<std::process::ExitStatus> {
            self.0.as_mut().and_then(|child| child.try_wait().unwrap())
        }
        fn wait(mut self, label: &str, timeout: Duration) -> (String, String) {
            let started = std::time::Instant::now();
            loop {
                if self.0.as_mut().unwrap().try_wait().unwrap().is_none() {
                    if started.elapsed() > timeout {
                        let mut child = self.0.take().unwrap();
                        let _ = child.kill();
                        let _ = child.wait();
                        panic!("{label} não terminou em {timeout:?}");
                    }
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                }
                let mut child = self.0.take().unwrap();
                let status = child.wait().unwrap();
                let mut stdout = String::new();
                let mut stderr = String::new();
                if let Some(mut pipe) = child.stdout.take() {
                    let _ = pipe.read_to_string(&mut stdout);
                }
                if let Some(mut pipe) = child.stderr.take() {
                    let _ = pipe.read_to_string(&mut stderr);
                }
                assert!(status.success(), "{label} saiu com {status}: {stderr}");
                return (stdout, stderr);
            }
        }
    }
    impl Drop for ChildSlot {
        fn drop(&mut self) {
            if let Some(mut child) = self.0.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    #[test]
    fn processos_concorrentes_em_campos_diferentes_preservam_todas_as_gravacoes() {
        let (dir, settings) = temp();
        let a = dir.path().to_owned();
        let b = a.clone();
        let first = std::thread::spawn(move || worker(&a, "merge:writerA"));
        let second = std::thread::spawn(move || worker(&b, "merge:writerB"));
        first.join().unwrap();
        second.join().unwrap();
        let state = settings.read().unwrap();
        assert_eq!(state["settings"]["writerA"], 23);
        assert_eq!(state["settings"]["writerB"], 23);
    }

    #[test]
    fn rust_e_node_gravando_juntos_preservam_todas_as_gravacoes() {
        let node_probe = std::process::Command::new("node")
            .arg("--version")
            .output();
        match node_probe {
            Ok(output) if output.status.success() => {}
            Ok(output) => panic!(
                "node --version falhou: {}",
                String::from_utf8_lossy(&output.stderr)
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                assert!(
                    std::env::var_os("CI").is_none(),
                    "node precisa estar no PATH no CI"
                );
                eprintln!(
                    "pulando rust_e_node_gravando_juntos_preservam_todas_as_gravacoes: node não está no PATH"
                );
                return;
            }
            Err(error) => panic!("node indisponível: {error}"),
        }
        let (dir, settings) = temp();
        let control = tempfile::tempdir().unwrap();
        let store = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../build/app-settings-store.ts");
        let script = control.path().join("worker.mjs");
        fs::write(
            &script,
            r#"import { access, appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [mode, storePath, dir, control] = process.argv.slice(2);
// app-settings-store.ts só importa módulos nativos do Node; não há importação sem extensão.
const { appSettingsRead, appSettingsWrite } = await import(pathToFileURL(path.resolve(storePath)).href);

if (mode === "read") {
  process.stdout.write(JSON.stringify(await appSettingsRead(dir)));
} else {
  const ready = path.join(control, "node.ready");
  const go = path.join(control, "go");
  const events = path.join(control, "events.log");
  await writeFile(ready, "");
  while (true) {
    try {
      await access(go);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  }
  for (let n = 0; n < 24; n++) {
    await appSettingsWrite(dir, { node: n, [`node_${n}`]: n }, "merge");
    await appendFile(events, "N\n");
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}
"#,
        )
        .unwrap();
        let node_command = |mode: &str| {
            let mut command = std::process::Command::new("node");
            command
                .arg("--experimental-strip-types")
                .arg(&script)
                .arg(mode)
                .arg(&store)
                .arg(dir.path())
                .arg(control.path());
            command
        };
        let rust = ChildSlot::new(spawn_worker(
            dir.path(),
            "merge:rust",
            &[("AV_APP_SETTINGS_CONTROL", control.path().as_os_str())],
        ));
        let node = ChildSlot::new(
            node_command("write")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let mut rust = rust;
        let mut node = node;
        let ready_rust = control.path().join("rust.ready");
        let ready_node = control.path().join("node.ready");
        let deadline = std::time::Instant::now() + Duration::from_secs(15);
        while !(ready_rust.exists() && ready_node.exists()) {
            for (label, child) in [("rust", &mut rust), ("node", &mut node)] {
                if let Some(status) = child.exited() {
                    let mut stderr = String::new();
                    if let Some(pipe) = child.0.as_mut().and_then(|c| c.stderr.as_mut()) {
                        let _ = pipe.read_to_string(&mut stderr);
                    }
                    panic!("{label} saiu antes da partida ({status}): {stderr}");
                }
            }
            assert!(
                std::time::Instant::now() < deadline,
                "os dois processos não ficaram prontos"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        fs::write(control.path().join("go"), []).unwrap();
        rust.wait("rust", Duration::from_secs(30));
        node.wait("node", Duration::from_secs(30));

        let events = fs::read_to_string(control.path().join("events.log")).unwrap();
        let lines: Vec<&str> = events.lines().collect();
        assert_eq!(lines.len(), 48, "eventos: {events:?}");
        assert_eq!(lines.iter().filter(|line| **line == "R").count(), 24);
        assert_eq!(lines.iter().filter(|line| **line == "N").count(), 24);
        let switches = lines.windows(2).filter(|pair| pair[0] != pair[1]).count();
        assert!(
            switches >= 2,
            "sem alternância entre Rust e Node: {events:?}"
        );

        let state = settings.read().unwrap();
        assert_eq!(state["settings"]["rust"], 23);
        assert_eq!(state["settings"]["node"], 23);
        for round in 0..24u64 {
            assert_eq!(
                state["settings"][format!("rust_{round}")], round,
                "rust_{round}"
            );
            assert_eq!(
                state["settings"][format!("node_{round}")], round,
                "node_{round}"
            );
        }
        assert_eq!(state["settings"].as_object().unwrap().len(), 50);

        let output = node_command("read").output().unwrap();
        assert!(
            output.status.success(),
            "leitura pelo Node falhou: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let node_state: Value =
            serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(node_state["settings"], state["settings"]);
        assert_eq!(node_state["version"], state["version"]);
        assert_eq!(node_state["found"], "ok");
        assert!(state["version"].is_string());
    }

    #[test]
    fn processos_mortos_em_cada_etapa_da_trava_sao_retomados() {
        let (dir, settings) = temp();
        for stage in 0..=3 {
            worker(dir.path(), &format!("dead:{stage}"));
            settings
                .merge(serde_json::json!({"recovered":stage}))
                .unwrap();
            assert_eq!(settings.read().unwrap()["settings"]["recovered"], stage);
        }
    }

    #[test]
    fn leitura_concorrente_devolve_conteudo_e_hash_do_mesmo_arquivo() {
        let (dir, settings) = temp();
        settings.merge(serde_json::json!({"generation":0})).unwrap();
        let writer_settings = settings.clone();
        let writer = std::thread::spawn(move || {
            for generation in 1..100 {
                writer_settings
                    .merge(serde_json::json!({"generation":generation}))
                    .unwrap();
            }
        });
        while !writer.is_finished() {
            let state = settings.read().unwrap();
            let generation = state["settings"]["generation"].as_u64().unwrap();
            let expected = serde_json::json!({"format":FORMAT,"settings":{"generation":generation}});
            let bytes = serialize_settings(&expected).unwrap();
            assert_eq!(state["version"], hex(&Sha256::digest(bytes)));
        }
        writer.join().unwrap();
        assert!(dir.path().join(SETTINGS).exists());
    }

    #[test]
    fn falha_entre_copia_e_principal_deixa_o_principal_anterior() {
        let (dir, s) = temp();
        s.merge(serde_json::json!({"theme":"dark"})).unwrap();
        let previous = fs::read(dir.path().join(SETTINGS)).unwrap();
        for fail_at in 1..=3 {
            let lock = acquire(dir.path()).unwrap();
            let result = write_settings_locked_fail_at(
                dir.path(),
                &lock,
                b"{\"format\":1,\"settings\":{\"theme\":\"light\"}}",
                Some(fail_at),
            );
            assert_eq!(result.unwrap_err().code, "io");
            assert_eq!(fs::read(dir.path().join(SETTINGS)).unwrap(), previous);
            lock.release();
        }
    }

    #[test]
    fn preparo_que_some_devolve_busy_sem_criar_arquivos() {
        let (dir, _) = temp();
        let owner = acquire(dir.path()).unwrap();
        let main = owner.dir.join(LOCK).join(&owner.token);
        fs::remove_file(main).unwrap();
        let result = write_single_locked(dir.path(), &owner, b"foto", WALLPAPER);
        assert_eq!(result.unwrap_err().code, "busy");
        assert!(!dir.path().join(WALLPAPER).exists());
        owner.release();
    }

    #[test]
    fn trava_abandonada_e_retornada_e_preparo_antigo_e_limpo() {
        let (dir, s) = temp();
        fs::create_dir(dir.path().join(LOCK)).unwrap();
        fs::write(dir.path().join(LOCK).join("dead"), []).unwrap();
        s.merge(serde_json::json!({"theme":"dark"})).unwrap();
        assert_eq!(s.read().unwrap()["settings"]["theme"], "dark");
        let old = dir.path().join(format!("{LOCK}.stale"));
        fs::create_dir(&old).unwrap();
        let later = SystemTime::now() + Duration::from_secs(3700);
        clean_preparations_at(dir.path(), later);
        assert!(!old.exists());
        let recent = dir.path().join(format!("{LOCK}.recent"));
        fs::create_dir(&recent).unwrap();
        clean_preparations_at(dir.path(), SystemTime::now());
        assert!(recent.exists());
    }

    #[test]
    fn limpeza_remove_sobra_antiga_do_corrompido_e_preserva_recente_e_corrupt() {
        let (dir, _) = temp();
        let old = dir.path().join(format!("{CORRUPT_TEMP_PREFIX}antigo"));
        let corrupt = dir.path().join(CORRUPT);
        fs::write(&old, b"sobra").unwrap();
        fs::write(&corrupt, b"corrompido").unwrap();
        let later = SystemTime::now() + Duration::from_secs(3700);
        clean_preparations_at(dir.path(), later);
        assert!(!old.exists());
        assert_eq!(fs::read(&corrupt).unwrap(), b"corrompido");
        let recent = dir.path().join(format!("{CORRUPT_TEMP_PREFIX}recente"));
        fs::write(&recent, b"recente").unwrap();
        clean_preparations_at(dir.path(), SystemTime::now());
        assert_eq!(fs::read(&recent).unwrap(), b"recente");
        assert_eq!(fs::read(&corrupt).unwrap(), b"corrompido");
    }

    #[test]
    fn retomada_apaga_so_os_nomes_da_lista_observada() {
        let (dir, _) = temp();
        let lock = dir.path().join(LOCK);
        fs::create_dir(&lock).unwrap();
        fs::write(lock.join("a-token"), []).unwrap();
        fs::write(lock.join("z-token.copy"), []).unwrap();
        let observed = fs::read_dir(&lock)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        fs::write(lock.join("new-owner"), b"novo dono").unwrap();
        assert!(!recover_listed_lock_files(&lock, &observed));
        assert_eq!(fs::read(lock.join("new-owner")).unwrap(), b"novo dono");
    }

    #[test]
    fn migra_foto_somente_quando_destino_nao_existe() {
        let (_dir, s) = temp();
        let png = "iVBORw0KGgoB";
        assert!(
            s.wallpaper_replace(Value::String(png.into()), Some(Value::Bool(true)))
                .unwrap()["written"]
                .as_bool()
                .unwrap()
        );
        assert!(
            !s.wallpaper_replace(Value::String("/9j/4AAQ".into()), Some(Value::Bool(true)))
                .unwrap()["written"]
                .as_bool()
                .unwrap()
        );
        assert_eq!(s.wallpaper_read().unwrap()["data"], png);
    }

    #[test]
    fn imagem_valida_por_assinatura_e_so_png_jpeg_webp() {
        assert_eq!(image_type(b"\x89PNG\r\n\x1a\nabc"), Some("image/png"));
        assert_eq!(image_type(b"\xff\xd8\xffabc"), Some("image/jpeg"));
        assert_eq!(image_type(b"RIFFxxxxWEBPabc"), Some("image/webp"));
        assert_eq!(image_type(b"GIF89a"), None);
    }

    #[cfg(windows)]
    #[test]
    fn rename_do_destino_aberto_por_leitor_tenta_ate_liberar() {
        let (dir, _) = temp();
        let target = dir.path().join(SETTINGS);
        fs::write(&target, b"antigo").unwrap();
        let reader = File::open(&target).unwrap();
        let staged = dir.path().join("staged");
        fs::write(&staged, b"novo").unwrap();
        let thread_target = target.clone();
        let thread = std::thread::spawn(move || replace_with_retry(&staged, &thread_target));
        std::thread::sleep(Duration::from_millis(100));
        drop(reader);
        thread.join().unwrap().unwrap();
        assert_eq!(fs::read(target).unwrap(), b"novo");
    }
}
