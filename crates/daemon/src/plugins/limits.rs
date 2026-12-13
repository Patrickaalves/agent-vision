//! Limites do processo e saída HTTPS mediada, sem montar a rede do host.
use super::PluginError;
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Limits {
    pub cpu_secs: Option<u32>,
    pub address_space_mib: Option<u32>,
    pub file_mib: Option<u32>,
    pub https_hosts: Vec<String>,
}

impl Limits {
    pub fn validate(&self) -> Result<(), PluginError> {
        if self.cpu_secs == Some(0)
            || self.address_space_mib.is_some_and(|n| n < 32)
            || self.file_mib == Some(0)
            || self.https_hosts.len() > 32
            || self.https_hosts.iter().any(|h| {
                h.len() > 253
                    || h.split('.').any(|part| {
                        part.is_empty()
                            || part.len() > 63
                            || !part
                                .bytes()
                                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    })
            })
        {
            return Err(PluginError::Invalid("limite ou domínio inválido".into()));
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    pub fn apply(&self, cmd: &mut tokio::process::Command) {
        let limits = [
            (libc::RLIMIT_CPU, self.cpu_secs.map(u64::from)),
            (
                libc::RLIMIT_AS,
                self.address_space_mib.map(|n| u64::from(n) << 20),
            ),
            (
                libc::RLIMIT_FSIZE,
                self.file_mib.map(|n| u64::from(n) << 20),
            ),
        ];
        // SAFETY: entre fork e exec só usa dados copiados, setrlimit e errno, sem alocar nem travar.
        unsafe {
            cmd.pre_exec(move || {
                for (resource, value) in limits {
                    if let Some(n) = value {
                        let n = libc::rlim_t::try_from(n)
                            .map_err(|_| std::io::Error::from_raw_os_error(libc::EINVAL))?;
                        let limit = libc::rlimit {
                            rlim_cur: n,
                            rlim_max: n,
                        };
                        if libc::setrlimit(resource, &limit) != 0 {
                            return Err(std::io::Error::last_os_error());
                        }
                    }
                }
                Ok(())
            });
        }
    }

    pub async fn get(&self, raw: &str) -> Option<serde_json::Value> {
        let url = crate::remote_image::check(raw).ok()?;
        let name = url.host_str()?;
        if !self.https_hosts.iter().any(|s| s == name) {
            return None;
        }
        let addresses = crate::remote_image::addresses(&url).await.ok()?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .https_only(true)
            .referer(false)
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(name, &addresses)
            .build()
            .ok()?;
        let mut response = client.get(url).send().await.ok()?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > 65536 {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        Some(
            serde_json::json!({"status":response.status().as_u16(),"text":std::str::from_utf8(&bytes).ok()?}),
        )
    }
}

#[tokio::test]
async fn recusa_subdominio_curinga_e_loopback() {
    let mut l = Limits {
        https_hosts: vec!["*.example.org".into()],
        ..Default::default()
    };
    assert!(l.validate().is_err());
    l.https_hosts = vec!["127.0.0.1".into(), "example.org".into()];
    assert!(l.get("https://127.0.0.1").await.is_none());
    assert!(l.get("https://outro.example.org").await.is_none());
    assert!(l.get("http://example.org").await.is_none());
}
