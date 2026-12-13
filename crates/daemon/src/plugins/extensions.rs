//! Permissões adicionais concedidas pelo usuário, fora do manifesto não confiável.
//! Só o token mestre altera esta política. Uma nova aprovação a descarta.
use super::PluginError;
use av_core::connections::{CredentialSource, validate_credential_source};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Extensions {
    pub hooks: Vec<Hook>,
    pub actions: Vec<Action>,
    pub projects: BTreeMap<String, ProjectPolicy>,
    pub only_listed_projects: bool,
    pub live_events: bool,
    pub credentials: BTreeMap<String, CredentialSource>,
}

impl Extensions {
    pub fn validate(&mut self) -> Result<(), PluginError> {
        let mut ids = std::collections::HashSet::new();
        if self.actions.len() > 24
            || self.actions.iter().any(|a| {
                !valid_id(&a.id)
                    || !ids.insert(&a.id)
                    || a.label.trim().is_empty()
                    || a.label.len() > 100
                    || a.label.chars().any(char::is_control)
            })
        {
            return Err(PluginError::Invalid("ação inválida ou repetida".into()));
        }
        if self.credentials.len() > 8 {
            return Err(PluginError::Invalid("máximo de oito credenciais".into()));
        }
        for (name, src) in &mut self.credentials {
            if name.is_empty()
                || name.len() > 64
                || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
            {
                return Err(PluginError::Invalid("nome de credencial inválido".into()));
            }
            *src = validate_credential_source(src).map_err(PluginError::Invalid)?;
        }
        Ok(())
    }

    pub async fn resolve(&self) -> Result<BTreeMap<String, String>, String> {
        let resolver = crate::credentials::Credentials::new(std::time::Duration::ZERO);
        let mut values = BTreeMap::new();
        for (name, src) in &self.credentials {
            let value = resolver
                .get(src)
                .await
                .map_err(|_| format!("credencial {name} indisponível"))?;
            if value.len() > 8192 || value.contains(['\n', '\r']) {
                return Err(format!("formato inválido na credencial {name}"));
            }
            values.insert(name.clone(), value);
        }
        Ok(values)
    }
}

#[test]
fn recusa_comando_vazio() {
    let mut policy = Extensions::default();
    policy
        .credentials
        .insert("api".into(), CredentialSource::Command { command: vec![] });
    assert!(policy.validate().is_err());
}

/// Reduz eventos antes de sair do daemon. Nunca encaminha prompt, resultado ou argumentos.
pub fn event(message: av_core::BusMessage, scopes: &[String]) -> Option<serde_json::Value> {
    use av_core::{BusMessage as B, EventKind as E};
    use serde_json::json;
    let has = |scope: &str| scopes.iter().any(|s| s == scope);
    Some(match message {
        B::TaskEvent(e) if has("tasks:read") => {
            let data = match e.kind {
                E::Result {
                    cost_usd,
                    is_error,
                    duration_ms,
                    ..
                } => {
                    json!({"kind":"turn_result","cost_usd":cost_usd,"is_error":is_error,"duration_ms":duration_ms})
                }
                E::PermissionRequest { .. } => json!({"kind":"permission_request"}),
                E::PermissionDecision { .. } => json!({"kind":"permission_decision"}),
                _ => return None,
            };
            json!({"task_id":e.task_id,"seq":e.seq,"event":data})
        }
        B::WorkWatchChanged { changes } if has("work_items:read") && !changes.is_empty() => {
            json!({"event":{"kind":"work_items_changed","count":changes.len()}})
        }
        B::ServicesChanged => json!({"event":{"kind":"services_changed"}}),
        _ => return None,
    })
}

#[test]
fn ignora_mensagens_internas() {
    assert!(event(av_core::BusMessage::PluginsChanged, &[]).is_none());
}

#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectPolicy {
    pub enabled: bool,
    #[serde(default)]
    pub config: serde_json::Map<String, serde_json::Value>,
}
impl Extensions {
    pub fn project(&self, id: Option<&str>) -> Result<Option<&ProjectPolicy>, String> {
        match id.and_then(|id| self.projects.get(id)) {
            Some(p) if p.enabled => Ok(Some(p)),
            None if !self.only_listed_projects => Ok(None),
            _ => Err("plugin desligado neste projeto".into()),
        }
    }
}
#[test]
fn lista_fechada_recusa_tarefa_sem_projeto() {
    let p = Extensions {
        only_listed_projects: true,
        ..Default::default()
    };
    assert!(p.project(None).is_err());
    assert!(Extensions::default().project(None).is_ok());
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Action {
    pub id: String,
    pub label: String,
    pub location: Location,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Location {
    Palette,
    Task,
    Screen,
}
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

pub fn panel(value: &serde_json::Value) -> serde_json::Value {
    use serde_json::json;
    let text = |v: &serde_json::Value, n| {
        v.as_str()
            .unwrap_or_default()
            .chars()
            .take(n)
            .collect::<String>()
    };
    let mut rows = BTreeMap::new();
    if let Some(fields) = value["fields"].as_object() {
        for (key, v) in fields.iter().take(32) {
            if key.len() <= 100 && !key.chars().any(char::is_control) && v.is_string() {
                rows.insert(key, text(v, 512));
            }
        }
    }
    json!({"text":text(&value["text"],8000),"fields":rows})
}

#[test]
fn painel_descarta_codigo_e_campos_desconhecidos() {
    use serde_json::json;
    assert_eq!(
        panel(&json!({"html":"<script>","fields":{"a":1,"b":"ok"}})),
        json!({"text":"","fields":{"b":"ok"}})
    );
}

#[derive(Clone,Copy,Debug,PartialEq,Serialize,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Hook { BeforeSubmit, BeforeMerge }
