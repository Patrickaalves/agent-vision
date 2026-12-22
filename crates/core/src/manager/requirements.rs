//! A conferência dos pré-requisitos (ADR 0064): as regras estão no `//!` de [`crate::requirements`].

use uuid::Uuid;

use super::{Manager, Result};
use crate::requirements::{self, NeededBy, ProgramNeed, RequirementsReport};
use crate::workflows;

/// Teto de nomes por pedido, para a rota não virar uma varredura.
pub const MAX_NAMES: usize = 32;

impl Manager {
    /// Confere os programas de que estas skills e estes workflows precisam. O workflow traz também as skills dos
    /// passos dele. `project` diz qual workflow vale quando há um do projeto com o mesmo nome do global.
    pub fn requirements(&self, skills: &[String], workflow_names: &[String], project: Option<Uuid>) -> Result<RequirementsReport> {
        if skills.len() + workflow_names.len() > MAX_NAMES {
            return Err(super::workflows::invalid(format!("no máximo {MAX_NAMES} skills e workflows por conferência")));
        }
        let library = self.skill_library();
        let mut needs: Vec<(NeededBy, ProgramNeed)> = Vec::new();
        let mut problems = Vec::new();
        let mut skill_names: Vec<String> = skills.to_vec();
        for name in workflow_names {
            let file = match project {
                Some(id) => self.workflow_file(id, name),
                None => self.global_file(name)?.ok_or_else(|| super::workflows::invalid(format!("workflow não encontrado: {name}"))),
            };
            let parsed = file.map_err(|e| e.to_string()).and_then(|f| workflows::parse(&f.source).map_err(|_| "não deu para ler o YAML".to_owned()));
            match parsed {
                Ok(w) => {
                    needs.extend(w.requires.into_iter().map(|need| (NeededBy::Workflow(name.clone()), need)));
                    for step in &w.steps {
                        if let Some(agent) = step.agent() {
                            skill_names.extend(agent.skills.iter().cloned());
                        }
                    }
                }
                Err(e) => problems.push(format!("workflow {name}: {e}")),
            }
        }
        skill_names.sort();
        skill_names.dedup();
        for name in &skill_names {
            if !library.exists(name) {
                problems.push(format!("skill {name}: não está na biblioteca"));
                continue;
            }
            match library.requires(name) {
                Ok(list) => needs.extend(list.into_iter().map(|need| (NeededBy::Skill(name.clone()), need))),
                Err(e) => problems.push(format!("skill {name}: {e}")),
            }
        }
        let os = requirements::current_os();
        let programs = requirements::check(needs, os, |program| which::which(program).ok());
        Ok(RequirementsReport { programs, problems, os: os.to_owned() })
    }
}
