//! Pontes: integrações nativas do daemon que só valem com o plugin oficial delas (ADR 0062).
//!
//! Uma ponte é um plugin do catálogo oficial cujo trabalho de verdade o daemon faz: o pacote traz o
//! manifesto, as configurações e, quando há escolha, o plano (`integration/resolve`, ver
//! [`super::integration`]); o login, o executável, a URL e o escopo continuam no daemon. Instalar e aprovar o
//! pacote liga a integração; desligar o plugin a desliga.
//!
//! - **[`BRIDGES`] é a lista única.** Catálogo ([`official`]), aprovação (`registry::requires_approval`),
//!   hospedeiro e portão perguntam aqui, nunca por um id escrito no código. Integração nova que vira plugin é
//!   uma linha em [`BRIDGES`], a pasta em `plugins/<id>` e a checagem [`Gate::enabled`] no código nativo dela
//!   (passo a passo em `docs/contribuir/adicionar-ponte.md`).
//! - **Só o pacote idêntico ao embutido.** Um id igual não basta: o resumo SHA-256 da pasta tem que ser o do
//!   pacote do catálogo compilado ([`official`]), inclusive os modos dos arquivos.
//! - **O portão é uma foto em memória** ([`Gate`]), refeita a cada reconciliação do hospedeiro
//!   (`Hosts::sync`): o código nativo consulta sem ir ao banco nem esperar. Com o sandbox indisponível nenhum
//!   plugin roda, então nenhuma ponte vale.
//! - **Windows (e os testes) ficam no nativo** ([`Gate::native`]): sem sandbox, os plugins não rodam lá, e
//!   as integrações continuam como sempre foram, sem pedir o pacote.

use std::collections::HashSet;
use std::sync::{Arc, RwLock};

use serde::Serialize;

/// Uma integração do daemon que vira plugin oficial.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Bridge {
    /// O id do plugin no catálogo (a pasta em `plugins/`).
    pub id: &'static str,
    /// O pacote responde `integration/resolve` com o plano das ferramentas (transportes, instruções,
    /// catálogo): só ai-memory e Code Index, que têm mais de um caminho até o serviço.
    pub resolves: bool,
}

/// As pontes oficiais. A ordem é a da tela.
pub(crate) const BRIDGES: &[Bridge] = &[
    Bridge { id: "ai-memory", resolves: true },
    Bridge { id: "code-index", resolves: true },
    Bridge { id: "azure-devops", resolves: false },
    Bridge { id: "github", resolves: false },
    Bridge { id: "argocd", resolves: false },
    Bridge { id: "aws-logs", resolves: false },
    Bridge { id: "opensearch", resolves: false },
    Bridge { id: "postman", resolves: false },
    Bridge { id: "dify", resolves: false },
    Bridge { id: av_core::local_hub::PROFILE, resolves: false },
];

/// Ids das pontes, com nome, para o código nativo não escrever o texto à mão.
pub(crate) mod id {
    pub(crate) const AI_MEMORY: &str = "ai-memory";
    pub(crate) const CODE_INDEX: &str = "code-index";
    pub(crate) const AZURE_DEVOPS: &str = "azure-devops";
    pub(crate) const GITHUB: &str = "github";
    pub(crate) const ARGOCD: &str = "argocd";
    pub(crate) const AWS_LOGS: &str = "aws-logs";
    pub(crate) const OPENSEARCH: &str = "opensearch";
    pub(crate) const POSTMAN: &str = "postman";
    pub(crate) const DIFY: &str = "dify";
    // O Local Hub é ligado no core, pelo id dele (`av_core::local_hub::PROFILE`).
}

pub(crate) fn get(id: &str) -> Option<&'static Bridge> {
    BRIDGES.iter().find(|b| b.id == id)
}

pub(crate) fn is_bridge(id: &str) -> bool {
    get(id).is_some()
}

/// O pacote aprovado é o do catálogo embutido, arquivo por arquivo (com os modos). Só para pontes.
pub(crate) fn official(id: &str, digest: Option<&str>) -> bool {
    is_bridge(id) && digest.is_some() && super::catalog::digest(id).as_deref() == digest
}

/// O conector de Ambientes e a ponte que o liga.
pub(crate) fn connector(connector: av_core::environments::Connector) -> &'static str {
    use av_core::environments::Connector;
    match connector {
        Connector::Argocd => id::ARGOCD,
        Connector::Aws => id::AWS_LOGS,
        Connector::Opensearch => id::OPENSEARCH,
        Connector::Postman => id::POSTMAN,
    }
}

/// A fonte embutida de work items e a ponte que a liga.
pub(crate) fn provider(provider: av_core::integrations::Provider) -> &'static str {
    use av_core::integrations::Provider;
    match provider {
        Provider::Github => id::GITHUB,
        Provider::AzureDevops => id::AZURE_DEVOPS,
    }
}

/// Uma ponte como `GET /api/system` mostra.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct BridgeState {
    pub id: &'static str,
    pub enabled: bool,
}

/// As pontes ligadas agora. Barato de clonar; o hospedeiro escreve, o resto só lê.
#[derive(Clone)]
pub(crate) struct Gate {
    native: bool,
    on: Arc<RwLock<HashSet<&'static str>>>,
}

impl Gate {
    /// `native`: todas valem sem plugin (Windows e testes).
    pub(crate) fn new(native: bool) -> Self {
        Self { native, on: Arc::default() }
    }

    pub(crate) fn native(&self) -> bool {
        self.native
    }

    /// A integração `id` pode rodar. Id que não é ponte nunca vale: o erro aparece no primeiro teste.
    pub(crate) fn enabled(&self, id: &str) -> bool {
        debug_assert!(is_bridge(id), "{id} não está em BRIDGES");
        is_bridge(id) && (self.native || self.on.read().unwrap_or_else(|e| e.into_inner()).contains(id))
    }

    /// Troca a foto: os ids aprovados com o pacote oficial, se o sandbox está pronto.
    pub(crate) fn set<'a>(&self, approved: impl IntoIterator<Item = &'a str>) {
        let on: HashSet<&'static str> = approved.into_iter().filter_map(|id| get(id).map(|b| b.id)).collect();
        *self.on.write().unwrap_or_else(|e| e.into_inner()) = on;
    }

    pub(crate) fn states(&self) -> Vec<BridgeState> {
        BRIDGES.iter().map(|b| BridgeState { id: b.id, enabled: self.enabled(b.id) }).collect()
    }
}

/// O texto de erro de uma integração desligada, igual em todo lugar (o app reconhece pelo começo).
pub(crate) fn disabled(id: &str) -> String {
    format!("plugin {id} desligado: instale e aprove o plugin oficial {id} em Configurações → Plugins")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toda_ponte_tem_pacote_no_catalogo_oficial() {
        let catalog = super::super::catalog::list();
        for bridge in BRIDGES {
            assert!(
                catalog["plugins"].as_array().unwrap().iter().any(|p| p["id"] == bridge.id),
                "plugins/{} falta no catálogo",
                bridge.id
            );
            assert!(super::super::catalog::digest(bridge.id).is_some(), "{}", bridge.id);
        }
    }

    #[test]
    fn portao_so_liga_pontes_aprovadas_ou_nativo() {
        let gate = Gate::new(false);
        assert!(!gate.enabled(id::DIFY));
        gate.set(["dify", "todo"]);
        assert!(gate.enabled(id::DIFY));
        assert!(!gate.enabled(id::GITHUB));
        gate.set([]);
        assert!(!gate.enabled(id::DIFY));
        assert!(Gate::new(true).enabled(id::GITHUB));
        assert_eq!(Gate::new(true).states().len(), BRIDGES.len());
    }

    #[test]
    fn pacote_diferente_do_embutido_nao_e_oficial() {
        let real = super::super::catalog::digest(id::DIFY);
        assert!(official(id::DIFY, real.as_deref()));
        assert!(!official(id::DIFY, Some("sha256:00")));
        assert!(!official(id::DIFY, None));
        assert!(!official("todo", super::super::catalog::digest("todo").as_deref()));
    }
}
