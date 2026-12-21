//! Pré-requisitos de skills e workflows (ADR 0053): os programas de que eles precisam na máquina, conferidos
//! antes de rodar, com o jeito de instalar quando falta.
//!
//! # Regras
//!
//! - **Quem declara é o autor.** A skill traz o arquivo [`SKILL_FILE`] na pasta dela; o workflow, o campo
//!   `requires` no topo do YAML. Os dois usam o mesmo formato ([`ProgramNeed`]).
//! - **Conferir é só procurar no `PATH`.** Nada é executado: nem o programa (sem sonda de versão), nem o
//!   comando de instalação, que é texto para a pessoa copiar. Por isso o nome do programa é só um nome
//!   ([`valid_program`]), nunca caminho.
//! - **O texto de instalação é do autor**, e um workflow do projeto é conteúdo não confiável: a tela mostra de
//!   onde ele veio e nunca o roda.
//! - **Faltar um programa avisa, não bloqueia.** O agent pode conseguir de outro jeito, e a pessoa decide.
//! - A conferência ([`check`]) é pura: quem procura o programa é a função recebida, para os testes não
//!   dependerem da máquina.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// O arquivo de pré-requisitos dentro da pasta de uma skill. As CLIs ignoram arquivos que o `SKILL.md` não cita.
pub const SKILL_FILE: &str = "requires.yaml";
/// Teto de programas por skill ou workflow.
pub const MAX_PROGRAMS: usize = 16;
/// Teto de caracteres de cada texto (motivo, instrução de instalação).
pub const MAX_TEXT: usize = 2_000;
/// Teto do arquivo de pré-requisitos de uma skill.
pub const MAX_FILE_BYTES: usize = 64 * 1024;
/// Sistemas aceitos em `install`: `all` vale em qualquer um.
pub const INSTALL_KEYS: &[&str] = &["all", "linux", "windows", "macos"];

/// Um programa de que a skill ou o workflow precisa.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(deny_unknown_fields)]
pub struct ProgramNeed {
    /// O nome do programa no `PATH` (`postman`, `gh`), sem caminho nem argumentos.
    pub program: String,
    /// Para que serve, em uma frase.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub why: Option<String>,
    /// Endereço da documentação de instalação (`https://`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub docs: Option<String>,
    /// Como instalar, por sistema ([`INSTALL_KEYS`]). Texto para copiar, nunca executado.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub install: BTreeMap<String, String>,
}

impl ProgramNeed {
    /// A instrução para o sistema `os` (`linux`, `windows`, `macos`), ou a de `all`.
    pub fn install_for(&self, os: &str) -> Option<&str> {
        self.install.get(os).or_else(|| self.install.get("all")).map(String::as_str)
    }

    /// O problema da declaração, se houver.
    pub fn problem(&self) -> Option<String> {
        if !valid_program(&self.program) {
            return Some(format!("`{}` não é um nome de programa: só letras, dígitos, `.`, `_`, `+` e `-`, até 64", self.program));
        }
        if let Some(docs) = &self.docs
            && !docs.starts_with("https://")
        {
            return Some(format!("`docs` de `{}` precisa começar com https://", self.program));
        }
        if let Some(key) = self.install.keys().find(|k| !INSTALL_KEYS.contains(&k.as_str())) {
            return Some(format!("`install.{key}` não é um sistema conhecido; use {}", INSTALL_KEYS.join(", ")));
        }
        let texts = self.why.iter().chain(self.install.values());
        if texts.into_iter().any(|t| t.chars().count() > MAX_TEXT) {
            return Some(format!("um texto de `{}` passa de {MAX_TEXT} caracteres", self.program));
        }
        None
    }
}

/// Nome de programa aceito: só o nome, como os comandos liberados do preset.
pub fn valid_program(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
}

/// Lê o [`SKILL_FILE`] de uma skill: uma lista de [`ProgramNeed`].
pub fn parse_skill_file(text: &str) -> Result<Vec<ProgramNeed>, String> {
    if text.len() > MAX_FILE_BYTES {
        return Err(format!("{SKILL_FILE} passa de {} KiB", MAX_FILE_BYTES / 1024));
    }
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let list: Vec<ProgramNeed> = serde_saphyr::from_str(text).map_err(|e| format!("{SKILL_FILE}: {e}"))?;
    check_list(&list)?;
    Ok(list)
}

/// Confere uma lista já lida: teto, nomes e textos, e programa repetido.
pub fn check_list(list: &[ProgramNeed]) -> Result<(), String> {
    if list.len() > MAX_PROGRAMS {
        return Err(format!("são {} programas; o limite é {MAX_PROGRAMS}", list.len()));
    }
    let mut seen = std::collections::HashSet::new();
    for need in list {
        if let Some(problem) = need.problem() {
            return Err(problem);
        }
        if !seen.insert(need.program.as_str()) {
            return Err(format!("`{}` aparece duas vezes", need.program));
        }
    }
    Ok(())
}

/// Quem pede o programa: uma skill ou um workflow, pelo nome.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(tag = "kind", content = "name", rename_all = "snake_case")]
pub enum NeededBy {
    Skill(String),
    Workflow(String),
}

/// Um programa conferido, com tudo o que a tela precisa para orientar a instalação.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ProgramStatus {
    pub program: String,
    /// Onde ele está; `None` quando falta.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    pub found: bool,
    /// Os motivos, um por quem pede (sem repetir).
    pub why: Vec<String>,
    /// A instrução para este sistema, da primeira declaração que traz uma.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub install: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub docs: Option<String>,
    pub needed_by: Vec<NeededBy>,
}

/// O que um pedido de conferência devolve: os programas e o que não deu para ler.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct RequirementsReport {
    /// Os que faltam primeiro, depois por nome.
    pub programs: Vec<ProgramStatus>,
    /// Problemas de leitura ("skill x: requires.yaml: ..."), para a tela mostrar sem esconder o resto.
    pub problems: Vec<String>,
    /// O sistema da máquina do daemon, para dizer de qual instrução se trata.
    pub os: String,
}

impl RequirementsReport {
    pub fn missing(&self) -> impl Iterator<Item = &ProgramStatus> {
        self.programs.iter().filter(|p| !p.found)
    }
}

/// O sistema do daemon, com os nomes de [`INSTALL_KEYS`].
pub fn current_os() -> &'static str {
    match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "macos",
        _ => "linux",
    }
}

/// Junta as declarações por programa e procura cada um com `find`.
pub fn check(needs: Vec<(NeededBy, ProgramNeed)>, os: &str, find: impl Fn(&str) -> Option<PathBuf>) -> Vec<ProgramStatus> {
    let mut by_program: BTreeMap<String, ProgramStatus> = BTreeMap::new();
    for (who, need) in needs {
        if !valid_program(&need.program) {
            continue;
        }
        let entry = by_program.entry(need.program.clone()).or_insert_with(|| ProgramStatus {
            program: need.program.clone(),
            path: None,
            found: false,
            why: Vec::new(),
            install: None,
            docs: None,
            needed_by: Vec::new(),
        });
        if let Some(why) = need.why.as_deref().map(str::trim).filter(|w| !w.is_empty())
            && !entry.why.iter().any(|w| w == why)
        {
            entry.why.push(why.to_owned());
        }
        if entry.install.is_none() {
            entry.install = need.install_for(os).map(str::to_owned);
        }
        if entry.docs.is_none() {
            entry.docs.clone_from(&need.docs);
        }
        if !entry.needed_by.contains(&who) {
            entry.needed_by.push(who);
        }
    }
    let mut out: Vec<ProgramStatus> = by_program
        .into_values()
        .map(|mut status| {
            status.path = find(&status.program).map(|p| p.display().to_string());
            status.found = status.path.is_some();
            status.needed_by.sort();
            status
        })
        .collect();
    out.sort_by(|a, b| a.found.cmp(&b.found).then_with(|| a.program.cmp(&b.program)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn need(program: &str) -> ProgramNeed {
        ProgramNeed { program: program.into(), ..ProgramNeed::default() }
    }

    #[test]
    fn le_o_arquivo_da_skill_com_instalacao_por_sistema() {
        let text = "- program: postman\n  why: roda as coleções\n  docs: https://learning.postman.com/docs/postman-cli/postman-cli-installation/\n  install:\n    linux: curl -o- \"https://dl-cli.pstmn.io/install/linux64.sh\" | sh\n    all: npm install -g postman-cli\n";
        let list = parse_skill_file(text).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].install_for("linux").unwrap(), "curl -o- \"https://dl-cli.pstmn.io/install/linux64.sh\" | sh");
        assert_eq!(list[0].install_for("windows").unwrap(), "npm install -g postman-cli");
        assert!(parse_skill_file("  \n").unwrap().is_empty());
    }

    #[test]
    fn recusa_caminho_campo_desconhecido_link_sem_https_e_repetido() {
        assert!(parse_skill_file("- program: /usr/bin/gh\n").unwrap_err().contains("não é um nome"));
        assert!(parse_skill_file("- program: gh\n  versao: 2\n").is_err());
        assert!(parse_skill_file("- program: gh\n  docs: http://x\n").unwrap_err().contains("https"));
        assert!(parse_skill_file("- program: gh\n  install: { solaris: x }\n").unwrap_err().contains("solaris"));
        assert!(parse_skill_file("- program: gh\n- program: gh\n").unwrap_err().contains("duas vezes"));
    }

    #[test]
    fn junta_por_programa_e_poe_os_que_faltam_primeiro() {
        let mut postman = need("postman");
        postman.why = Some("roda as coleções".into());
        postman.install.insert("all".into(), "npm install -g postman-cli".into());
        let mut postman2 = need("postman");
        postman2.why = Some("roda as coleções".into());
        let needs = vec![
            (NeededBy::Skill("teste-api".into()), postman),
            (NeededBy::Workflow("chamado-deploy".into()), postman2),
            (NeededBy::Skill("analise".into()), need("gh")),
        ];
        let found = check(needs, "linux", |p| (p == "gh").then(|| PathBuf::from("/usr/bin/gh")));
        assert_eq!(found.iter().map(|s| (s.program.as_str(), s.found)).collect::<Vec<_>>(), [("postman", false), ("gh", true)]);
        assert_eq!(found[0].why, ["roda as coleções"]);
        assert_eq!(found[0].install.as_deref(), Some("npm install -g postman-cli"));
        assert_eq!(found[0].needed_by, [NeededBy::Skill("teste-api".into()), NeededBy::Workflow("chamado-deploy".into())]);
        assert_eq!(found[1].path.as_deref(), Some("/usr/bin/gh"));
    }

    #[test]
    fn workflow_le_requires_e_aponta_o_item_errado() {
        let base = "version: 3\nname: validar\nsteps:\n  - { id: a, agent: claude, prompt: oi }\n";
        let ok = format!("{base}requires:\n  - program: postman\n    install: {{ all: npm install -g postman-cli }}\n");
        let w = crate::workflows::parse(&ok).unwrap();
        assert_eq!(w.requires[0].program, "postman");
        let ruim = format!("{base}requires:\n  - program: ../postman\n");
        let erros = crate::workflows::parse(&ruim).unwrap_err();
        assert!(erros.iter().any(|d| d.code == "bad_requirement" && d.path == "requires[0]"), "{erros:?}");
    }
}
