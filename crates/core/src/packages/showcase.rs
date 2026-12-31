//! A vitrine: o que a loja conta de cada pacote (para que serve, prints, o que mudou), as coleções e os destaques.
//!
//! # Regras
//!
//! - **Vem no índice, coberta pela assinatura, e fica fora do pacote.** Trocar um print ou um texto não pede versão nova de nada.
//! - **Só informa.** Um problema aqui tira a página, a capa ou a coleção, nunca o pacote. O que ele pede e faz a tela lê dos itens.
//! - **Texto puro, com tamanho.** Imagem é WebP, e o índice traz o SHA-256 dela: o daemon só entrega a que confere.
//! - **Coleção é uma lista.** Não se instala nem fica registrada: cada pacote dela continua sozinho depois.

use chrono::NaiveDate;
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Localized, StorePackage, valid_id};

/// Maior imagem da vitrine.
pub const MAX_IMAGE_BYTES: u64 = 1 << 20;

type Check = Result<(), String>;

/// A página de um pacote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PackagePage {
    /// Para que serve.
    pub about: Localized,
    #[serde(default)]
    pub uses: Vec<Localized>,
    #[serde(default)]
    pub example: Option<PageExample>,
    /// Sem ela, o app desenha a dele.
    #[serde(default)]
    pub cover: Option<PageCover>,
    #[serde(default)]
    pub shots: Vec<PageShot>,
    /// Da versão mais nova para a mais antiga.
    #[serde(default)]
    pub changes: Vec<PageChange>,
}

/// Um pedido e o que sai dele.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PageExample {
    pub ask: Localized,
    /// Pode ter mais de uma linha.
    pub answer: Localized,
}

/// A capa. As que não são imagem o app desenha com as cores dele.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "core.ts")]
pub enum PageCover {
    Image { image: PageShot },
    /// Um texto que o pacote ajuda a escrever, com o de antes riscado.
    Text { before: Localized, title: Localized, text: Localized },
    /// Uma folha.
    Document { title: Localized, note: Localized, heading: Localized, text: Localized },
    /// Uma pergunta e a ferramenta que a responde.
    Question { ask: Localized, tool: String, answer: Localized },
    /// Os passos de um workflow, em colunas. Os de uma coluna andam juntos.
    Flow { steps: Vec<Vec<FlowStep>> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct FlowStep {
    pub name: Localized,
    /// O passo que decide.
    #[serde(default)]
    pub strong: bool,
}

/// A mesma tela nos dois modos do app.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PageShot {
    pub light: PageImage,
    pub dark: PageImage,
    pub alt: Localized,
}

/// Uma imagem, que se pede ao daemon pelo SHA-256 (`GET /api/store/media/{sha256}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PageImage {
    pub sha256: String,
    #[ts(type = "number")]
    pub size: u64,
}

/// O que uma versão mudou.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PageChange {
    pub version: String,
    /// `AAAA-MM-DD`.
    pub date: String,
    pub notes: Vec<Localized>,
}

/// Pacotes que funcionam bem juntos.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct Collection {
    pub id: String,
    pub name: Localized,
    pub summary: Localized,
    pub about: Localized,
    pub packages: Vec<CollectionPackage>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct CollectionPackage {
    pub id: String,
    /// Por que ele está ali.
    pub why: Localized,
}

/// Um pacote em destaque. Sem título e texto, valem o nome e o resumo dele.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct Featured {
    pub id: String,
    #[serde(default)]
    pub title: Option<Localized>,
    #[serde(default)]
    pub text: Option<Localized>,
}

/// Um texto de uma linha, ou de várias, nos dois idiomas.
fn text(value: &Localized, most: usize, lines: bool) -> Check {
    let good = |text: &str| !text.trim().is_empty() && text.chars().count() <= most && !text.chars().any(|c| c.is_control() && !(lines && c == '\n'));
    if good(&value.pt) && good(&value.en) { Ok(()) } else { Err(format!("texto vazio, longo demais (até {most}) ou com caractere inválido")) }
}

fn texts<'a>(values: impl IntoIterator<Item = &'a Localized>, most: usize) -> Check {
    values.into_iter().try_for_each(|value| text(value, most, false))
}

fn up_to(count: usize, most: usize, what: &str) -> Check {
    if count <= most { Ok(()) } else { Err(format!("{what}: até {most}")) }
}

impl PageImage {
    fn check(&self) -> Check {
        let hash = self.sha256.len() == 64 && self.sha256.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        if hash && (1..=MAX_IMAGE_BYTES).contains(&self.size) { Ok(()) } else { Err("imagem sem um SHA-256 e um tamanho válidos".into()) }
    }
}

impl PageShot {
    fn check(&self) -> Check {
        self.light.check().and_then(|()| self.dark.check()).and_then(|()| text(&self.alt, 160, false))
    }
}

impl PageCover {
    fn check(&self) -> Check {
        match self {
            Self::Image { image } => image.check(),
            Self::Text { before, title, text } => texts([before, title, text], 120),
            Self::Document { title, note, heading, text } => texts([title, note, heading, text], 160),
            Self::Question { ask, tool, answer } if super::line(tool, 60) => texts([ask, answer], 120),
            Self::Question { .. } => Err("ferramenta inválida".into()),
            Self::Flow { steps } if steps.is_empty() || steps.iter().any(|column| column.is_empty() || column.len() > 3) => Err("cada coluna tem de 1 a 3 passos".into()),
            Self::Flow { steps } => up_to(steps.len(), 4, "colunas").and_then(|()| texts(steps.iter().flatten().map(|step| &step.name), 40)),
        }
        .map_err(|why| format!("capa: {why}"))
    }
}

impl PackagePage {
    /// A página de um pacote no índice. Uma capa que esta versão não conhece sai; o resto fica.
    pub(super) fn read(value: &Value) -> Result<Self, String> {
        let mut value = value.clone();
        let cover = value.as_object_mut().and_then(|page| page.remove("cover"));
        let mut page: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        page.cover = cover.and_then(|cover| serde_json::from_value::<PageCover>(cover).ok()).filter(|cover| cover.check().is_ok());
        page.check()?;
        Ok(page)
    }

    fn check(&self) -> Check {
        text(&self.about, 600, false)?;
        up_to(self.uses.len(), 6, "usos").and_then(|()| texts(&self.uses, 160))?;
        if let Some(example) = &self.example {
            text(&example.ask, 200, false).and_then(|()| text(&example.answer, 600, true))?;
        }
        up_to(self.shots.len(), 4, "prints").and_then(|()| self.shots.iter().try_for_each(PageShot::check))?;
        up_to(self.changes.len(), 50, "versões")?;
        self.changes.iter().try_for_each(|change| {
            if Version::parse(&change.version).is_err() || change.date.parse::<NaiveDate>().is_err() {
                return Err("o que mudou: versão ou data inválida".to_owned());
            }
            up_to(change.notes.len(), 10, "o que mudou").and_then(|()| texts(&change.notes, 200))
        })
    }

    pub(super) fn images(&self) -> impl Iterator<Item = &PageImage> {
        let cover = match &self.cover {
            Some(PageCover::Image { image }) => Some(image),
            _ => None,
        };
        cover.into_iter().chain(&self.shots).flat_map(|shot| [&shot.light, &shot.dark])
    }
}

/// As coleções e os destaques do índice que esta versão entende.
pub(super) fn read_list<T: serde::de::DeserializeOwned>(values: &Value, check: impl Fn(&T) -> Check) -> Vec<T> {
    let read = |value: &Value| {
        let one: T = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
        check(&one).map(|()| one)
    };
    let known = |value: &Value| read(value).inspect_err(|why| tracing::info!("loja: {} fora da vitrine: {why}", value["id"].as_str().unwrap_or("?"))).ok();
    values.as_array().into_iter().flatten().filter_map(known).collect()
}

impl Collection {
    pub(super) fn check(&self) -> Check {
        if !valid_id(&self.id) {
            return Err("id inválido".into());
        }
        text(&self.name, 40, false).and_then(|()| text(&self.summary, 120, false)).and_then(|()| text(&self.about, 400, false))?;
        up_to(self.packages.len(), 12, "pacotes").and_then(|()| texts(self.packages.iter().map(|package| &package.why), 160))
    }
}

impl Featured {
    pub(super) fn check(&self) -> Check {
        self.title.as_ref().map_or(Ok(()), |title| text(title, 60, false)).and_then(|()| self.text.as_ref().map_or(Ok(()), |about| text(about, 240, false)))
    }
}

/// As coleções só com o que a loja mostra agora. A que fica com menos de dois pacotes some.
pub fn shown_collections(all: &[Collection], packages: &[StorePackage]) -> Vec<Collection> {
    let here = |id: &str| packages.iter().any(|package| package.id == id);
    all.iter()
        .map(|collection| Collection { packages: collection.packages.iter().filter(|package| here(&package.id)).cloned().collect(), ..collection.clone() })
        .filter(|collection| collection.packages.len() > 1)
        .collect()
}

pub fn shown_featured(all: &[Featured], packages: &[StorePackage]) -> Vec<Featured> {
    all.iter().filter(|one| packages.iter().any(|package| package.id == one.id)).cloned().collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn both(text: &str) -> Value {
        json!({ "pt": text, "en": text })
    }

    fn page() -> Value {
        let image = json!({ "sha256": "a".repeat(64), "size": 900 });
        json!({
            "about": both("Para que serve"), "uses": [both("Um uso")],
            "example": { "ask": both("Faz o commit."), "answer": both("fix: limita o cupom\n\nMotivo.") },
            "cover": { "kind": "image", "image": { "light": image, "dark": image, "alt": both("A tela") } },
            "shots": [{ "light": image, "dark": image, "alt": both("A tela") }],
            "changes": [{ "version": "1.0.0", "date": "2026-12-31", "notes": [both("Primeira versão.")] }],
        })
    }

    #[test]
    fn le_a_pagina_inteira() {
        let page = PackagePage::read(&page()).unwrap();
        assert!(matches!(page.cover, Some(PageCover::Image { .. })));
        assert_eq!(page.images().count(), 4);
    }

    /// Uma capa de uma versão mais nova do app some, e o resto da página fica.
    #[test]
    fn a_capa_que_o_app_nao_conhece_nao_leva_a_pagina() {
        for cover in [json!({ "kind": "video", "url": "x" }), json!({ "kind": "flow", "steps": [] }), json!({ "kind": "flow", "steps": vec![vec![json!({ "name": both("a") })]; 5] })] {
            let mut value = page();
            value["cover"] = cover;
            assert_eq!(PackagePage::read(&value).unwrap().cover, None);
        }
    }

    #[test]
    fn recusa_texto_e_imagem_fora_da_regra() {
        type Change = fn(&mut Value);
        let wrong: [(&str, Change); 6] = [
            ("vazio", |page| page["about"] = both(" ")),
            ("quebra de linha onde não cabe", |page| page["about"] = both("a\nb")),
            ("longo", |page| page["uses"] = json!([both(&"a".repeat(161))])),
            ("imagem grande", |page| page["shots"][0]["dark"]["size"] = json!(MAX_IMAGE_BYTES + 1)),
            ("resumo que é um caminho", |page| page["shots"][0]["light"]["sha256"] = json!("../../segredo")),
            ("data", |page| page["changes"][0]["date"] = json!("ontem")),
        ];
        for (name, change) in wrong {
            let mut value = page();
            change(&mut value);
            assert!(PackagePage::read(&value).is_err(), "{name}");
        }
    }
}
