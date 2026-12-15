//! Onde os workflows usam um app do Dify: a tela Dify mostra, em cada app, os passos `dify` que o chamam, para a
//! pessoa saber o que quebra ao mudar as entradas do app no Dify.
//!
//! Só lê: percorre os workflows globais e os de cada projeto, como o panorama do cofre
//! ([`Manager::workflow_secret_uses`]); o arquivo que não lê ou não analisa fica de fora, sem erro.

use serde::Serialize;
use uuid::Uuid;

use super::workflows::{WorkflowFile, WorkflowScope};
use super::{Manager, Result};
use crate::workflows;

/// Um passo `dify` de um workflow, com o app que ele roda.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct WorkflowAppUse {
    /// O id do app no Dify.
    pub app: String,
    /// O projeto do workflow; `None` no workflow global.
    pub project: Option<Uuid>,
    pub project_name: Option<String>,
    pub workflow: String,
    /// O id do passo.
    pub step: String,
}

impl Manager {
    /// Os passos `dify` de todos os workflows (globais primeiro, depois os de cada projeto), na ordem dos arquivos.
    pub fn workflow_dify_uses(&self) -> Result<Vec<WorkflowAppUse>> {
        let mut out = Vec::new();
        let mut scan = |files: Vec<WorkflowFile>, project: Option<(Uuid, &str)>| {
            for file in files {
                // Na lista de um projeto, os globais já entraram pela lista global.
                if project.is_some() && file.scope != WorkflowScope::Project {
                    continue;
                }
                let Ok(workflow) = workflows::parse(&file.source) else { continue };
                for step in &workflow.steps {
                    let Some(dify) = step.dify() else { continue };
                    out.push(WorkflowAppUse {
                        app: dify.app.clone(),
                        project: project.map(|(id, _)| id),
                        project_name: project.map(|(_, name)| name.to_owned()),
                        workflow: file.name.clone(),
                        step: step.id.clone(),
                    });
                }
            }
        };
        scan(self.workflow_files(None)?, None);
        for project in self.projects()? {
            match self.workflow_files(Some(project.id)) {
                Ok(files) => scan(files, Some((project.id, &project.name))),
                Err(e) => tracing::debug!(project = %project.id, "workflows do projeto ilegíveis: {e}"),
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use crate::{Manager, Store};

    #[test]
    fn workflow_dify_uses_acha_passos_globais_e_do_projeto() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(Store::in_memory().unwrap()).unwrap();
        let global = dir.path().join("global");
        std::fs::create_dir_all(&global).unwrap();
        manager.set_workflows_dir(global.clone());
        std::fs::write(global.join("resumo.yaml"), "version: 3\nname: resumo\nsteps:\n  - {id: r, type: dify, app: app-1}\n").unwrap();

        let folder = dir.path().join("projeto");
        let workflows = folder.join(".agent-vision").join("workflows");
        std::fs::create_dir_all(&workflows).unwrap();
        std::fs::write(
            workflows.join("traduzir.yaml"),
            "version: 3\nname: traduzir\nsteps:\n  - {id: t, type: dify, app: app-2}\n  - {id: f, type: reduce, op: template, template: x}\n",
        )
        .unwrap();
        std::fs::write(workflows.join("quebrado.yaml"), "isto não é um workflow: [").unwrap();
        let project = manager.add_project(folder.to_str().unwrap(), Some("projeto".into())).unwrap();

        let uses = manager.workflow_dify_uses().unwrap();
        assert_eq!(uses.len(), 2, "{uses:?}");
        assert_eq!((uses[0].app.as_str(), uses[0].project, uses[0].workflow.as_str()), ("app-1", None, "resumo"));
        assert_eq!((uses[1].app.as_str(), uses[1].project, uses[1].step.as_str()), ("app-2", Some(project.id), "t"));
        assert_eq!(uses[1].project_name.as_deref(), Some("projeto"));
    }
}
