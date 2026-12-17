//! A imagem ou os arquivos da área de transferência, para o Ctrl+V do chat anexar.
//!
//! **Problema.** Colar um arquivo numa página é trabalho do evento `paste` (`clipboardData.files`), e no Windows ele
//! basta. O WebKitGTK, que desenha a janela no Linux, não entrega arquivo nenhum à página: para fechar uma falha do
//! arrastar e soltar, `DataTransfer::allowsFileAccess` passou a devolver sempre falso (WebKit 303434), e o colar foi
//! junto (WebKit 325114). Com uma imagem copiada, o evento chega vazio; com um arquivo, só com o `file://` dele.
//!
//! **Estratégia.** Quando o evento vem assim, a página pede a este comando, que lê pelo GTK, o dono da janela. O
//! conserto do WebKit já foi aceito, mas depende da versão de cada distribuição; com ele, o evento volta a trazer os
//! arquivos e este caminho deixa de ser usado sozinho. Não é o `arboard` (o do plugin do Tauri): no Wayland ele
//! depende de um protocolo que o GNOME não oferece a toda janela.
//!
//! Só sai daqui o que o usuário copiou: a página não diz caminho nenhum. Só arquivo comum, dentro do limite dos
//! anexos. Quem decide o tipo aceito continua sendo o daemon.

use tauri::ipc::Response;

/// Um item colado. Imagem solta não tem nome: a página dá um.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, PartialEq)]
struct Item {
    name: Option<String>,
    bytes: Vec<u8>,
}

/// Tudo num corpo binário, sem base64: o tamanho do índice (u32, little-endian), o índice em JSON
/// (`[{name, size}]`) e os bytes dos itens em seguida. Quem lê é `readNativeClipboard` (`lib/clipboard.ts`).
fn pack(items: &[Item]) -> Vec<u8> {
    let index: Vec<_> = items.iter().map(|i| serde_json::json!({ "name": i.name, "size": i.bytes.len() })).collect();
    let index = serde_json::Value::from(index).to_string();
    let mut out = (index.len() as u32).to_le_bytes().to_vec();
    out.extend(index.as_bytes());
    for item in items {
        out.extend(&item.bytes);
    }
    out
}

/// O que há para anexar na área de transferência; a lista vazia quer dizer nada.
#[tauri::command]
pub async fn clipboard_files(app: tauri::AppHandle) -> Result<Response, String> {
    #[cfg(target_os = "linux")]
    let items = linux::read(app).await?;
    #[cfg(not(target_os = "linux"))]
    let items = {
        let _ = app;
        Vec::new()
    };
    Ok(Response::new(pack(&items)))
}

#[cfg(target_os = "linux")]
mod linux {
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    use av_core::manager::MAX_ATTACHMENT_BYTES;
    use gtk::{gdk, glib};
    use tokio::sync::oneshot;

    use super::Item;

    /// Quantos arquivos um Ctrl+V anexa.
    const MAX_FILES: usize = 20;
    /// O programa de onde a cópia veio é quem entrega os dados, e pode estar travado.
    const WAIT: Duration = Duration::from_secs(10);

    enum Found {
        Files(Vec<PathBuf>),
        Image(Vec<u8>),
        Nothing,
    }

    pub async fn read(app: tauri::AppHandle) -> Result<Vec<Item>, String> {
        let (tx, rx) = oneshot::channel();
        // O GTK só pode ser usado na thread da janela; as leituras são por callback, para não travá-la.
        app.run_on_main_thread(move || ask(tx)).map_err(|e| e.to_string())?;
        let found = tokio::time::timeout(WAIT, rx)
            .await
            .map_err(|_| "a área de transferência não respondeu".to_owned())?
            .unwrap_or(Found::Nothing);
        match found {
            Found::Files(paths) => {
                tauri::async_runtime::spawn_blocking(move || read_files(&paths)).await.map_err(|e| e.to_string())?
            }
            Found::Image(bytes) => Ok(vec![Item { name: None, bytes }]),
            Found::Nothing => Ok(Vec::new()),
        }
    }

    /// Arquivos primeiro; depois o PNG como foi copiado; por fim outro formato de imagem, convertido em PNG.
    fn ask(tx: oneshot::Sender<Found>) {
        gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD).request_uris(move |clipboard, uris| {
            let paths = local_paths(uris.iter().map(|u| u.as_str()));
            if !paths.is_empty() {
                let _ = tx.send(Found::Files(paths));
                return;
            }
            clipboard.request_contents(&gdk::Atom::intern("image/png"), move |clipboard, data| {
                let png = data.data();
                if !png.is_empty() {
                    let _ = tx.send(Found::Image(png));
                    return;
                }
                clipboard.request_image(move |_, image| {
                    let png = image.and_then(|image| image.save_to_bufferv("png", &[]).ok());
                    let _ = tx.send(png.map_or(Found::Nothing, Found::Image));
                });
            });
        });
    }

    /// Só os `file://`: um link copiado do navegador também vem como endereço.
    fn local_paths<'a>(uris: impl Iterator<Item = &'a str>) -> Vec<PathBuf> {
        uris.filter_map(|uri| glib::filename_from_uri(uri).ok()).map(|(path, _)| path).collect()
    }

    /// Pastas ficam de fora, como no arrastar e soltar. Arquivo grande demais recusa tudo, com o motivo.
    fn read_files(paths: &[PathBuf]) -> Result<Vec<Item>, String> {
        let files: Vec<&PathBuf> = paths.iter().filter(|p| p.is_file()).collect();
        if files.len() > MAX_FILES {
            return Err(format!("dá para colar até {MAX_FILES} arquivos por vez"));
        }
        files.into_iter().map(|path| read_file(path)).collect()
    }

    fn read_file(path: &Path) -> Result<Item, String> {
        use std::io::Read;
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let fail = |e: std::io::Error| format!("{name}: {e}");
        let mut bytes = Vec::new();
        std::fs::File::open(path)
            .map_err(fail)?
            .take(MAX_ATTACHMENT_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(fail)?;
        if bytes.len() > MAX_ATTACHMENT_BYTES {
            return Err(format!("{name} passa de {} MB", MAX_ATTACHMENT_BYTES / (1024 * 1024)));
        }
        Ok(Item { name: Some(name), bytes })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn so_endereco_de_arquivo_vira_caminho() {
            let uris = ["https://exemplo.com/a.png", "file:///tmp/foto%20nova.png", "lixo"];
            assert_eq!(local_paths(uris.into_iter()), [PathBuf::from("/tmp/foto nova.png")]);
        }

        #[test]
        fn le_arquivos_pula_pastas_e_recusa_o_grande() {
            let dir = std::env::temp_dir().join(format!("av-clipboard-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let (small, big) = (dir.join("a.txt"), dir.join("b.bin"));
            std::fs::write(&small, "oi").unwrap();
            std::fs::File::create(&big).unwrap().set_len(MAX_ATTACHMENT_BYTES as u64 + 1).unwrap();
            let read = read_files(&[dir.clone(), small.clone()]);
            let refused = read_files(&[small, big]);
            std::fs::remove_dir_all(&dir).unwrap();
            assert_eq!(read.unwrap(), [Item { name: Some("a.txt".into()), bytes: b"oi".to_vec() }]);
            assert!(refused.unwrap_err().starts_with("b.bin passa de"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o_corpo_leva_o_indice_e_os_bytes_em_seguida() {
        let out = pack(&[Item { name: None, bytes: vec![1, 2] }, Item { name: Some("é.txt".into()), bytes: vec![3] }]);
        let size = u32::from_le_bytes(out[..4].try_into().unwrap()) as usize;
        let index: serde_json::Value = serde_json::from_slice(&out[4..4 + size]).unwrap();
        assert_eq!(index, serde_json::json!([{ "name": null, "size": 2 }, { "name": "é.txt", "size": 1 }]));
        assert_eq!(out[4 + size..], [1, 2, 3]);
    }
}
