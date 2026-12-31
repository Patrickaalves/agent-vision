//! O item `plugin`: o que o catálogo conta de um plugin antes de ele ser baixado. Quem confere que o `plugin.toml` diz o mesmo, instala e
//! pede a aprovação é o daemon; nada aqui dá permissão.

use serde::{Deserialize, Serialize};

use crate::Autonomy;

/// O que o plugin pede. Um pedido que esta versão não conhece tira o pacote da lista: não dá para mostrar o que não se entende.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "core.ts")]
pub struct PluginAsks {
    pub network: bool,
    /// Escopos da API, em ordem e sem repetir.
    pub scopes: Vec<String>,
    pub max_autonomy: Option<Autonomy>,
    pub command: Vec<String>,
}

/// O que ele acrescenta ao app. Serve só para a tela.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PluginOffers {
    /// Ferramentas para os agents.
    #[serde(default)]
    pub tools: bool,
    /// Recebe as mudanças das tarefas.
    #[serde(default)]
    pub events: bool,
    /// O nome de cada tela.
    #[serde(default)]
    pub screens: Vec<String>,
    /// O ícone da primeira tela, com o nome que o manifesto usa.
    #[serde(default)]
    pub icon: Option<String>,
}

fn line(text: &str, most: usize) -> bool {
    !text.is_empty() && text.chars().count() <= most && !text.chars().any(char::is_control)
}

impl PluginAsks {
    pub(super) fn check(&self) -> Result<(), String> {
        if self.command.is_empty() || self.command.len() > 16 || !self.command.iter().all(|part| line(part, 200)) {
            return Err("comando inválido".into());
        }
        let scope = |scope: &String| line(scope, 60) && scope.bytes().all(|b| b.is_ascii_lowercase() || matches!(b, b':' | b'_'));
        if self.scopes.len() > 64 || !self.scopes.iter().all(scope) || !self.scopes.is_sorted_by(|a, b| a < b) {
            return Err("escopos inválidos ou fora de ordem".into());
        }
        Ok(())
    }
}

impl PluginOffers {
    pub(super) fn check(&self) -> Result<(), String> {
        let icon = self.icon.as_ref().is_none_or(|icon| line(icon, 40));
        if icon && self.screens.len() <= 20 && self.screens.iter().all(|screen| line(screen, 80)) { Ok(()) } else { Err("telas inválidas".into()) }
    }
}
