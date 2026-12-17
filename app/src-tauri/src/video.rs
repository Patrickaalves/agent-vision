//! Aceleração de vídeo da janela no Linux (Configurações → Geral), o DMA-BUF do WebKitGTK.
//!
//! O WebKit lê `WEBKIT_DISABLE_DMABUF_RENDERER` uma vez, ao criar a janela. Por isso a escolha não fica com as
//! preferências da tela (`localStorage`), que só existem depois disso: é um arquivo na pasta de dados, lido no começo
//! do `main`, e vale na próxima abertura. O arquivo só existe com a aceleração desligada. O que o usuário definiu no
//! ambiente tem a vez, e a tela avisa que é ele que está valendo.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const KEY: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// Como esta janela abriu. Vazio fora do Linux, onde a opção não existe.
static STARTED: OnceLock<Started> = OnceLock::new();

#[derive(Clone, Copy, Debug, PartialEq)]
struct Started {
    active: bool,
    from_env: bool,
}

#[derive(serde::Serialize)]
pub struct VideoAcceleration {
    /// O que está salvo e vale na próxima abertura.
    enabled: bool,
    /// O que vale nesta janela.
    active: bool,
    /// A variável de ambiente decidiu, e a escolha salva não conta.
    from_env: bool,
}

fn off_file() -> PathBuf {
    av_daemon::default_db_path().with_file_name("video-acceleration-off")
}

/// Para o WebKit, a variável desliga com qualquer valor diferente de `0`.
fn decide(env: Option<&str>, saved_off: bool) -> Started {
    match env {
        Some(value) => Started { active: value == "0", from_env: true },
        None => Started { active: !saved_off, from_env: false },
    }
}

/// No começo do `main`, antes de qualquer outra thread existir: define uma variável de ambiente.
#[cfg(target_os = "linux")]
pub fn apply() {
    let env = std::env::var_os(KEY).map(|value| value.to_string_lossy().into_owned());
    let started = decide(env.as_deref(), off_file().exists());
    if !started.active && !started.from_env {
        // SAFETY: início do main, antes de qualquer outra thread existir.
        unsafe { std::env::set_var(KEY, "1") };
    }
    let _ = STARTED.set(started);
}

fn save(file: &Path, enabled: bool) -> std::io::Result<()> {
    if !enabled {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        return std::fs::write(file, "");
    }
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[tauri::command]
pub fn video_acceleration() -> Option<VideoAcceleration> {
    let Started { active, from_env } = *STARTED.get()?;
    Some(VideoAcceleration { enabled: !off_file().exists(), active, from_env })
}

#[tauri::command]
pub fn set_video_acceleration(enabled: bool) -> Result<Option<VideoAcceleration>, String> {
    save(&off_file(), enabled).map_err(|e| e.to_string())?;
    Ok(video_acceleration())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ambiente_tem_a_vez_sobre_a_escolha_salva() {
        assert_eq!(decide(None, false), Started { active: true, from_env: false });
        assert_eq!(decide(None, true), Started { active: false, from_env: false });
        assert_eq!(decide(Some("0"), true), Started { active: true, from_env: true });
        assert_eq!(decide(Some("1"), false), Started { active: false, from_env: true });
    }

    #[test]
    fn salvar_cria_e_apaga_o_arquivo() {
        let dir = std::env::temp_dir().join(format!("av-video-{}", std::process::id()));
        let file = dir.join("video-acceleration-off");
        save(&file, true).unwrap();
        save(&file, false).unwrap();
        assert!(file.exists());
        save(&file, true).unwrap();
        assert!(!file.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
