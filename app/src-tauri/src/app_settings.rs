//! Preferências compartilhadas e foto de fundo no arquivo da pasta de dados.
//!
//! As operações seguem o contrato da ADR 0118. Os comandos chamam este módulo em `spawn_blocking`,
//! pois uma trava abandonada pode exigir várias tentativas. A trava é uma pasta com arquivos de
//! preparo já existentes: nunca se cria um arquivo dentro dela durante a gravação. A cópia é
//! substituída antes do principal, e o principal só muda por `rename` atômico.
//!
//! `only_ui` em `main.rs` restringe os comandos à webview principal; as abas do Navegador não os
//! alcançam. O gravador preserva campos e valores que não interpreta.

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
use tauri::{AppHandle, async_runtime};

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
const POLL: Duration = Duration::from_millis(50);
static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AppError {
    pub code: String,
    pub message: String,
}
impl AppError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
    fn io(error: impl std::fmt::Display) -> Self {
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
        let (found, root, _) = self.read_state()?;
        let settings = root_settings(&root)?;
        Ok(
            serde_json::json!({"found":found,"settings":settings,"version":self.settings_version()?,"wallpaper":self.wallpaper_version()?}),
        )
    }
    pub fn version(&self) -> Result<Value> {
        Ok(
            serde_json::json!({"version":self.settings_version()?,"wallpaper":self.wallpaper_version()?}),
        )
    }
    fn read_state(&self) -> Result<(Found, Value, Option<Vec<u8>>)> {
        match read_settings(&self.path(SETTINGS))? {
            Parsed::Missing => self.read_copy(),
            Parsed::Corrupt(bytes) => self.read_copy().map(|(f, root, _)| (f, root, Some(bytes))),
            Parsed::Unsupported => Err(AppError::new(
                "unsupported",
                "app-settings.json não pode ser usado por esta versão",
            )),
            Parsed::Valid(root) => Ok((Found::Ok, root, None)),
        }
    }
    fn read_copy(&self) -> Result<(Found, Value, Option<Vec<u8>>)> {
        match read_settings(&self.path(BACKUP))? {
            Parsed::Missing | Parsed::Corrupt(_) => Ok((
                Found::None,
                serde_json::json!({"format":1,"settings":{}}),
                None,
            )),
            Parsed::Unsupported => Err(AppError::new(
                "unsupported",
                "a cópia não pode ser usada por esta versão",
            )),
            Parsed::Valid(root) => Ok((Found::Copy, root, None)),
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
            let (found, mut root, corrupt) = match read_settings(&self.path(SETTINGS))? {
                Parsed::Missing => self.read_copy()?,
                Parsed::Corrupt(bytes) => self.read_copy().map(|(f, root, _)| (f, root, Some(bytes)))?,
                Parsed::Unsupported => return Err(AppError::new("unsupported", "app-settings.json não pode ser usado por esta versão")),
                Parsed::Valid(root) => (Found::Ok, root, None),
            };
            if let Some(bytes) = corrupt { write_plain_atomic(&self.path(CORRUPT), &bytes)?; }
            let mut settings = root_settings(&root)?;
            let before = settings.clone();
            let added = incoming.iter().filter_map(|(k,v)| {
                if fill && settings.contains_key(k) { None } else {
                    if settings.get(k).is_none_or(|old| !same_value(old, v)) { settings.insert(k.clone(), v.clone()); }
                    Some(k.clone())
                }
            }).collect::<Vec<_>>();
            let should_write = found == Found::Copy || settings.iter().any(|(k,v)| before.get(k).is_none_or(|old| !same_value(old,v)));
            if should_write {
                root.as_object_mut().ok_or_else(||AppError::new("unsupported","raiz inválida"))?.insert("settings".into(),Value::Object(settings.clone()));
                let bytes = serialize_settings(&root)?;
                if bytes.len() > MAX_FILE { return Err(AppError::new("too_large", "o arquivo de preferências excede 256 KiB")); }
                write_settings_locked(&self.dir, lock, &bytes)?;
            }
            let result = serde_json::json!({"found":found,"settings":settings,"version":self.settings_version()?,"wallpaper":self.wallpaper_version()?});
            if fill { let mut result = result; result["added"] = serde_json::json!(added); Ok(result) } else { Ok(result) }
        })
    }
    pub fn wallpaper_read(&self) -> Result<Value> {
        for attempt in 0..5 {
            match File::open(self.path(WALLPAPER)) {
                Ok(mut file) => {
                    let meta = file.metadata().map_err(AppError::io)?;
                    let version = file_version(&meta);
                    let len = meta.len() as usize;
                    if len == 0 || len > MAX_WALLPAPER {
                        return Ok(serde_json::json!({"version":version,"type":null,"data":null}));
                    }
                    let mut bytes = vec![0; len];
                    if let Err(error) = file.read_exact(&mut bytes) {
                        if retry_read(&error, attempt) {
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
                Err(error) if retry_read(&error, attempt) => continue,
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
            if only && target.exists() {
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
        let path = self.path(SETTINGS);
        let file = match File::open(path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(AppError::io(e)),
        };
        if file.metadata().map_err(AppError::io)?.len() > MAX_FILE as u64 {
            return Ok(Some("too-large".into()));
        }
        let mut bytes = Vec::new();
        file.take((MAX_FILE + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(AppError::io)?;
        if bytes.len() > MAX_FILE {
            return Ok(Some("too-large".into()));
        }
        Ok(Some(hex(&Sha256::digest(bytes))))
    }
    fn wallpaper_version(&self) -> Result<Option<String>> {
        match File::open(self.path(WALLPAPER)) {
            Ok(file) => Ok(Some(file_version(&file.metadata().map_err(AppError::io)?))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(AppError::io(e)),
        }
    }
    fn with_lock<T>(&self, operation: impl FnOnce(&LockOwner) -> Result<T>) -> Result<T> {
        fs::create_dir_all(&self.dir).map_err(AppError::io)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o700))
                .map_err(AppError::io)?;
        }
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
    Valid(Value),
}
fn read_limited(path: &Path, limit: usize) -> Result<Option<Vec<u8>>> {
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(AppError::io(e)),
    };
    let len = file.metadata().map_err(AppError::io)?.len();
    if len > limit as u64 {
        return Err(AppError::new("too_large", "arquivo excede o limite"));
    }
    let mut bytes = Vec::with_capacity(len as usize);
    file.read_to_end(&mut bytes).map_err(AppError::io)?;
    if bytes.len() > limit {
        return Err(AppError::new("too_large", "arquivo excede o limite"));
    }
    Ok(Some(bytes))
}
fn read_settings(path: &Path) -> Result<Parsed> {
    let Some(mut bytes) = read_limited(path, MAX_FILE).map_err(|e| {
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
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        bytes.drain(..3);
    }
    if too_deep(&bytes, MAX_FILE_DEPTH) {
        return Ok(Parsed::Unsupported);
    }
    let raw = match serde_json::from_slice::<BTreeMap<String, Box<RawValue>>>(&bytes) {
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
    if format > 1.0 {
        return Ok(Parsed::Unsupported);
    }
    if format != 1.0 {
        return Ok(Parsed::Corrupt(bytes));
    }
    let root = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(o)) => Value::Object(o),
        _ => return Ok(Parsed::Corrupt(bytes)),
    };
    if !root.get("settings").is_some_and(Value::is_object) {
        return Ok(Parsed::Corrupt(bytes));
    }
    Ok(Parsed::Valid(root))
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
        Value::Number(n) => {
            if n.as_f64()
                .is_none_or(|f| !f.is_finite() || f.abs() > MAX_NUMBER)
            {
                return Err(AppError::new("invalid", "número fora do limite"));
            }
        }
        _ => (),
    }
    Ok(())
}
fn same_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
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
fn retry_read(e: &std::io::Error, attempt: u8) -> bool {
    attempt < 4 && matches!(e.raw_os_error(), Some(5 | 32))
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
fn acquire(dir: &Path) -> Result<LockOwner> {
    let lock = dir.join(LOCK);
    let start = std::time::Instant::now();
    let (mut polls, mut previous, mut repeated) = (0usize, Vec::<String>::new(), 0usize);
    loop {
        let t = token();
        let prep = dir.join(format!("{LOCK}.{t}"));
        match fs::create_dir(&prep) {
            Ok(()) => {}
            Err(e) => return Err(AppError::io(e)),
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&prep, fs::Permissions::from_mode(0o700)).map_err(AppError::io)?;
        }
        for name in [&t, &format!("{t}.copy")] {
            let p = prep.join(name);
            let file = match OpenOptions::new().write(true).create_new(true).open(p) {
                Ok(f) => f,
                Err(e) => {
                    let _ = fs::remove_dir_all(&prep);
                    return Err(AppError::io(e));
                }
            };
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                file.set_permissions(fs::Permissions::from_mode(0o600))
                    .map_err(AppError::io)?;
            }
        }
        match fs::rename(&prep, &lock) {
            Ok(()) => {
                clean_preparations(dir);
                return Ok(LockOwner {
                    dir: dir.to_owned(),
                    token: t,
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let _ = fs::remove_dir_all(prep);
                polls += 1
            }
            Err(e) if lock_contention(&e) => {
                let mut names = match fs::read_dir(&lock) {
                    Ok(entries) => entries
                        .filter_map(std::result::Result::ok)
                        .map(|e| e.file_name().to_string_lossy().into_owned())
                        .collect::<Vec<_>>(),
                    Err(_) => {
                        previous.clear();
                        repeated = 0;
                        Vec::new()
                    }
                };
                names.sort();
                if names.is_empty() {
                    let _ = fs::remove_dir(&lock);
                } else {
                    if names == previous {
                        repeated += 1
                    } else {
                        previous = names.clone();
                        repeated = 1
                    }
                    if repeated >= 100 {
                        for name in names {
                            if name.ends_with(".copy") {
                                continue;
                            }
                            let _ = fs::remove_file(lock.join(name));
                        }
                        for name in fs::read_dir(&lock)
                            .into_iter()
                            .flatten()
                            .flatten()
                            .map(|e| e.file_name().to_string_lossy().into_owned())
                            .collect::<Vec<_>>()
                        {
                            let _ = fs::remove_file(lock.join(name));
                        }
                        let _ = fs::remove_dir(&lock);
                        previous.clear();
                        repeated = 0;
                    }
                }
                let _ = fs::remove_dir_all(prep);
                polls += 1;
            }
            Err(e) => {
                let _ = fs::remove_dir_all(prep);
                return Err(AppError::io(e));
            }
        }
        if polls >= 200 || start.elapsed() > Duration::from_secs(10) {
            clean_preparations(dir);
            return Err(AppError::new("busy", "não foi possível pegar a trava"));
        }
        std::thread::sleep(POLL);
    }
}
fn lock_contention(e: &std::io::Error) -> bool {
    matches!(
        e.kind(),
        std::io::ErrorKind::AlreadyExists | std::io::ErrorKind::PermissionDenied
    ) || matches!(e.raw_os_error(), Some(32 | 39 | 145))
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
        if name.starts_with(&format!("{LOCK}."))
            && entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| now.duration_since(t).ok())
                .is_some_and(|age| age > Duration::from_secs(3600))
        {
            let _ = fs::remove_dir_all(entry.path());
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
    for attempt in 0..20 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(AppError::new(
                    "busy",
                    "a trava foi retomada durante a gravação",
                ));
            }
            Err(e) if attempt < 19 && matches!(e.raw_os_error(), Some(5 | 32)) => {
                std::thread::sleep(POLL)
            }
            Err(e) => return Err(AppError::io(e)),
        }
    }
    Err(AppError::new("io", "não foi possível trocar o arquivo"))
}
fn write_plain_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let temp = path.with_extension(format!("tmp-{}", token()));
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(AppError::io)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        f.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(AppError::io)?;
    }
    f.write_all(bytes).map_err(AppError::io)?;
    f.sync_all().map_err(AppError::io)?;
    replace_with_retry(&temp, path)
}

fn blocking<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(AppSettings) -> Result<T> + Send + 'static,
) -> impl std::future::Future<Output = Result<T>> {
    async move {
        let state = app.state::<AppSettings>().inner().clone();
        async_runtime::spawn_blocking(move || f(state))
            .await
            .map_err(AppError::io)?
    }
}
#[tauri::command(async)]
pub async fn app_settings_read(app: AppHandle) -> Result<Value> {
    blocking(app, |s| s.read()).await
}
#[tauri::command(async)]
pub async fn app_settings_version(app: AppHandle) -> Result<Value> {
    blocking(app, |s| s.version()).await
}
#[tauri::command(async)]
pub async fn app_settings_merge(app: AppHandle, set: Option<Value>) -> Result<Value> {
    blocking(app, move |s| {
        s.merge(set.ok_or_else(|| AppError::new("invalid", "set ausente"))?)
    })
    .await
}
#[tauri::command(async)]
pub async fn app_settings_fill(app: AppHandle, set: Option<Value>) -> Result<Value> {
    blocking(app, move |s| {
        s.fill(set.ok_or_else(|| AppError::new("invalid", "set ausente"))?)
    })
    .await
}
#[tauri::command(async)]
pub async fn app_wallpaper_read(app: AppHandle) -> Result<Value> {
    blocking(app, |s| s.wallpaper_read()).await
}
#[tauri::command(async)]
pub async fn app_wallpaper_replace(
    app: AppHandle,
    data: Option<Value>,
    only_if_absent: Option<Value>,
) -> Result<Value> {
    blocking(app, move |s| {
        s.wallpaper_replace(
            data.ok_or_else(|| AppError::new("invalid", "data ausente"))?,
            only_if_absent,
        )
    })
    .await
}
#[tauri::command(async)]
pub async fn app_wallpaper_remove(app: AppHandle) -> Result<Value> {
    blocking(app, |s| s.wallpaper_remove()).await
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
        } else {
            Vec::new()
        };
        if let Some(pad) = spec.get("padTo").and_then(Value::as_u64) {
            out.resize(pad as usize, b' ');
        }
        out
    }
    fn partial_eq(actual: &Value, expected: &Value) -> bool {
        match expected {
            Value::Object(obj) => obj
                .iter()
                .all(|(k, v)| actual.get(k).is_some_and(|a| partial_eq(a, v))),
            Value::Array(want) => actual.as_array().is_some_and(|got| {
                got.len() == want.len() && got.iter().zip(want).all(|(a, b)| partial_eq(a, b))
            }),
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
                input.get("onlyIfAbsent").cloned().unwrap_or(Value::Null),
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
        for case in contract["cases"].as_array().unwrap() {
            let (_dir, settings) = temp();
            if let Some(files) = case["files"].as_object() {
                for (name, spec) in files {
                    if spec.is_null() {
                        continue;
                    }
                    let path = settings.path(name);
                    if let Some(parent) = path.parent() {
                        fs::create_dir_all(parent).unwrap();
                    }
                    fs::write(path, bytes(spec)).unwrap();
                }
            }
            for step in case["steps"].as_array().unwrap() {
                let op = step["op"].as_str().unwrap();
                let input = step.get("input").unwrap_or(&Value::Null);
                let version_before = settings.settings_version().unwrap();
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
                if let Some(marker) = step
                    .get("version")
                    .and_then(Value::as_str)
                    .filter(|v| *v == "same" || *v == "changed")
                {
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
            }
            if let Some(after) = case.get("after").and_then(Value::as_object) {
                for (name, want) in after {
                    let path = settings.path(name);
                    if want.is_null() {
                        assert!(!path.exists(), "{} / {name} deveria faltar", case["name"]);
                        continue;
                    }
                    let got =
                        fs::read(path).unwrap_or_else(|e| panic!("{} / {name}: {e}", case["name"]));
                    if let Some(text) = want.get("text").and_then(Value::as_str) {
                        let mut expected = text.as_bytes().to_vec();
                        if let Some(pad) = want.get("padTo").and_then(Value::as_u64) {
                            expected.resize(pad as usize, b' ')
                        }
                        assert_eq!(got, expected, "{} / {name}", case["name"])
                    }
                    if let Some(json) = want.get("json") {
                        let got: Value = serde_json::from_slice(&got).unwrap();
                        assert_eq!(&got, json, "{} / {name}", case["name"])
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
        clean_preparations_at(dir.path(), SystemTime::now() + Duration::from_secs(3700));
        assert!(!old.exists());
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
        let thread = std::thread::spawn(move || replace_with_retry(&staged, &target));
        std::thread::sleep(Duration::from_millis(100));
        drop(reader);
        thread.join().unwrap().unwrap();
        assert_eq!(fs::read(target).unwrap(), b"novo");
    }
}
