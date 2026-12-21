//! Os modelos de workflow que vêm com o agent-vision: o ponto de partida do «Novo workflow» do app.
//!
//! - Cada modelo é um YAML em `templates/`, embutido no binário. O `name` de dentro é trocado pelo nome que a pessoa
//!   escolheu ([`with_name`]) antes de gravar; o resto do texto (comentários, ordem) fica como está.
//! - **Todo modelo passa na validação** com qualquer nome válido (o teste `todo_modelo_valida` confere): criar a partir
//!   de um modelo nunca deixa um workflow quebrado.
//! - Modelo é só texto: criar não aprova nada. O workflow do projeto continua pedindo aprovação antes de rodar.

use serde::Serialize;

use super::{StepKind, parse};

/// O modelo usado quando a pessoa não escolhe nenhum.
pub const BLANK_TEMPLATE: &str = "em-branco";

/// Os modelos, na ordem em que a tela mostra: o id e o YAML.
const TEMPLATES: &[(&str, &str)] = &[
    ("em-branco", include_str!("templates/em-branco.yaml")),
    ("coordenar-e-distribuir", include_str!("templates/coordenar-e-distribuir.yaml")),
    ("escrever-documento", include_str!("templates/escrever-documento.yaml")),
    ("analisar-por-nivel", include_str!("templates/analisar-por-nivel.yaml")),
    ("revisar-diff", include_str!("templates/revisar-diff.yaml")),
    ("com-confirmacao", include_str!("templates/com-confirmacao.yaml")),
    ("chamar-api", include_str!("templates/chamar-api.yaml")),
    ("rodar-comando", include_str!("templates/rodar-comando.yaml")),
    ("pesquisar-no-codigo", include_str!("templates/pesquisar-no-codigo.yaml")),
    ("em-paralelo", include_str!("templates/em-paralelo.yaml")),
    ("app-do-dify", include_str!("templates/app-do-dify.yaml")),
    ("chamado-analise", include_str!("templates/chamado-analise.yaml")),
    ("comparar-opcoes", include_str!("templates/comparar-opcoes.yaml")),
    ("chamado-preparacao", include_str!("templates/chamado-preparacao.yaml")),
    ("chamado-desenvolvimento", include_str!("templates/chamado-desenvolvimento.yaml")),
    ("chamado-fechamento", include_str!("templates/chamado-fechamento.yaml")),
    ("escrever-adr", include_str!("templates/escrever-adr.yaml")),
    ("chamado-deploy", include_str!("templates/chamado-deploy.yaml")),
];

/// Os modelos feitos para as etapas dos chamados (ADR 0048): o id, a etapa padrão em que a tela o oferece e os tipos
/// (vazio: todos). Recebem `titulo`, `pasta` e `contexto`, que a tela do chamado preenche.
const CASE_TEMPLATES: &[(&str, &str, &[&str])] = &[
    ("chamado-analise", "analysis", &["case", "analysis"]),
    ("comparar-opcoes", "analysis", &["adr", "analysis", "poc"]),
    ("chamado-preparacao", "setup", &[]),
    ("chamado-desenvolvimento", "build", &[]),
    ("chamado-fechamento", "review", &["case", "poc"]),
    ("escrever-adr", "review", &["adr", "analysis"]),
    ("chamado-deploy", "deploy", &[]),
];

/// Um modelo como a tela mostra: o id, o título e a descrição de dentro do YAML, os tipos de passo e o texto.
#[derive(Debug, Clone, Serialize)]
pub struct WorkflowTemplate {
    pub id: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub steps: usize,
    /// Os tipos de passo (`agent`, `confirm`, `http`...), sem repetir, na ordem em que aparecem.
    pub kinds: Vec<&'static str>,
    /// As CLIs escritas nos passos `agent`, sem repetir.
    pub agents: Vec<String>,
    /// Os níveis de modelo fixos dos passos (`light`, `standard`, `strong`), sem repetir.
    pub levels: Vec<String>,
    pub source: &'static str,
    /// A etapa dos chamados em que a tela o oferece, e os tipos de trabalho (vazio: todos).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub case_stage: Option<&'static str>,
    pub case_kinds: &'static [&'static str],
}

fn kind_of(kind: &StepKind) -> &'static str {
    match kind {
        StepKind::Agent(_) => "agent",
        StepKind::Confirm(_) => "confirm",
        StepKind::Reduce(_) => "reduce",
        StepKind::Http(_) => "http",
        StepKind::Command(_) => "command",
        StepKind::Dify(_) => "dify",
    }
}

/// Todos os modelos.
pub fn templates() -> Vec<WorkflowTemplate> {
    TEMPLATES
        .iter()
        .map(|(id, source)| {
            let workflow = parse(source).ok();
            let mut kinds = Vec::new();
            let mut agents = Vec::new();
            let mut levels: Vec<String> = Vec::new();
            for step in workflow.iter().flat_map(|w| &w.steps) {
                let kind = kind_of(&step.kind);
                if !kinds.contains(&kind) {
                    kinds.push(kind);
                }
                if let Some(level) = step.agent().and_then(|a| a.level.as_ref()).filter(|l| !l.contains("{{") && !levels.contains(l)) {
                    levels.push(level.clone());
                }
                if let StepKind::Agent(agent) = &step.kind
                    && let Some(cli) = agent.agent
                {
                    let cli = cli.as_str().to_owned();
                    if !agents.contains(&cli) {
                        agents.push(cli);
                    }
                }
            }
            let case = CASE_TEMPLATES.iter().find(|(t, ..)| t == id);
            WorkflowTemplate {
                case_stage: case.map(|(_, stage, _)| *stage),
                case_kinds: case.map_or(&[][..], |(.., kinds)| *kinds),
                id,
                title: workflow.as_ref().and_then(|w| w.title.clone()),
                description: workflow.as_ref().and_then(|w| w.description.clone()),
                steps: workflow.as_ref().map_or(0, |w| w.steps.len()),
                kinds,
                agents,
                levels,
                source,
            }
        })
        .collect()
}

/// O texto do modelo `id` já com o nome `name`; `None` se o modelo não existe.
pub fn template_source(id: &str, name: &str) -> Option<String> {
    TEMPLATES.iter().find(|(t, _)| *t == id).map(|(_, source)| with_name(source, name))
}

/// Troca o `name:` do topo do YAML por `name` (ou o acrescenta depois do `version:`). Só mexe em linha sem recuo; um
/// texto sem `name:` nem `version:` no topo fica como está (a validação aponta).
pub fn with_name(source: &str, name: &str) -> String {
    let eol = if source.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = source.split(eol).map(str::to_owned).collect();
    let top = |line: &str, key: &str| line.strip_prefix(key).is_some_and(|rest| rest.starts_with(':'));
    if let Some(line) = lines.iter_mut().find(|l| top(l, "name")) {
        *line = format!("name: {name}");
    } else if let Some(at) = lines.iter().position(|l| top(l, "version")) {
        lines.insert(at + 1, format!("name: {name}"));
    }
    lines.join(eol)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflows::{check, has_errors};

    #[test]
    fn todo_modelo_valida() {
        let list = templates();
        assert_eq!(list.len(), TEMPLATES.len());
        assert_eq!(list[0].id, BLANK_TEMPLATE, "o em branco vem primeiro");
        for template in &list {
            let source = template_source(template.id, "meu-fluxo").unwrap();
            let problems = check(&source);
            assert!(!has_errors(&problems), "{}: {problems:?}", template.id);
            let workflow = parse(&source).unwrap();
            assert_eq!(workflow.name, "meu-fluxo", "{}", template.id);
            assert!(template.title.is_some() && template.description.is_some(), "{}", template.id);
            assert!(template.steps > 0 && !template.kinds.is_empty(), "{}", template.id);
        }
        let kinds: Vec<_> = list.iter().flat_map(|t| t.kinds.iter().copied()).collect();
        for kind in ["agent", "confirm", "http", "command", "dify"] {
            assert!(kinds.contains(&kind), "falta um modelo com passo {kind}");
        }
        assert!(template_source("nenhum", "x").is_none());
    }

    /// A tela do chamado preenche as entradas pelo nome e cria o modelo com o id como nome.
    #[test]
    fn modelos_dos_chamados_tem_as_entradas_que_a_tela_preenche() {
        let settings = crate::cases::CaseSettings::default();
        for (id, stage, kinds) in CASE_TEMPLATES {
            let workflow = parse(&template_source(id, id).unwrap()).unwrap();
            let inputs: Vec<&str> = workflow.inputs.iter().map(|i| i.id.as_str()).collect();
            assert_eq!(inputs[..3], ["titulo", "pasta", "contexto"], "{id}");
            assert!(settings.stage(stage).is_some(), "{id}: {stage}");
            assert!(kinds.iter().all(|kind| settings.position(kind, stage).is_some()), "{id}");
            // Nada publica nem abre PR sem a pessoa.
            assert!(workflow.steps.iter().all(|s| !s.runs_in_daemon()), "{id}");
        }
        for stage in &settings.stages {
            assert!(CASE_TEMPLATES.iter().any(|(_, s, _)| *s == stage.id), "etapa sem modelo: {}", stage.id);
        }
    }

    #[test]
    fn trocar_o_nome_mexe_so_no_topo() {
        let src = "version: 3\nname: velho\nsteps:\n  - id: a\n    name: passo\n";
        assert_eq!(with_name(src, "novo"), "version: 3\nname: novo\nsteps:\n  - id: a\n    name: passo\n");
        assert_eq!(with_name("version: 3\nsteps: []\n", "novo"), "version: 3\nname: novo\nsteps: []\n");
        assert_eq!(with_name("version: 3\r\nname: x\r\n", "y"), "version: 3\r\nname: y\r\n");
        assert_eq!(with_name("steps: []\n", "y"), "steps: []\n", "sem topo conhecido, nada muda");
        assert_eq!(with_name("names: 1\nversion: 3\n", "y"), "names: 1\nversion: 3\nname: y\n");
    }
}
