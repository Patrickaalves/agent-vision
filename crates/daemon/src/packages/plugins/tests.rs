//! O catálogo é o de um plugin mínimo com o id de um que o app já trouxe (`todo`), montado e assinado pelo `agent-vision-store` com a chave
//! de teste: 1.0.0, 1.1.0 (pede o mesmo), 2.0.0 (passa a pedir rede) e, no quarto índice, tudo abaixo da 2.0.0 retirado do ar.

use std::sync::Mutex;

use av_core::Store;
use av_core::packages::{PackageInstall, PackageRef, StorePackage};

use super::super::{Fetch, Source};
use super::*;
use crate::plugins::host::HostOptions;
use crate::plugins::registry::{EnableRequest, PluginStatus};

const URL: &str = "https://loja.teste/index.json";
const KEY: &str = include_str!("../../../../core/src/packages/fixtures/teste.pub");
const INDEXES: [(&[u8], &str); 4] = [
    (include_bytes!("../fixtures/plugin/index-1.json"), include_str!("../fixtures/plugin/index-1.json.minisig")),
    (include_bytes!("../fixtures/plugin/index-2.json"), include_str!("../fixtures/plugin/index-2.json.minisig")),
    (include_bytes!("../fixtures/plugin/index-3.json"), include_str!("../fixtures/plugin/index-3.json.minisig")),
    (include_bytes!("../fixtures/plugin/index-4.json"), include_str!("../fixtures/plugin/index-4.json.minisig")),
];

struct Shop {
    dir: tempfile::TempDir,
    registry: Arc<Registry>,
    manager: Manager,
    packages: Packages,
    /// Qual índice está no ar.
    on_air: Arc<Mutex<usize>>,
}

impl Shop {
    /// `None` numa máquina sem o interpretador do plugin de teste: lá o manifesto não resolve.
    fn new() -> Option<Self> {
        if !cfg!(windows) && !Path::new("/usr/bin/python3").is_file() {
            return None;
        }
        let dir = tempfile::tempdir().unwrap();
        let registry = Arc::new(Registry::new(Some(dir.path().join("plugins"))));
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        let hosts = Hosts::new(registry.clone(), manager.clone(), None, HostOptions::default());
        let on_air = Arc::new(Mutex::new(1));
        let now = on_air.clone();
        let fetch: Fetch = Arc::new(move |url, _| {
            let (index, signature) = INDEXES[*now.lock().unwrap() - 1];
            let found = match url.as_str() {
                URL => index.to_vec(),
                url if url.ends_with(".minisig") => signature.as_bytes().to_vec(),
                url if url.ends_with("1.0.0.tar.gz") => include_bytes!("../fixtures/plugin/todo-plugin-1.0.0.tar.gz").to_vec(),
                url if url.ends_with("1.1.0.tar.gz") => include_bytes!("../fixtures/plugin/todo-plugin-1.1.0.tar.gz").to_vec(),
                _ => include_bytes!("../fixtures/plugin/todo-plugin-2.0.0.tar.gz").to_vec(),
            };
            Box::pin(async move { Ok(found) })
        });
        let plugins = Plugins { registry: registry.clone(), manager: manager.clone(), hosts };
        let source = Source { url: Some(URL.into()), keys: vec![KEY.into()] };
        let packages = Packages::new(Some(dir.path().join("packages")), source, semver::Version::new(0, 41, 0), fetch, Some(plugins), None);
        Some(Self { dir, registry, manager, packages, on_air })
    }

    async fn publish(&self, index: usize) -> StorePackage {
        *self.on_air.lock().unwrap() = index;
        self.packages.view(true).await.unwrap().packages.remove(0)
    }

    async fn install(&self) -> Result<InstalledPackage> {
        let seen = self.packages.view(false).await.unwrap().packages.remove(0);
        self.packages.install(&PackageInstall { id: seen.id, sha256: seen.sha256, language: Default::default(), replace: Vec::new() }).await
    }

    fn folder(&self) -> std::path::PathBuf {
        self.dir.path().join("plugins/todo")
    }

    fn status(&self) -> PluginStatus {
        self.registry.get(&self.manager, "todo").unwrap().status
    }

    fn enable(&self) {
        let info = self.registry.get(&self.manager, "todo").unwrap();
        let manifest = info.manifest.unwrap();
        let request = serde_json::json!({
            "network": manifest.permissions.network, "scopes": manifest.permissions.scopes, "command": manifest.command, "digest": info.digest,
            "windows_trusted": cfg!(windows),
        });
        self.registry.enable(&self.manager, "todo", serde_json::from_value::<EnableRequest>(request).unwrap()).unwrap();
    }

    async fn only(&self) -> InstalledPackage {
        let mut installed = self.packages.installed().await.unwrap();
        assert_eq!(installed.len(), 1, "{installed:?}");
        installed.remove(0)
    }
}

#[tokio::test]
async fn instala_desligado_na_pasta_dos_plugins_e_remove_com_os_dados() {
    let Some(shop) = Shop::new() else { return };
    let record = shop.install().await.unwrap();
    assert_eq!((record.version.as_str(), shop.status()), ("1.0.0", PluginStatus::Disabled));
    assert!(shop.folder().join("main.py").is_file() && !shop.folder().join("package.yaml").exists());
    let kept: Vec<_> = std::fs::read_dir(shop.dir.path().join("packages/todo-plugin")).unwrap().flatten().map(|e| e.file_name()).collect();
    assert!(!kept.iter().any(|name| name == "files") || std::fs::read_dir(shop.dir.path().join("packages/todo-plugin/files")).unwrap().next().is_none(), "o código mora só na pasta dos plugins");
    assert!(matches!(shop.packages.try_out(&PackageRef { id: record.id.clone(), sha256: record.sha256 }).await, Err(StoreError::Conflict(why)) if why.contains("prévia")));

    shop.enable();
    std::fs::write(shop.folder().join("data/notas.db"), "tudo").unwrap();
    shop.packages.remove("todo-plugin").await.unwrap();
    assert!(!shop.folder().exists() && !shop.dir.path().join("packages/todo-plugin").exists());
    assert!(shop.packages.installed().await.unwrap().is_empty());
    // Instalado de novo, ele não volta ligado por uma aprovação antiga.
    shop.install().await.unwrap();
    assert_eq!(shop.status(), PluginStatus::Disabled);
}

#[tokio::test]
async fn atualiza_com_os_dados_e_so_pede_aprovacao_de_novo_se_ele_pede_mais() {
    let Some(shop) = Shop::new() else { return };
    shop.install().await.unwrap();
    shop.enable();
    std::fs::write(shop.folder().join("data/notas.db"), "tudo").unwrap();

    assert!(shop.publish(2).await.update);
    assert_eq!(shop.install().await.unwrap().version, "1.1.0");
    assert_eq!(std::fs::read_to_string(shop.folder().join("data/notas.db")).unwrap(), "tudo");
    // Sem sandbox (Windows), cada versão que chega pela rede pede a confiança outra vez.
    assert_eq!(shop.status(), if cfg!(windows) { PluginStatus::NeedsApproval } else { PluginStatus::Enabled });
    assert!(!shop.publish(2).await.update && !shop.only().await.modified);

    assert!(shop.publish(3).await.update);
    shop.install().await.unwrap();
    assert_eq!(shop.status(), PluginStatus::NeedsApproval, "a 2.0.0 passou a pedir rede");
    assert_eq!(std::fs::read_to_string(shop.folder().join("data/notas.db")).unwrap(), "tudo");
}

#[tokio::test]
async fn pasta_mexida_nao_e_trocada() {
    let Some(shop) = Shop::new() else { return };
    shop.install().await.unwrap();
    std::fs::write(shop.folder().join("main.py"), "# meu").unwrap();
    assert!(!shop.publish(2).await.update, "não oferece o que não vai fazer");
    assert!(shop.only().await.modified);
    assert!(matches!(shop.install().await, Err(StoreError::Conflict(why)) if why.contains("não está como a loja a instalou")));
    assert_eq!(std::fs::read_to_string(shop.folder().join("main.py")).unwrap(), "# meu");
}

#[tokio::test]
async fn um_plugin_de_fora_com_o_mesmo_nome_fica_como_esta() {
    let Some(shop) = Shop::new() else { return };
    std::fs::create_dir_all(shop.folder()).unwrap();
    std::fs::write(shop.folder().join("plugin.toml"), "id = \"todo\"").unwrap();
    assert_eq!(shop.publish(1).await.installed, None);
    assert!(matches!(shop.install().await, Err(StoreError::Conflict(_))));
    assert_eq!(std::fs::read_to_string(shop.folder().join("plugin.toml")).unwrap(), "id = \"todo\"");
}

#[tokio::test]
async fn o_que_veio_com_o_app_passa_para_a_loja_sem_perder_nada() {
    let Some(shop) = Shop::new() else { return };
    // O último My TODO que o app instalou, byte a byte.
    let package = flate2::read::GzDecoder::new(include_bytes!("../fixtures/plugin/todo-do-app-0.3.0.tar.gz").as_slice());
    tar::Archive::new(package).unpack(shop.dir.path().join("plugins")).unwrap();
    std::fs::create_dir(shop.folder().join("data")).unwrap();
    std::fs::write(shop.folder().join("data/todo.db"), "tudo").unwrap();
    let seen = shop.publish(1).await;
    let have = shop.only().await;
    assert_eq!((seen.installed, seen.update, have.sha256.as_str(), have.modified), (Some(have.version.clone()), true, "", false));

    assert_eq!(shop.install().await.unwrap().version, "1.0.0");
    assert_eq!(std::fs::read_to_string(shop.folder().join("data/todo.db")).unwrap(), "tudo");
    assert!(!shop.only().await.sha256.is_empty(), "agora é a loja que cuida dele");
}

#[tokio::test]
async fn retirado_do_ar_desliga_e_nao_liga_de_novo() {
    let Some(shop) = Shop::new() else { return };
    shop.install().await.unwrap();
    shop.enable();
    assert_eq!(shop.packages.revoked_plugin("todo").await, None);
    shop.publish(4).await;
    assert_eq!(shop.status(), PluginStatus::Disabled);
    assert_eq!(shop.packages.revoked_plugin("todo").await.as_deref(), Some("apagava as notas"));
    assert!(shop.folder().join("main.py").is_file(), "nada é apagado");
    // A versão corrigida instala por cima, e aí dá para ligar.
    shop.install().await.unwrap();
    assert_eq!(shop.packages.revoked_plugin("todo").await, None);
}

#[tokio::test]
async fn o_manifesto_precisa_ser_o_que_a_loja_mostrou() {
    let Some(shop) = Shop::new() else { return };
    let files = BTreeMap::from([
        ("plugin.toml".to_owned(), b"id = \"todo\"\nname = \"Todo\"\nversion = \"1.0.0\"\napi = 1\ncommand = [\"/usr/bin/python3\", \"../main.py\"]\n[permissions]\nnetwork = true\n".to_vec()),
        ("main.py".to_owned(), Vec::new()),
    ]);
    let asks = |network| av_core::packages::plugin::PluginAsks { network, scopes: vec![], max_autonomy: None, command: vec!["/usr/bin/python3".into(), "../main.py".into()] };
    for (what, version, asked) in [("pede rede às escondidas", "1.0.0", asks(false)), ("outra versão", "1.0.1", asks(true))] {
        assert!(matches!(shop.registry.install_from_store(&shop.manager, "todo", version, &files, &asked, None), Err(PluginError::Invalid(_))), "{what}");
        assert!(!shop.folder().exists(), "{what}");
    }
    assert!(matches!(shop.registry.install_from_store(&shop.manager, "github", "1.0.0", &files, &asks(true), None), Err(PluginError::Embedded(_))));
    shop.registry.install_from_store(&shop.manager, "todo", "1.0.0", &files, &asks(true), None).unwrap();
}

#[test]
fn a_pasta_data_nao_vem_no_pacote() {
    let item: PackageItem = serde_json::from_value(serde_json::json!({
        "id": "x", "name": { "pt": "X", "en": "X" }, "type": "plugin", "path": "plugin",
        "asks": { "network": false, "scopes": [], "max_autonomy": null, "command": ["/usr/bin/python3"] },
    }))
    .unwrap();
    let pack = |names: &[&str]| names.iter().map(|name| ((*name).to_owned(), Vec::new())).collect::<Files>();
    assert_eq!(files(&item, pack(&["package.yaml", "plugin/plugin.toml", "plugin/a/b.py", "pluginx/c"])).unwrap().into_keys().collect::<Vec<_>>(), ["a/b.py", "plugin.toml"]);
    assert!(files(&item, pack(&["plugin/plugin.toml", "plugin/data/x.db"])).is_err());
    assert!(files(&item, pack(&["plugin/main.py"])).is_err());
}
