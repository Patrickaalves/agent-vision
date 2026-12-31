//! O catálogo tem um servidor MCP e um pacote de guias (skill, preset e workflow), montado e assinado pelo `agent-vision-store` com a chave de
//! teste: 1.0.0, 1.1.0 (outra skill e outra versão do servidor) e, no terceiro índice, tudo abaixo da 1.1.0 retirado do ar.

use std::sync::Mutex;

use av_core::Store;
use av_core::connections::ConnectionInput;
use av_core::packages::{Language, Mine, PlannedChange};

use super::super::{Fetch, Source};
use super::*;

const URL: &str = "https://loja.teste/index.json";
const KEY: &str = include_str!("../../../../core/src/packages/fixtures/teste.pub");
const INDEXES: [(&[u8], &str); 3] = [
    (include_bytes!("../fixtures/library/index-1.json"), include_str!("../fixtures/library/index-1.json.minisig")),
    (include_bytes!("../fixtures/library/index-2.json"), include_str!("../fixtures/library/index-2.json.minisig")),
    (include_bytes!("../fixtures/library/index-3.json"), include_str!("../fixtures/library/index-3.json.minisig")),
];

struct Shop {
    dir: tempfile::TempDir,
    manager: Manager,
    packages: Packages,
    on_air: Arc<Mutex<usize>>,
}

impl Shop {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        manager.set_skills_dir(dir.path().join("skills"));
        manager.set_workflows_dir(dir.path().join("workflows"));
        let on_air = Arc::new(Mutex::new(1));
        let now = on_air.clone();
        let fetch: Fetch = Arc::new(move |url, _| {
            let (index, signature) = INDEXES[*now.lock().unwrap() - 1];
            let found = match url.rsplit('/').next().unwrap() {
                "index.json" => index.to_vec(),
                "index.json.minisig" => signature.as_bytes().to_vec(),
                "guia-kit-1.0.0.tar.gz" => include_bytes!("../fixtures/library/guia-kit-1.0.0.tar.gz").to_vec(),
                "guia-kit-1.1.0.tar.gz" => include_bytes!("../fixtures/library/guia-kit-1.1.0.tar.gz").to_vec(),
                "um-mcp-1.0.0.tar.gz" => include_bytes!("../fixtures/library/um-mcp-1.0.0.tar.gz").to_vec(),
                _ => include_bytes!("../fixtures/library/um-mcp-1.1.0.tar.gz").to_vec(),
            };
            Box::pin(async move { Ok(found) })
        });
        let connections = Arc::new(Connections::new(std::time::Duration::from_secs(60), std::time::Duration::from_secs(60)));
        let library = Library { manager: manager.clone(), connections };
        let source = Source { url: Some(URL.into()), keys: vec![KEY.into()] };
        let packages = Packages::new(Some(dir.path().join("packages")), source, semver::Version::new(0, 42, 0), fetch, None, Some(library));
        Self { dir, manager, packages, on_air }
    }

    async fn publish(&self, index: usize) {
        *self.on_air.lock().unwrap() = index;
        self.packages.view(true).await.unwrap();
    }

    async fn wanted(&self, id: &str) -> PackageInstall {
        let view = self.packages.view(false).await.unwrap();
        let seen = view.packages.into_iter().find(|p| p.id == id).unwrap();
        PackageInstall { id: seen.id, sha256: seen.sha256, language: Language::En, replace: Vec::new() }
    }

    async fn install(&self, id: &str) -> InstalledPackage {
        self.packages.install(&self.wanted(id).await).await.unwrap()
    }

    async fn installed(&self) -> Vec<(String, String, Vec<String>)> {
        self.packages.installed().await.unwrap().into_iter().map(|p| (p.id, p.version, p.edited)).collect()
    }
}

#[tokio::test]
async fn le_o_plano_instala_atualiza_e_remove_os_guias() {
    let shop = Shop::new();
    let wanted = shop.wanted("guia-kit").await;
    let plan = shop.packages.plan(&wanted).await.unwrap();
    assert_eq!(plan.items.iter().map(|p| (p.target.as_str(), p.change)).collect::<Vec<_>>(), [("adr", PlannedChange::Create), ("Author", PlannedChange::Create), ("ler", PlannedChange::Create)]);
    assert_eq!(plan.items[0].files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["SKILL.md", "refs/modelo.md"]);
    assert!(shop.installed().await.is_empty() && shop.manager.skills().unwrap().is_empty(), "o plano não muda nada");

    let record = shop.install("guia-kit").await;
    assert_eq!(record.placed.len(), 3);
    assert_eq!(shop.manager.skill("adr").unwrap().files, ["refs/modelo.md"]);
    assert_eq!(shop.installed().await, [("guia-kit".into(), "1.0.0".into(), vec![])]);

    shop.manager.save_skill("adr", Some("---\ndescription: minha\n---\n"), None).unwrap();
    assert_eq!(shop.installed().await[0].2, ["adr"]);
    shop.publish(2).await;
    assert!(shop.packages.view(false).await.unwrap().packages.iter().any(|p| p.id == "guia-kit" && p.update));
    let mut wanted = shop.wanted("guia-kit").await;
    assert_eq!(shop.packages.plan(&wanted).await.unwrap().items[0].mine, Some(Mine::Edited));
    shop.packages.install(&wanted).await.unwrap();
    assert!(shop.manager.skill_content("adr").unwrap().contains("minha"));
    assert_eq!(shop.installed().await, [("guia-kit".into(), "1.1.0".into(), vec!["adr".into()])]);
    wanted.replace = vec!["adr".into()];
    shop.packages.install(&wanted).await.unwrap();
    assert!(shop.manager.skill_content("adr").unwrap().contains("Dois"));

    shop.packages.remove("guia-kit").await.unwrap();
    assert!(shop.installed().await.is_empty() && shop.manager.skills().unwrap().is_empty() && shop.manager.workflows().unwrap().is_empty());
    assert!(!shop.dir.path().join("packages/guia-kit").exists());
}

#[tokio::test]
async fn o_servidor_retirado_do_ar_desliga_e_a_versao_nova_o_libera() {
    let shop = Shop::new();
    shop.install("um-mcp").await;
    shop.install("guia-kit").await;
    let on = |shop: &Shop| ConnectionInput { enabled: true, ..shop.manager.connection("um").unwrap().input() };
    assert!(!shop.manager.connection("um").unwrap().enabled);
    shop.manager.save_connection(Some("um"), on(&shop)).unwrap();

    shop.publish(3).await;
    let c = shop.manager.connection("um").unwrap();
    assert_eq!((c.enabled, c.blocked.as_deref()), (false, Some("mandava ler o .env")));
    assert!(shop.manager.save_connection(Some("um"), on(&shop)).is_err());
    assert!(shop.manager.skills().unwrap().is_empty());
    assert!(shop.packages.installed().await.unwrap().iter().all(|p| p.revoked.is_some()));

    shop.install("um-mcp").await;
    shop.manager.save_connection(Some("um"), on(&shop)).unwrap();
    shop.install("guia-kit").await;
    assert_eq!(shop.manager.skills().unwrap().len(), 1);
}

#[tokio::test]
async fn quem_apagou_tudo_nao_tem_mais_o_pacote_e_pode_instalar_de_novo() {
    let shop = Shop::new();
    shop.install("um-mcp").await;
    shop.manager.delete_connection("um").unwrap();
    assert!(shop.installed().await.is_empty());
    assert!(!shop.packages.view(false).await.unwrap().packages.iter().any(|p| p.installed.is_some()));
    shop.install("um-mcp").await;
    assert_eq!(shop.manager.connections().unwrap().len(), 1);
}

/// O catálogo é outro desde que a pessoa leu, ou o que ela pediu não tem texto a mostrar.
#[tokio::test]
async fn so_instala_o_que_a_pessoa_leu() {
    let shop = Shop::new();
    let old = shop.wanted("guia-kit").await;
    shop.publish(2).await;
    for refused in [shop.packages.plan(&old).await.map(|_| ()), shop.packages.install(&old).await.map(|_| ())] {
        assert!(matches!(refused, Err(StoreError::Conflict(_))));
    }
    let wanted = shop.wanted("guia-kit").await;
    assert!(matches!(shop.packages.try_out(&wanted.package()).await, Err(StoreError::Conflict(_))));
}
