//! O plano que a pessoa confirma e o registro do que ficou instalado (tabela `installed_apps`, `store/apps.rs`).
//!
//! - **O plano** ([`AppPlan`]) é montado pelo daemon depois de baixar e conferir tudo: os apps na ordem de instalação
//!   (dependências primeiro), o que cada um traz ([`PlannedItem`]) e o que pede (permissões, teto de autonomia,
//!   segredos só pelo nome, `config`). O [`plan_hash`] cobre tudo isso e os hashes dos arquivos: instalar exige o
//!   mesmo hash e o id digitado, então o consentimento fica preso ao conteúdo exato que a tela mostrou.
//! - **O registro** ([`InstalledApp`]) guarda a versão, o hash do manifesto, a origem, o hash original de cada arquivo
//!   e o que foi criado ([`CreatedItem`], com o hash do objeto criado). A remoção só apaga o que ainda tem esse hash:
//!   o que a pessoa editou fica, com o aviso no resultado ([`RemoveReport`]).

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::TrustLevel;
use super::manifest::{ConfigField, Permissions};
use crate::model::Autonomy;

/// O que a instalação cria no agent-vision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum CreatedKind {
    /// Na biblioteca, sem valer em lugar nenhum.
    Skill,
    Preset,
    /// Desligada.
    Connection,
    Template,
    /// O arquivo, com a aprovação pedida.
    Workflow,
    /// A tela declarativa, em `<dados>/apps/screens/<fonte>/<app>/<id>.yaml`.
    Screen,
}

/// Algo que a instalação criou.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct CreatedItem {
    pub kind: CreatedKind,
    /// O item do manifesto (`skill/gh-pr`).
    pub item: String,
    /// Como achar o objeto: o nome da skill ou da conexão, o id do preset ou do modelo, o caminho do workflow.
    pub target: String,
    /// O nome para mostrar (o do preset, o do modelo, o caminho do workflow).
    pub label: String,
    /// O hash do objeto como a instalação o deixou ([`object_hash`], ou o da pasta da skill e o do arquivo).
    pub sha256: String,
    /// A aprovação pedida para o workflow, revogada na remoção.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub approval: Option<Uuid>,
}

/// Um arquivo do app, com o hash conferido contra o índice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct InstalledFile {
    /// Relativo à base da fonte.
    pub path: String,
    pub sha256: String,
}

/// Um app instalado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct InstalledApp {
    pub id: Uuid,
    pub source: String,
    pub app: String,
    pub version: String,
    pub name: String,
    /// SHA-256 do `app.yaml`, como no índice.
    pub manifest_sha256: String,
    /// O nível da fonte na hora de instalar.
    pub trust: TrustLevel,
    /// O projeto onde os workflows foram gravados; `None` na pasta de dados.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project: Option<Uuid>,
    /// O app que pediu este (`requires` ou pacote); `None` quando foi a pessoa.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub required_by: Option<String>,
    pub plan_hash: String,
    pub installed_at: DateTime<Utc>,
    pub created: Vec<CreatedItem>,
    pub files: Vec<InstalledFile>,
    /// O consentimento do app gravado nas aprovações (`kind: app`), revogado na remoção.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub approval: Option<Uuid>,
    /// Os nomes no cofre dos segredos que o app pede (`<fonte>/<app>/<id>`), sem valor: o cofre os mostra como
    /// usados pelo app.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub secrets: Vec<String>,
    /// Os valores de `config` (nunca segredo) informados na instalação, já com os padrões do manifesto. As telas do
    /// app os mostram.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub config: BTreeMap<String, String>,
    /// Os hosts de `permissions.network`, em minúsculas: os únicos que os links das telas do app podem abrir.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hosts: Vec<String>,
}

/// O que um item do manifesto vai virar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PlannedItem {
    /// `<tipo>/<id>` do manifesto.
    pub item: String,
    /// O que é criado; `None` para o que só é mostrado (guia de ferramenta, plugin, pacote).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub becomes: Option<CreatedKind>,
    /// O nome ou o caminho que o objeto vai ter.
    pub target: String,
    /// Como ele chega, em dado (não texto de tela): `off` (conexão desligada), `unmarked` (skill sem valer),
    /// `capped` (autonomia limitada ao teto), `needs_approval` (workflow), `guide` (ferramenta), `plugin`.
    pub state: String,
    /// A autonomia com que o preset ou o modelo chega, já no teto.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub autonomy: Option<Autonomy>,
}

/// Um segredo pedido, só pelo nome (o valor vai ao cofre, fora do plano).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PlannedSecret {
    pub id: String,
    pub label: String,
    /// O nome no cofre: `<fonte>/<app>/<id>`.
    pub vault: String,
    pub required: bool,
}

/// Um app do plano.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PlannedApp {
    pub source: String,
    pub app: String,
    pub version: String,
    pub name: String,
    pub summary: String,
    pub trust: TrustLevel,
    pub manifest_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub required_by: Option<String>,
    pub items: Vec<PlannedItem>,
    /// O que o app pede.
    pub permissions: Permissions,
    /// O teto de autonomia dos presets e modelos do app.
    pub ceiling: Autonomy,
    pub secrets: Vec<PlannedSecret>,
    pub config: Vec<ConfigField>,
    pub files: Vec<InstalledFile>,
}

/// O plano de instalação: o que vem, o que pede e o hash que amarra a confirmação.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct AppPlan {
    pub plan_hash: String,
    /// O id que a pessoa digita para confirmar (o do app pedido).
    pub typed_id: String,
    pub source: String,
    pub app: String,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project: Option<Uuid>,
    /// Numa atualização, a versão instalada que este plano troca.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub replaces: Option<String>,
    /// Na ordem de instalação: as dependências primeiro, o app pedido por último.
    pub apps: Vec<PlannedApp>,
    /// Avisos (versão reescrita, item que fica de fora); não entram no hash.
    pub warnings: Vec<String>,
}

/// O hash do plano (`sha256:<hex>`): tudo menos o próprio hash e os avisos.
pub fn plan_hash(plan: &AppPlan) -> String {
    let bare = AppPlan { plan_hash: String::new(), warnings: Vec::new(), ..plan.clone() };
    let json = serde_json::to_vec(&bare).unwrap_or_default();
    format!("sha256:{}", super::sha256_hex(&json))
}

/// O hash de um objeto do banco (preset, modelo, conexão) sem o que muda sozinho: id e datas. É o que a remoção
/// compara para saber se a pessoa mexeu.
pub fn object_hash<T: Serialize>(value: &T) -> String {
    let mut json = serde_json::to_value(value).unwrap_or_default();
    if let Some(map) = json.as_object_mut() {
        for key in ["id", "created_at", "updated_at"] {
            map.remove(key);
        }
    }
    super::sha256_hex(&serde_json::to_vec(&json).unwrap_or_default())
}

/// O resultado da remoção.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct RemoveReport {
    pub source: String,
    pub app: String,
    /// O que foi apagado.
    pub removed: Vec<CreatedItem>,
    /// O que ficou porque a pessoa editou (ou já tinha apagado), com o motivo em `reason`.
    pub kept: Vec<KeptItem>,
    /// As conexões que ficaram e foram desligadas.
    pub disabled: Vec<String>,
    /// Aprovações revogadas.
    pub revoked: usize,
}

/// Algo que a remoção deixou no lugar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct KeptItem {
    pub item: CreatedItem,
    /// `edited` (mudou depois de instalar) ou `missing` (já não existe).
    pub reason: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apps::manifest::Permissions;

    fn plan() -> AppPlan {
        AppPlan {
            plan_hash: String::new(),
            typed_id: "gh".into(),
            source: "plataforma".into(),
            app: "gh".into(),
            version: "1.0.0".into(),
            project: None,
            replaces: None,
            apps: vec![PlannedApp {
                source: "plataforma".into(),
                app: "gh".into(),
                version: "1.0.0".into(),
                name: "GH".into(),
                summary: String::new(),
                trust: TrustLevel::Community,
                manifest_sha256: "a".repeat(64),
                required_by: None,
                items: Vec::new(),
                permissions: Permissions::default(),
                ceiling: Autonomy::ReadOnly,
                secrets: Vec::new(),
                config: Vec::new(),
                files: vec![InstalledFile { path: "apps/gh/SKILL.md".into(), sha256: "b".repeat(64) }],
            }],
            warnings: Vec::new(),
        }
    }

    #[test]
    fn hash_do_plano_muda_com_o_conteudo_e_ignora_avisos() {
        let base = plan();
        let hash = plan_hash(&base);
        assert!(hash.starts_with("sha256:") && hash.len() == 7 + 64);
        let avisado = AppPlan { warnings: vec!["versão reescrita".into()], plan_hash: "x".into(), ..base.clone() };
        assert_eq!(plan_hash(&avisado), hash);
        let mut mudou = base.clone();
        mudou.apps[0].files[0].sha256 = "c".repeat(64);
        assert_ne!(plan_hash(&mudou), hash, "outro arquivo é outro plano");
        let mut teto = base;
        teto.apps[0].ceiling = Autonomy::Edit;
        assert_ne!(plan_hash(&teto), hash, "pedir mais é outro plano");
    }

    #[test]
    fn hash_do_objeto_ignora_id_e_datas() {
        let a = serde_json::json!({ "id": 1, "name": "x", "created_at": "a", "updated_at": "b" });
        let b = serde_json::json!({ "id": 2, "name": "x", "created_at": "c", "updated_at": "d" });
        assert_eq!(object_hash(&a), object_hash(&b));
        assert_ne!(object_hash(&a), object_hash(&serde_json::json!({ "id": 1, "name": "y" })));
    }
}
