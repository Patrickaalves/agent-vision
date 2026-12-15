//! Empacotar um app a partir do que a pessoa já tem aqui (skills da biblioteca, presets, modelos de tarefa e
//! workflows) e montar o `index.yaml` de uma loja local.
//!
//! Tudo aqui é puro: recebe os objetos já lidos e devolve os textos. Quem grava é o daemon (`apps/publish.rs`), numa
//! pasta da loja local (`<dados>/apps/local`) que a pessoa pode cadastrar como fonte. O manifesto gerado passa pela
//! mesma leitura estrita da instalação ([`super::manifest::parse_manifest`]) antes de ser gravado, e o índice pela de
//! [`super::index::parse_index`]: o que sai daqui instala do mesmo jeito que um app de qualquer fonte.
//!
//! Regras:
//!
//! - **Segredo nunca entra no pacote.** Presets e modelos levam só o texto e as escolhas; conexões não são
//!   empacotadas (a credencial delas é deste computador).
//! - O teto de autonomia do app (`permissions.agents.default`) é o maior entre os presets e modelos do pacote, para
//!   que nada chegue com menos do que tinha aqui; `ask` conta como `unattended`.
//! - Os ids dos itens saem dos nomes, em minúsculas, sem repetir.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::index::parse_index;
use super::manifest::parse_manifest;
use super::manifest::SCHEMAS;
use super::{SemVer, safe_path, sha256_hex, valid_app_id};
use crate::model::{AgentKind, Autonomy, Preset, TaskTemplate};

/// O que a pessoa pede para empacotar.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PackageInput {
    pub id: String,
    pub version: String,
    pub name: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    /// Nomes de skills da biblioteca.
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub presets: Vec<Uuid>,
    #[serde(default)]
    pub templates: Vec<Uuid>,
    #[serde(default)]
    pub workflows: Vec<PackageWorkflow>,
}

/// Um workflow para empacotar: o nome e, se for do projeto, o projeto.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PackageWorkflow {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project: Option<Uuid>,
}

/// Os arquivos de uma skill: caminho relativo com `/` e conteúdo.
pub type SkillFiles = Vec<(String, Vec<u8>)>;

/// Os objetos já lidos pelo daemon.
#[derive(Debug, Clone, Default)]
pub struct PackageParts {
    /// Nome da skill e os arquivos dela (caminho relativo com `/`, conteúdo).
    pub skills: Vec<(String, SkillFiles)>,
    pub presets: Vec<Preset>,
    pub templates: Vec<TaskTemplate>,
    /// Nome do workflow e o texto do arquivo.
    pub workflows: Vec<(String, String)>,
}

/// O pacote montado: o `app.yaml` e os arquivos, relativos à pasta da versão.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuiltPackage {
    pub manifest: String,
    pub files: Vec<(String, Vec<u8>)>,
}

/// Um app da loja local, para o índice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalApp {
    pub id: String,
    pub summary: String,
    pub versions: Vec<LocalVersion>,
}

/// Uma versão de um app da loja local: o manifesto e os arquivos, com caminho relativo à base da loja.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalVersion {
    pub version: String,
    pub manifest: String,
    pub manifest_sha256: String,
    pub files: Vec<(String, String, u64)>,
}

/// O texto de YAML de um valor: aspas duplas do JSON, que o YAML lê igual e que nunca vira número, data ou âncora.
fn q(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into())
}

fn agent_word(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::ClaudeCode => "claude",
        AgentKind::Codex => "codex",
        AgentKind::Omp => "omp",
        AgentKind::Agy => "agy",
    }
}

fn autonomy_word(autonomy: Autonomy) -> &'static str {
    match autonomy {
        Autonomy::ReadOnly => "read-only",
        Autonomy::Edit => "edit",
        Autonomy::Ask => "ask",
        Autonomy::Full => "full",
    }
}

fn reach(autonomy: Autonomy) -> u8 {
    match autonomy {
        Autonomy::ReadOnly => 0,
        Autonomy::Edit => 1,
        Autonomy::Ask | Autonomy::Full => 2,
    }
}

/// Um id de item a partir de um nome: minúsculas, dígitos, `_` e `-`, até 64, sem repetir os já usados.
fn item_id(name: &str, taken: &mut HashSet<String>) -> String {
    let mut base: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-' { c } else { '-' })
        .collect();
    base = base.trim_matches(['-', '_']).to_owned();
    while base.contains("--") {
        base = base.replace("--", "-");
    }
    if base.is_empty() {
        base = "item".into();
    }
    base.truncate(56);
    let mut id = base.clone();
    let mut n = 2;
    while !taken.insert(id.clone()) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

/// Monta o pacote. O erro diz o que falta ou o que não passou na leitura do manifesto.
pub fn build_package(input: &PackageInput, parts: &PackageParts) -> Result<BuiltPackage, String> {
    if !valid_app_id(&input.id) {
        return Err(format!("id de app inválido `{}` (de 2 a 48 minúsculas, dígitos e -)", input.id));
    }
    if SemVer::parse(&input.version).is_none() {
        return Err(format!("`{}` não é uma versão SemVer (como 1.0.0)", input.version));
    }
    if input.name.trim().is_empty() || input.summary.trim().is_empty() {
        return Err("o app precisa de nome e resumo".into());
    }
    let count = parts.skills.len() + parts.presets.len() + parts.templates.len() + parts.workflows.len();
    if count == 0 {
        return Err("escolha ao menos uma skill, preset, modelo ou workflow".into());
    }
    let mut taken = HashSet::new();
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut items: Vec<String> = Vec::new();
    let mut ceiling = 0u8;

    for (name, skill_files) in &parts.skills {
        let id = item_id(name, &mut taken);
        for (rel, bytes) in skill_files {
            let path = format!("skills/{id}/{rel}");
            safe_path(&path).map_err(|why| format!("skill {name}: {rel}: {why}"))?;
            files.push((path, bytes.clone()));
        }
        items.push(format!("  - {{ type: skill, id: {id}, path: {} }}", q(&format!("skills/{id}"))));
    }
    let mut preset_ids: Vec<(Uuid, String)> = Vec::new();
    for p in &parts.presets {
        let id = item_id(&p.name, &mut taken);
        ceiling = ceiling.max(reach(p.autonomy));
        let mut line = format!(
            "  - type: preset\n    id: {id}\n    name: {}\n    description: {}\n    agent: {}\n    autonomy: {}\n",
            q(&p.name),
            q(&p.description),
            agent_word(p.agent),
            autonomy_word(p.autonomy)
        );
        if let Some(model) = &p.model {
            line.push_str(&format!("    model: {}\n", q(model)));
        }
        if let Some(effort) = &p.effort {
            line.push_str(&format!("    effort: {}\n", q(effort)));
        }
        if !p.instructions.trim().is_empty() {
            let path = format!("presets/{id}.md");
            files.push((path.clone(), p.instructions.as_bytes().to_vec()));
            line.push_str(&format!("    path: {}\n", q(&path)));
        }
        items.push(line.trim_end().to_owned());
        preset_ids.push((p.id, id));
    }
    for t in &parts.templates {
        let id = item_id(&t.input.name, &mut taken);
        ceiling = ceiling.max(reach(t.input.autonomy));
        let path = format!("templates/{id}.md");
        files.push((path.clone(), t.input.prompt.as_bytes().to_vec()));
        let mut line = format!(
            "  - type: template\n    id: {id}\n    name: {}\n    agent: {}\n    autonomy: {}\n    isolated: {}\n    path: {}\n",
            q(&t.input.name),
            agent_word(t.input.agent),
            autonomy_word(t.input.autonomy),
            t.input.isolated,
            q(&path)
        );
        if let Some(model) = &t.input.model {
            line.push_str(&format!("    model: {}\n", q(model)));
        }
        if let Some(effort) = &t.input.effort {
            line.push_str(&format!("    effort: {}\n", q(effort)));
        }
        if let Some((_, preset)) = t.input.preset_id.and_then(|pid| preset_ids.iter().find(|(p, _)| *p == pid)) {
            line.push_str(&format!("    preset: {}\n", q(preset)));
        }
        items.push(line.trim_end().to_owned());
    }
    for (name, text) in &parts.workflows {
        let id = item_id(name, &mut taken);
        let path = format!("workflows/{id}.yaml");
        files.push((path.clone(), text.as_bytes().to_vec()));
        items.push(format!("  - {{ type: workflow, id: {id}, path: {} }}", q(&path)));
    }

    let mut manifest = format!(
        "schema: {}\nid: {}\nversion: {}\nname: {}\nsummary: {}\n",
        SCHEMAS[0],
        input.id,
        q(&input.version),
        q(input.name.trim()),
        q(input.summary.trim())
    );
    if let Some(description) = input.description.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        manifest.push_str(&format!("description: {}\n", q(description)));
    }
    if !parts.workflows.is_empty() {
        manifest.push_str("scope: [project, user]\n");
    }
    manifest.push_str("items:\n");
    manifest.push_str(&items.join("\n"));
    manifest.push('\n');
    if ceiling > 0 {
        let word = if ceiling == 1 { "edit" } else { "unattended" };
        manifest.push_str(&format!("permissions:\n  agents:\n    default: {word}\n"));
    }
    parse_manifest(&manifest).map_err(|ds| {
        let shown: Vec<String> = ds.iter().take(3).map(ToString::to_string).collect();
        format!("o manifesto gerado não passa na leitura: {}", shown.join("; "))
    })?;
    files.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(BuiltPackage { manifest, files })
}

/// O `index.yaml` da loja local, conferido pela leitura do índice.
pub fn index_text(store: &str, apps: &[LocalApp]) -> Result<String, String> {
    let mut out = format!("contract: 1\nstore: {{ id: {store}, name: {} }}\napps:", q("Loja local"));
    if apps.is_empty() {
        out.push_str(" {}\n");
    } else {
        out.push('\n');
    }
    for app in apps {
        out.push_str(&format!("  {}:\n    summary: {}\n    versions:\n", app.id, q(&app.summary)));
        for v in &app.versions {
            out.push_str(&format!(
                "      - version: {}\n        manifest: {}\n        sha256: {}\n        files:",
                q(&v.version),
                q(&v.manifest),
                v.manifest_sha256
            ));
            if v.files.is_empty() {
                out.push_str(" []\n");
            } else {
                out.push('\n');
            }
            for (path, sha, size) in &v.files {
                out.push_str(&format!("          - {{ path: {}, sha256: {sha}, size: {size} }}\n", q(path)));
            }
        }
    }
    parse_index(&out).map_err(|ds| {
        let shown: Vec<String> = ds.iter().take(3).map(ToString::to_string).collect();
        format!("o índice gerado não passa na leitura: {}", shown.join("; "))
    })?;
    Ok(out)
}

/// O SHA-256 de um arquivo para o índice.
pub fn file_sha(bytes: &[u8]) -> String {
    sha256_hex(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apps::manifest::AppItem;

    fn preset(name: &str, autonomy: Autonomy) -> Preset {
        serde_json::from_value(serde_json::json!({
            "id": Uuid::new_v4(), "name": name, "description": "Revisa o diff", "agent": "codex", "autonomy": autonomy,
            "instructions": "Revise com cuidado.", "created_at": "2026-12-01T00:00:00Z", "updated_at": "2026-12-01T00:00:00Z",
        }))
        .unwrap()
    }

    fn input() -> PackageInput {
        PackageInput { id: "meu-app".into(), version: "1.0.0".into(), name: "Meu app".into(), summary: "Um: resumo # com marcas".into(), ..Default::default() }
    }

    #[test]
    fn empacota_skill_preset_e_workflow_e_o_manifesto_passa_na_leitura() {
        let parts = PackageParts {
            skills: vec![("v2.lint".into(), vec![("SKILL.md".into(), b"---\nname: v2.lint\n---\n".to_vec())])],
            presets: vec![preset("Revisor: o \"bom\"", Autonomy::Edit), preset("Revisor: o \"bom\"", Autonomy::ReadOnly)],
            templates: Vec::new(),
            workflows: vec![("relatorio".into(), "version: 1\nname: relatorio\nsteps: []\n".into())],
        };
        let built = build_package(&input(), &parts).unwrap();
        let (m, _) = parse_manifest(&built.manifest).unwrap();
        assert_eq!(m.summary, "Um: resumo # com marcas");
        assert_eq!(m.ceiling(), Autonomy::Edit, "o teto é o maior dos presets");
        let ids: Vec<&str> = m.items.iter().map(AppItem::id).collect();
        assert_eq!(ids, ["v2-lint", "revisor-o-bom", "revisor-o-bom-2", "relatorio"]);
        assert!(built.files.iter().any(|(p, _)| p == "skills/v2-lint/SKILL.md"));
        assert!(built.files.iter().any(|(p, _)| p == "presets/revisor-o-bom.md"));
    }

    #[test]
    fn empacotar_recusa_pedido_vazio_ou_invalido() {
        assert!(build_package(&input(), &PackageParts::default()).unwrap_err().contains("ao menos"));
        let bad = PackageInput { id: "Meu App".into(), ..input() };
        assert!(build_package(&bad, &PackageParts::default()).unwrap_err().contains("id de app"));
        let bad = PackageInput { version: "1.0".into(), ..input() };
        assert!(build_package(&bad, &PackageParts::default()).unwrap_err().contains("SemVer"));
    }

    #[test]
    fn indice_local_passa_na_leitura() {
        let text = index_text(
            "local",
            &[LocalApp {
                id: "meu-app".into(),
                summary: "s".into(),
                versions: vec![LocalVersion {
                    version: "1.0.0".into(),
                    manifest: "apps/meu-app/1.0.0/app.yaml".into(),
                    manifest_sha256: "a".repeat(64),
                    files: vec![("apps/meu-app/1.0.0/skills/x/SKILL.md".into(), "b".repeat(64), 10)],
                }],
            }],
        )
        .unwrap();
        let (index, _) = parse_index(&text).unwrap();
        assert!(index.version("meu-app", "1.0.0").is_some());
        assert!(index_text("local", &[]).is_ok());
    }
}
