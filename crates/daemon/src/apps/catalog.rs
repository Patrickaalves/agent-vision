//! O catálogo oficial de apps, embutido no build (ADR 0055): a fonte [`OFFICIAL_SOURCE`], sempre presente e sem rede.
//!
//! - O índice é o `apps/catalog.json` do repositório (o mesmo formato do `index.yaml`, contrato 1), gerado por
//!   `python3 scripts/plugin-catalog.py`. O `build.rs` confere o SHA-256 e o tamanho de **cada** arquivo listado e
//!   embute só esses: arquivo que não bate faz o build falhar.
//! - A busca ([`super::fetch::Fetcher`]) lê daqui o índice e os arquivos em vez da rede ou do disco, e confere o hash
//!   de novo, como em qualquer fonte. O conteúdo é do repositório, então a fonte é `official`; ninguém a cadastra,
//!   remove ou muda de nível (`sources.rs`).

use std::sync::LazyLock;

use av_core::apps::index::StoreIndex;
use av_core::apps::{AppSource, OFFICIAL_SOURCE, TrustLevel};

/// `(caminho relativo a apps/, bytes)` de cada arquivo listado no catálogo, conferidos pelo `build.rs`.
const FILES: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/apps_catalog.rs"));

/// O texto do índice, como está no repositório.
const INDEX: &str = include_str!("../../../../apps/catalog.json");

/// Como a fonte oficial aparece: sem endereço (o app mostra «embutido»).
pub(crate) const LOCATION: &str = "builtin";

static PARSED: LazyLock<StoreIndex> =
    LazyLock::new(|| serde_json::from_str(INDEX).expect("apps/catalog.json conferido pelo build"));

/// O índice da fonte oficial.
pub(crate) fn index() -> &'static StoreIndex {
    &PARSED
}

/// Os bytes de um arquivo do catálogo, pelo caminho do índice.
pub(crate) fn file(path: &str) -> Option<&'static [u8]> {
    FILES.iter().find(|(name, _)| *name == path).map(|(_, bytes)| *bytes)
}

/// A fonte oficial, como as cadastradas aparecem. A data é a do começo da era: ela não foi «adicionada».
pub(crate) fn source() -> AppSource {
    AppSource {
        name: OFFICIAL_SOURCE.to_owned(),
        location: LOCATION.to_owned(),
        trust: TrustLevel::Official,
        auth: None,
        added_at: chrono::DateTime::UNIX_EPOCH,
    }
}

#[cfg(test)]
mod tests {
    use av_core::apps::manifest::parse_manifest;
    use av_core::apps::sha256_hex;

    use super::*;

    #[test]
    fn apps_catalogo_oficial_confere() {
        let index = index();
        assert_eq!((index.contract, index.store.id.as_str()), (1, OFFICIAL_SOURCE));
        assert!(index.apps.contains_key("exemplo"), "o app de exemplo está no catálogo");
        for (id, app) in &index.apps {
            for version in &app.versions {
                let bytes = file(&version.manifest).unwrap_or_else(|| panic!("{} não foi embutido", version.manifest));
                assert_eq!(sha256_hex(bytes), version.sha256);
                let (manifest, _) = parse_manifest(std::str::from_utf8(bytes).unwrap())
                    .unwrap_or_else(|ds| panic!("{id}: {}", ds.iter().map(ToString::to_string).collect::<Vec<_>>().join("; ")));
                assert_eq!((manifest.id.as_str(), manifest.version.as_str()), (id.as_str(), version.version.as_str()));
                let mut kinds: Vec<&str> = manifest.items.iter().map(|i| i.kind()).collect();
                kinds.sort_unstable();
                kinds.dedup();
                assert_eq!(kinds, app.types, "os tipos do índice saem dos itens de {id}");
                for f in &version.files {
                    assert_eq!(sha256_hex(file(&f.path).unwrap()), f.sha256, "{}", f.path);
                }
            }
        }
        assert!(file("exemplo/../exemplo/app.yaml").is_none());
    }
}
