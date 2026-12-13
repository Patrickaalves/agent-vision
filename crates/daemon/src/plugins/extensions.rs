//! Permissões adicionais concedidas pelo usuário, fora do manifesto não confiável.
//! Só o token mestre altera esta política. Uma nova aprovação a descarta.
use super::PluginError;
use av_core::connections::{CredentialSource, validate_credential_source};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Extensions {
    pub credentials: BTreeMap<String, CredentialSource>,
}

impl Extensions {
    pub fn validate(&mut self) -> Result<(), PluginError> {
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
