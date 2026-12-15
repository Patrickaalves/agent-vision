//! A configuração do Dify, guardada em `settings` sob a chave [`KEY`] (ADR 0044).
//!
//! - **Só nomes do cofre, nunca valores.** A chave da Service API de cada app e o e-mail e a senha do console
//!   moram no cofre (`crate::vault`); aqui fica o nome de cada um. O banco nunca vê um segredo.
//! - `base_url` é a raiz do Dify, **sem `/v1`**: o cliente acrescenta `/v1/...` (Service API) e `/console/api/...`
//!   (console). Só `http` e `https`, sem usuário na URL, sem consulta nem fragmento. A regra de endereço (HTTP só
//!   para loopback ou rede privada) depende do IP resolvido e é conferida na conexão (`client.rs`), não aqui.
//! - O id de um app é o do Dify (o que aparece na URL do app), em `[A-Za-z0-9_-]`, até [`MAX_APP_ID`].

use reqwest::Url;
use serde::{Deserialize, Serialize};

use av_core::connections::valid_vault_name;

/// Chave de `settings`.
pub(crate) const KEY: &str = "dify";
/// Maior id de app aceito (o nome padrão da chave no cofre, [`app_key_name`], precisa caber em 64).
pub(crate) const MAX_APP_ID: usize = 60;
/// Mais apps com chave configurados.
pub(crate) const MAX_APPS: usize = 200;
/// Nome padrão, no cofre, do e-mail do console.
pub(crate) const CONSOLE_EMAIL: &str = "dify/console/email";
/// Nome padrão, no cofre, da senha do console.
pub(crate) const CONSOLE_PASSWORD: &str = "dify/console/password";

/// A ligação com o Dify. Sem `enabled` ou sem `base_url`, o Dify não está configurado: as ferramentas MCP somem e
/// as rotas que falam com ele respondem que falta configurar.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct DifyConfig {
    pub enabled: bool,
    /// A raiz do Dify, sem `/v1` (`http://127.0.0.1` ou `https://dify.exemplo.com`).
    pub base_url: String,
    /// Os apps com chave da Service API, cada um com o nome do segredo no cofre.
    pub apps: Vec<AppKey>,
    /// O login do console, opcional: lista os apps, importa DSL e cria a chave de um app.
    pub console: Option<ConsoleLogin>,
}

/// Um app do Dify e o nome, no cofre, da chave da Service API dele.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct AppKey {
    /// O id do app no Dify.
    pub app: String,
    /// O nome do segredo no cofre.
    pub key: String,
}

/// Os nomes, no cofre, do e-mail e da senha do console.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ConsoleLogin {
    #[serde(default = "default_email")]
    pub email: String,
    #[serde(default = "default_password")]
    pub password: String,
}

fn default_email() -> String {
    CONSOLE_EMAIL.to_owned()
}

fn default_password() -> String {
    CONSOLE_PASSWORD.to_owned()
}

impl Default for ConsoleLogin {
    fn default() -> Self {
        Self { email: default_email(), password: default_password() }
    }
}

impl DifyConfig {
    /// Confere e normaliza (endereço sem `/` no fim, nomes sem espaço nas pontas). O erro diz o que corrigir.
    pub(crate) fn validate(mut self) -> Result<Self, String> {
        let base = self.base_url.trim();
        self.base_url = if base.is_empty() { String::new() } else { parse_base_url(base)?.to_string().trim_end_matches('/').to_owned() };
        if self.enabled && self.base_url.is_empty() {
            return Err("informe o endereço do Dify (base_url) para ligar".into());
        }
        if self.apps.len() > MAX_APPS {
            return Err(format!("até {MAX_APPS} apps com chave"));
        }
        let mut seen = std::collections::HashSet::new();
        for app in &mut self.apps {
            app.app = app.app.trim().to_owned();
            app.key = app.key.trim().to_owned();
            if !valid_app_id(&app.app) {
                return Err(format!("id de app inválido: {:?} (letras, números, _ e -, até {MAX_APP_ID} caracteres)", app.app));
            }
            if !seen.insert(app.app.clone()) {
                return Err(format!("o app {} aparece duas vezes", app.app));
            }
            if !valid_vault_name(&app.key) {
                return Err(format!("nome do cofre inválido para a chave do app {}: {:?}", app.app, app.key));
            }
        }
        if let Some(console) = &mut self.console {
            console.email = console.email.trim().to_owned();
            console.password = console.password.trim().to_owned();
            for name in [&console.email, &console.password] {
                if !valid_vault_name(name) {
                    return Err(format!("nome do cofre inválido para o login do console: {name:?}"));
                }
            }
        }
        Ok(self)
    }

    /// Ligado e com endereço: as ferramentas aparecem e o cliente pode falar com o Dify.
    pub(crate) fn ready(&self) -> bool {
        self.enabled && !self.base_url.is_empty()
    }

    /// O nome, no cofre, da chave do app.
    pub(crate) fn key_for(&self, app: &str) -> Option<&str> {
        self.apps.iter().find(|a| a.app == app).map(|a| a.key.as_str())
    }

    /// Guarda (ou troca) o nome da chave de um app.
    pub(crate) fn set_key(&mut self, app: &str, key: &str) {
        match self.apps.iter_mut().find(|a| a.app == app) {
            Some(found) => found.key = key.to_owned(),
            None => self.apps.push(AppKey { app: app.to_owned(), key: key.to_owned() }),
        }
    }

    /// Os nomes do cofre que a configuração cita, com quem cita (`app:<id>`, `console`).
    pub(crate) fn vault_names(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self.apps.iter().map(|a| (a.key.clone(), format!("app:{}", a.app))).collect();
        if let Some(console) = &self.console {
            out.push((console.email.clone(), "console".into()));
            out.push((console.password.clone(), "console".into()));
        }
        out
    }
}

/// A raiz do Dify como URL, ou o motivo da recusa.
pub(crate) fn parse_base_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "endereço do Dify inválido: use algo como http://127.0.0.1 ou https://dify.exemplo.com".to_owned())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("o endereço do Dify precisa começar com http:// ou https://".into());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("o endereço do Dify não tem servidor".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("o endereço do Dify não pode levar usuário ou senha".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("o endereço do Dify não pode levar consulta (?) nem fragmento (#)".into());
    }
    let path = url.path().trim_end_matches('/');
    if path.ends_with("/v1") || path.ends_with("/console/api") {
        return Err("informe a raiz do Dify, sem /v1 nem /console/api: o agent-vision acrescenta o caminho".into());
    }
    Ok(url)
}

/// `[A-Za-z0-9_-]`, de 1 a [`MAX_APP_ID`] caracteres.
pub(crate) fn valid_app_id(id: &str) -> bool {
    (1..=MAX_APP_ID).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// O nome padrão, no cofre, da chave de um app: `dify/app-<id>/api-key`.
pub(crate) fn app_key_name(app: &str) -> String {
    format!("dify/app-{app}/api-key")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(base: &str) -> DifyConfig {
        DifyConfig { enabled: true, base_url: base.into(), ..Default::default() }
    }

    #[test]
    fn dify_base_url_sem_v1_e_normalizada() {
        let ok = config("http://127.0.0.1:8080/").validate().unwrap();
        assert_eq!(ok.base_url, "http://127.0.0.1:8080");
        assert_eq!(config("https://dify.exemplo.com/sub/").validate().unwrap().base_url, "https://dify.exemplo.com/sub");
        for bad in ["http://127.0.0.1/v1", "http://127.0.0.1/v1/", "https://x.com/console/api", "ftp://x", "http://u:p@x.com", "http://x.com/?a=1", "nada"] {
            assert!(config(bad).validate().is_err(), "{bad}");
        }
        assert!(config("").validate().is_err(), "ligado sem endereço");
        let off = DifyConfig::default().validate().unwrap();
        assert!(!off.ready());
    }

    #[test]
    fn dify_apps_e_nomes_do_cofre_conferidos() {
        let mut c = config("http://127.0.0.1");
        c.apps = vec![AppKey { app: " abc-123 ".into(), key: "dify/app-abc-123/api-key".into() }];
        c.console = Some(ConsoleLogin::default());
        let c = c.validate().unwrap();
        assert_eq!(c.key_for("abc-123"), Some("dify/app-abc-123/api-key"));
        assert_eq!(c.vault_names().len(), 3);

        let mut dup = c.clone();
        dup.apps.push(dup.apps[0].clone());
        assert!(dup.validate().is_err());
        let mut bad_id = c.clone();
        bad_id.apps[0].app = "a/b".into();
        assert!(bad_id.validate().is_err());
        let mut bad_key = c.clone();
        bad_key.apps[0].key = "1x".into();
        assert!(bad_key.validate().is_err());
        assert!(valid_vault_name(&app_key_name(&"a".repeat(MAX_APP_ID))));
    }
}
