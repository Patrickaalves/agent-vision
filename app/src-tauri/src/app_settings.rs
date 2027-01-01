//! Comandos Tauri para as preferências e a foto compartilhadas.
//!
//! A lógica de arquivo fica em [`store`], sem dependência do Tauri para poder ser testada
//! isoladamente. Todos os comandos executam leitura e gravação em `spawn_blocking` e são
//! registrados dentro de `only_ui` em `main.rs`.

mod store;

use serde_json::Value;
use tauri::{AppHandle, Manager, async_runtime};

use store::AppError;
pub use store::AppSettings;

type Result<T> = std::result::Result<T, AppError>;

async fn blocking<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(AppSettings) -> Result<T> + Send + 'static,
) -> Result<T> {
    let state = app.state::<AppSettings>().inner().clone();
    async_runtime::spawn_blocking(move || f(state))
        .await
        .map_err(AppError::io)?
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
