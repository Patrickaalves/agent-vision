//! Os chamados no `Manager` (ADR 0059): junta o cadastro, as etapas do usuário e o que a pasta mostra. As regras
//! puras ficam em `crate::cases`.
//!
//! A conversa de uma etapa é uma tarefa comum de chat (`ChatKind::Case`), com `meta` `case.id` e `case.stage`, que só
//! o daemon grava. Quem fala com o ai-memory é o daemon (`av-daemon`, `cases.rs`): daqui saem só os textos.

use std::path::{Path, PathBuf};

use chrono::Utc;
use uuid::Uuid;

use super::{CaseExtra, Manager, ManagerError, Result, SubmitOptions};
use crate::cases::{
    self, Case, CaseBoard, CaseCandidate, CaseChatInput, CaseEdit, CaseFiles, CaseImport, CaseInput, CaseMemory, CaseMove, CaseNote, CaseRun,
    CaseRunInput, CaseRunKind, CaseSettings, CaseView,
};
use crate::environments::{self, CaseService, EnvironmentSettings, PostmanFile, PostmanFiles};
use crate::model::{ChatKind, Task, TaskSpec};
use crate::paths;

const SETTINGS_KEY: &str = "cases";
/// Arquivos JSON conferidos à procura de coleções do Postman, e o tamanho máximo de cada um.
const MAX_POSTMAN_FILES: usize = 100;
const MAX_CASE_FILE: u64 = 8 * 1024 * 1024;
/// Pastas que uma importação olha de uma vez.
const MAX_CANDIDATES: usize = 500;

fn invalid(message: impl Into<String>) -> ManagerError {
    ManagerError::Invalid(message.into())
}

fn view_of(case: Case, settings: &CaseSettings) -> CaseView {
    let files = case.path.as_ref().and_then(|path| CaseFiles::read(Path::new(path)).ok());
    cases::view(case, settings, files.as_ref())
}

fn same_folder(a: Option<&str>, b: Option<&str>) -> bool {
    matches!((a, b), (Some(a), Some(b)) if paths::same(a, b))
}

/// O que um chamado novo traz, já limpo; `kind` e `stage` vazios viram os primeiros.
#[derive(Default)]
struct NewCase {
    title: String,
    links: Vec<cases::CaseLink>,
    goal: String,
    details: Vec<cases::CaseDetail>,
    kind: String,
    stage: String,
    project_id: Option<Uuid>,
}

impl Manager {
    fn check_project(&self, id: Option<Uuid>) -> Result<()> {
        match id {
            Some(id) if !self.projects()?.iter().any(|p| p.id == id) => Err(ManagerError::ProjectNotFound(id)),
            _ => Ok(()),
        }
    }

    /// O que cada execução do chamado deixou. Uma conversa ainda sem resposta, ou apagada, fica de fora.
    fn case_notes(&self, case: &Case) -> Vec<CaseNote> {
        case.runs
            .iter()
            .filter_map(|run| {
                let text = match run.kind {
                    CaseRunKind::Dify | CaseRunKind::Logs | CaseRunKind::Postman | CaseRunKind::Deploy => run.output.clone(),
                    CaseRunKind::Chat => run.target.parse().ok().and_then(|id| self.get_task(id).ok()).and_then(|task| task.summary),
                    CaseRunKind::Workflow => run.target.parse().ok().and_then(|id| self.workflow_run(id).ok()).and_then(|detail| {
                        detail.steps.into_iter().filter(|s| s.output.is_some()).max_by_key(|s| s.finished_at).and_then(|s| s.output)
                    }),
                }?;
                Some(CaseNote { stage: run.stage.clone(), kind: run.kind, title: run.title.clone(), text })
            })
            .collect()
    }

    /// O que as etapas anteriores deixaram para a etapa `stage`, em texto.
    pub fn case_context(&self, id: Uuid, stage: &str, memory: Option<String>) -> Result<String> {
        let settings = self.case_settings()?;
        let case = self.inner.store.case(id)?.ok_or(ManagerError::CaseNotFound(id))?;
        let files = case.path.as_ref().and_then(|path| CaseFiles::read(Path::new(path)).ok());
        let notes = self.case_notes(&case);
        let view = cases::view(case, &settings, files.as_ref());
        Ok(cases::context(&view, &settings, stage, files.as_ref(), &notes, memory.as_deref()))
    }

    /// O chamado e a etapa de uma conversa de chamado (`meta` `case.id` e `case.stage`, gravadas só pelo daemon).
    pub fn case_of_task(&self, task: &Task) -> Option<(Uuid, String)> {
        let id = task.meta.get("case.id")?.parse().ok()?;
        Some((id, task.meta.get("case.stage").cloned().unwrap_or_default()))
    }

    /// O projeto em que a tarefa roda workflows: o da pasta dela ou, na conversa de um chamado aberta na pasta do
    /// chamado, o projeto do chamado.
    pub fn workflow_project_of(&self, task: &Task) -> Result<Option<Uuid>> {
        if let Some(project) = self.project_for_dir(&task.spec.cwd)? {
            return Ok(Some(project.id));
        }
        let Some((case, _)) = self.case_of_task(task) else { return Ok(None) };
        Ok(self.inner.store.case(case)?.and_then(|case| case.project_id))
    }

    /// O chamado que registrou a execução de workflow `run`.
    pub fn case_of_workflow(&self, run: Uuid) -> Result<Option<Uuid>> {
        let target = run.to_string();
        let found = self.inner.store.cases()?.into_iter().find(|c| c.runs.iter().any(|r| r.kind == CaseRunKind::Workflow && r.target == target));
        Ok(found.map(|case| case.id))
    }

    /// As pastas registradas dos chamados: o terminal do painel abre nelas e nas subpastas delas (as das etapas).
    pub fn case_dirs(&self) -> Result<Vec<String>> {
        Ok(self.inner.store.cases()?.into_iter().filter_map(|case| case.path).collect())
    }

    /// As pastas de chamado entre as entradas de um workflow: os passos dele leem e gravam nelas. Só pasta cadastrada
    /// como chamado, para uma entrada qualquer não abrir o resto do disco.
    pub(super) fn case_dirs_in(&self, inputs: &std::collections::BTreeMap<String, String>) -> Result<Vec<String>> {
        if !inputs.values().any(|value| Path::new(value).is_absolute()) {
            return Ok(Vec::new());
        }
        let dirs = self.inner.store.cases()?.into_iter().filter_map(|case| case.path);
        Ok(dirs.filter(|dir| inputs.values().any(|value| paths::same(dir, value))).collect())
    }

    /// Abre uma conversa numa etapa, com o contexto das anteriores. `memory` é o que o ai-memory achou de parecido.
    pub fn open_case_chat(&self, id: Uuid, input: CaseChatInput, memory: Option<String>) -> Result<Task> {
        let settings = self.case_settings()?;
        let case = self.inner.store.case(id)?.ok_or(ManagerError::CaseNotFound(id))?;
        let Some(stage) = settings.stages_of(&case.kind).into_iter().find(|s| s.id == input.stage).cloned() else {
            return Err(invalid(format!("a etapa {} não faz parte deste tipo", input.stage)));
        };
        // Só a pasta do chamado e as dos projetos: as rotas daqui não viram um jeito de abrir agent em qualquer lugar.
        let projects = self.projects()?;
        let known = same_folder(case.path.as_deref(), Some(&input.cwd)) || projects.iter().any(|p| paths::same(&p.path, &input.cwd));
        if !known {
            return Err(invalid("a conversa roda na pasta do chamado ou na de um projeto cadastrado"));
        }
        let linked = case.project_id.and_then(|id| projects.iter().find(|p| p.id == id)).map(|p| p.path.clone());
        let dirs: Vec<String> =
            case.path.iter().cloned().chain(linked).filter(|dir| !paths::same(dir, &input.cwd) && Path::new(dir).is_dir()).collect();
        let mut context = self.case_context(id, &stage.id, memory)?;
        let ceiling = input.autonomy.unattended();
        context.push_str(&self.stage_workflows_note(case.project_id, &stage.workflows, ceiling));
        let spec: TaskSpec = serde_json::from_value(serde_json::json!({
            "agent": input.agent, "prompt": input.prompt, "cwd": input.cwd, "model": input.model, "effort": input.effort,
            "autonomy": input.autonomy, "preset_id": stage.preset_id, "chat": true, "chat_kind": ChatKind::Case,
        }))
        .map_err(anyhow::Error::from)?;
        let meta = [("case.id".to_owned(), id.to_string()), ("case.stage".to_owned(), stage.id.clone())].into();
        let options = SubmitOptions {
            meta,
            attachments: input.attachments,
            case: Some(CaseExtra { context, dirs, memory: settings.memory }),
            required_skills: stage.skills.clone(),
            ..SubmitOptions::default()
        };
        let task = self.submit_inner_with(spec, None, None, None, options)?;
        let title = input.prompt.lines().find(|l| !l.trim().is_empty()).unwrap_or_default().trim().to_owned();
        self.inner.store.update_case(id, |case| {
            let run = CaseRun { kind: CaseRunKind::Chat, stage: stage.id, target: task.id.to_string(), title, at: Utc::now(), output: None };
            cases::push_run(case, run);
        })?;
        Ok(task)
    }

    /// Liga ao chamado um workflow ou app do Dify que rodou para ele. As conversas entram só por
    /// [`Manager::open_case_chat`].
    pub fn add_case_run(&self, id: Uuid, input: CaseRunInput) -> Result<CaseView> {
        let case = self.inner.store.case(id)?.ok_or(ManagerError::CaseNotFound(id))?;
        if self.case_settings()?.position(&case.kind, &input.stage).is_none() {
            return Err(invalid(format!("a etapa {} não faz parte deste tipo", input.stage)));
        }
        let output = match input.kind {
            CaseRunKind::Chat => return Err(invalid("a conversa é aberta pela rota de conversas do chamado")),
            CaseRunKind::Workflow => {
                let run = input.target.parse().map_err(|_| invalid("execução inválida"))?;
                self.workflow_run(run)?;
                None
            }
            CaseRunKind::Postman | CaseRunKind::Deploy => return Err(invalid("esta execução é registrada pelo próprio agent-vision")),
            CaseRunKind::Dify | CaseRunKind::Logs => input.output.map(|text| crate::redaction::redact(&text)),
        };
        let run = CaseRun { kind: input.kind, stage: input.stage, target: input.target, title: input.title, at: Utc::now(), output };
        self.change_case(id, |case| cases::push_run(case, run))
    }

    /// Registra o que o daemon fez para o chamado (pedido à esteira, coleção do Postman), na etapa em que ele está.
    pub fn record_case_run(&self, id: Uuid, kind: CaseRunKind, target: String, title: String, output: String) -> Result<CaseView> {
        let output = Some(crate::redaction::redact(&output));
        self.change_case(id, |case| {
            let stage = case.stage.clone();
            cases::push_run(case, CaseRun { kind, stage, target, title, at: Utc::now(), output });
        })
    }

    pub fn set_case_services(&self, id: Uuid, services: Vec<CaseService>) -> Result<CaseView> {
        let services = environments::clean_services(services).map_err(ManagerError::Invalid)?;
        self.change_case(id, |case| case.services = services)
    }

    /// A configuração dos conectores, dos ambientes e da esteira (ADR 0060).
    pub fn environment_settings(&self) -> Result<EnvironmentSettings> {
        self.load_setting(environments::SETTINGS_KEY)
    }

    pub fn save_environment_settings(&self, settings: EnvironmentSettings) -> Result<EnvironmentSettings> {
        let settings = settings.normalized().map_err(ManagerError::Invalid)?;
        let data = serde_json::to_string(&settings).map_err(anyhow::Error::from)?;
        self.inner.store.set_setting(environments::SETTINGS_KEY, &data)?;
        Ok(settings)
    }

    /// A página do chamado para o ai-memory: `(caminho, texto)`.
    pub fn case_memory_page(&self, id: Uuid) -> Result<(String, String)> {
        let case = self.inner.store.case(id)?.ok_or(ManagerError::CaseNotFound(id))?;
        let settings = self.case_settings()?;
        let files = case.path.as_ref().and_then(|path| CaseFiles::read(Path::new(path)).ok());
        let notes = self.case_notes(&case);
        let view = cases::view(case, &settings, files.as_ref());
        Ok((cases::memory_path(id), cases::memory_page(&view, &settings, files.as_ref(), &notes)))
    }

    pub fn set_case_memory(&self, id: Uuid, error: Option<String>) -> Result<CaseView> {
        self.change_case(id, |case| case.memory = Some(CaseMemory { at: Utc::now(), error }))
    }

    pub fn case_settings(&self) -> Result<CaseSettings> {
        self.load_setting(SETTINGS_KEY)
    }

    /// Troca as etapas e a pasta raiz. Etapa com chamado dentro não sai: ele ficaria sem coluna no quadro.
    pub fn set_case_settings(&self, settings: CaseSettings) -> Result<CaseSettings> {
        let mut settings = settings.normalized().map_err(ManagerError::Invalid)?;
        let root = settings.root.trim();
        if !root.is_empty() {
            let dir = paths::expand_home(root);
            if !dir.is_dir() {
                return Err(invalid(format!("diretório não existe: {}", dir.display())));
            }
            settings.root = paths::canonicalize(&dir).map_err(anyhow::Error::from)?.display().to_string();
        } else {
            settings.root = String::new();
        }
        let kept = self.inner.store.cases()?;
        if let Some(case) = kept.iter().find(|case| settings.kind(&case.kind).is_none() || settings.position(&case.kind, &case.stage).is_none()) {
            return Err(ManagerError::Conflict(format!("mova antes o chamado «{}»: a etapa ou o tipo dele sairia do processo", case.title)));
        }
        self.save_setting(SETTINGS_KEY, &settings)?;
        Ok(settings)
    }

    pub fn case_board(&self) -> Result<CaseBoard> {
        let settings = self.case_settings()?;
        let cases = self.inner.store.cases()?.into_iter().map(|case| view_of(case, &settings)).collect();
        Ok(CaseBoard { settings, cases })
    }

    pub fn case(&self, id: Uuid) -> Result<CaseView> {
        let case = self.inner.store.case(id)?.ok_or(ManagerError::CaseNotFound(id))?;
        Ok(view_of(case, &self.case_settings()?))
    }

    /// Os arquivos da pasta do chamado (caminhos relativos); vazio sem pasta.
    pub fn case_files(&self, id: Uuid) -> Result<Vec<String>> {
        let case = self.inner.store.case(id)?.ok_or(ManagerError::CaseNotFound(id))?;
        let Some(path) = case.path else { return Ok(Vec::new()) };
        let files = CaseFiles::read(Path::new(&path)).map_err(|e| invalid(format!("não foi possível ler {path}: {e}")))?;
        Ok(files.list().to_vec())
    }

    /// As coleções e os ambientes do Postman na pasta do chamado, achados pelo conteúdo.
    pub fn case_postman_files(&self, id: Uuid) -> Result<PostmanFiles> {
        let mut out = PostmanFiles::default();
        for file in self.case_files(id)?.into_iter().filter(|f| f.to_lowercase().ends_with(".json")).take(MAX_POSTMAN_FILES) {
            // Um JSON grande ou ilegível não é motivo para esconder os outros.
            match self.case_file_text(id, &file).ok().and_then(|text| environments::postman_file(&text)) {
                Some(PostmanFile::Collection) => out.collections.push(file),
                Some(PostmanFile::Environment) => out.environments.push(file),
                None => {}
            }
        }
        Ok(out)
    }

    /// Uma imagem (PNG, JPEG, GIF ou WebP, pelo conteúdo) que a listagem do chamado mostra; outro caminho, ou outro
    /// tipo de arquivo, é recusado. O tipo sai dos bytes, nunca da extensão.
    pub fn case_file_image(&self, id: Uuid, file: &str) -> Result<(&'static str, Vec<u8>)> {
        let case = self.inner.store.case(id)?.ok_or(ManagerError::CaseNotFound(id))?;
        if !self.case_files(id)?.iter().any(|f| f == file) {
            return Err(invalid(format!("{file} não está na pasta do chamado")));
        }
        let root = case.path.unwrap_or_default();
        let bytes = cases::read_bytes(Path::new(&root), file, crate::manager::MAX_ATTACHMENT_BYTES as u64)
            .map_err(|e| invalid(format!("não foi possível ler {file}: {e}")))?;
        let mime = crate::images::mime(&bytes, crate::images::Svg::Refuse).ok_or_else(|| invalid(format!("{file} não é uma imagem que o app mostra")))?;
        Ok((mime, bytes))
    }

    /// O texto de um arquivo que a listagem do chamado mostra; outro caminho é recusado.
    pub fn case_file_text(&self, id: Uuid, file: &str) -> Result<String> {
        let case = self.inner.store.case(id)?.ok_or(ManagerError::CaseNotFound(id))?;
        if !self.case_files(id)?.iter().any(|f| f == file) {
            return Err(invalid(format!("{file} não está na pasta do chamado")));
        }
        let root = case.path.unwrap_or_default();
        cases::read_text(Path::new(&root), file, MAX_CASE_FILE).map_err(|e| invalid(format!("não foi possível ler {file}: {e}")))
    }

    pub fn create_case(&self, input: CaseInput) -> Result<CaseView> {
        let settings = self.case_settings()?;
        let title = cases::clean_title(&input.title).map_err(ManagerError::Invalid)?;
        let links = cases::clean_links(input.links).map_err(ManagerError::Invalid)?;
        let goal = cases::clean_goal(&input.goal).map_err(ManagerError::Invalid)?;
        let details = cases::clean_details(input.details).map_err(ManagerError::Invalid)?;
        self.check_project(input.project_id)?;
        let new = NewCase { title, links, goal, details, kind: input.kind, stage: input.stage, project_id: input.project_id };
        let path = match input.folder.trim() {
            "" => None,
            folder => Some(self.case_folder(&settings, folder)?),
        };
        // A pasta só nasce com o pedido inteiro conferido; a que já existe é aproveitada como está.
        let created = match &path {
            Some(path) if !path.exists() => {
                std::fs::create_dir(path).map_err(|e| invalid(format!("não foi possível criar {}: {e}", path.display())))?;
                true
            }
            _ => false,
        };
        let result = self.insert_case(new, path.as_deref(), &settings, true);
        if let (Err(_), true, Some(path)) = (&result, created, &path) {
            // Só remove a pasta vazia que acabou de criar.
            let _ = std::fs::remove_dir(path);
        }
        result
    }

    /// Caminho de uma pasta de chamado dentro da raiz. O nome não pode sair dela.
    fn case_folder(&self, settings: &CaseSettings, folder: &str) -> Result<PathBuf> {
        if settings.root.is_empty() {
            return Err(invalid("escolha antes a pasta dos chamados, em Configurar etapas"));
        }
        if !cases::valid_name(folder) {
            return Err(invalid("a pasta do chamado precisa ser um nome simples, sem barras"));
        }
        let path = Path::new(&settings.root).join(folder);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if !meta.is_dir() => Err(invalid(format!("não é uma pasta: {}", path.display()))),
            _ => Ok(path),
        }
    }

    fn insert_case(
        &self,
        new: NewCase,
        path: Option<&Path>,
        settings: &CaseSettings,
        unique_links: bool,
    ) -> Result<CaseView> {
        let kind = if new.kind.is_empty() { settings.kinds[0].id.clone() } else { new.kind };
        if settings.kind(&kind).is_none() {
            return Err(invalid(format!("tipo não existe: {kind}")));
        }
        let stage = if new.stage.is_empty() { settings.stages_of(&kind)[0].id.clone() } else { new.stage };
        if settings.position(&kind, &stage).is_none() {
            return Err(invalid(format!("a etapa {stage} não faz parte deste tipo")));
        }
        let now = Utc::now();
        let case = Case {
            id: Uuid::new_v4(),
            title: new.title,
            links: new.links,
            kind,
            goal: new.goal,
            details: new.details,
            project_id: new.project_id,
            runs: Vec::new(),
            memory: None,
            services: Vec::new(),
            path: path.map(|p| p.display().to_string()),
            moves: vec![CaseMove { from: String::new(), to: stage.clone(), at: now }],
            stage,
            checked: Vec::new(),
            waiting: None,
            created_at: now,
            updated_at: now,
        };
        // Uma pasta fica num chamado só. O item também, menos na importação: pastas antigas podem citar o mesmo, e
        // recusar no meio deixaria metade de fora.
        let free = |all: &[Case]| {
            !all.iter().any(|other| {
                same_folder(other.path.as_deref(), case.path.as_deref())
                    || unique_links && other.links.iter().any(|a| a.provider.is_some() && case.links.iter().any(|b| a.provider == b.provider && a.id == b.id && a.url == b.url))
            })
        };
        if !self.inner.store.insert_case(&case, free)? {
            return Err(ManagerError::Conflict("já existe um chamado com esta pasta ou este item".into()));
        }
        Ok(view_of(case, settings))
    }

    pub fn edit_case(&self, id: Uuid, edit: CaseEdit) -> Result<CaseView> {
        let title = cases::clean_title(&edit.title).map_err(ManagerError::Invalid)?;
        let links = cases::clean_links(edit.links).map_err(ManagerError::Invalid)?;
        let goal = cases::clean_goal(&edit.goal).map_err(ManagerError::Invalid)?;
        let details = cases::clean_details(edit.details).map_err(ManagerError::Invalid)?;
        self.check_project(edit.project_id)?;
        let project_id = edit.project_id;
        let mut waiting = edit.waiting;
        if let Some(w) = &mut waiting {
            w.note = w.note.trim().chars().filter(|c| !c.is_control()).take(200).collect();
        }
        self.change_case(id, |case| {
            // O relógio da espera só recomeça quando muda quem se espera.
            if let Some(w) = &mut waiting {
                let before = case.waiting.as_ref().filter(|old| old.who == w.who).and_then(|old| old.since);
                w.since = before.or_else(|| Some(Utc::now()));
            }
            case.title = title;
            case.links = links;
            case.waiting = waiting;
            case.goal = goal;
            case.details = details;
            case.project_id = project_id;
        })
    }

    fn change_case(&self, id: Uuid, f: impl FnOnce(&mut Case)) -> Result<CaseView> {
        let case = self.inner.store.update_case(id, f)?.ok_or(ManagerError::CaseNotFound(id))?;
        Ok(view_of(case, &self.case_settings()?))
    }

    /// Marca ou desmarca um passo à mão. O passo cumprido por arquivo continua cumprido enquanto o arquivo existir.
    pub fn check_case_step(&self, id: Uuid, stage: &str, step: &str, done: bool) -> Result<CaseView> {
        let settings = self.case_settings()?;
        if !settings.stage(stage).is_some_and(|s| s.steps.iter().any(|s| s.id == step)) {
            return Err(invalid("este passo não existe no processo"));
        }
        let key = cases::step_key(stage, step);
        self.change_case(id, |case| {
            case.checked.retain(|k| *k != key);
            if done {
                case.checked.push(key);
            }
        })
    }

    /// Muda a etapa. Avançar com passo em aberto é [`ManagerError::CaseIncomplete`], e `confirm` segue assim mesmo.
    pub fn move_case(&self, id: Uuid, to: &str, confirm: bool) -> Result<CaseView> {
        let settings = self.case_settings()?;
        let current = self.case(id)?;
        if settings.position(&current.case.kind, to).is_none() {
            return Err(invalid(format!("a etapa {to} não faz parte deste tipo")));
        }
        if current.case.stage == to {
            return Ok(current);
        }
        let missing = cases::missing_steps(&current, &settings, to);
        if !confirm && !missing.is_empty() {
            return Err(ManagerError::CaseIncomplete(missing.join("\n")));
        }
        self.change_case(id, |case| {
            case.moves.push(CaseMove { from: std::mem::replace(&mut case.stage, to.to_owned()), to: to.to_owned(), at: Utc::now() });
            // A espera era da etapa que passou.
            case.waiting = None;
        })
    }

    /// Tira o chamado do quadro. A pasta e os arquivos ficam como estão.
    pub fn delete_case(&self, id: Uuid) -> Result<()> {
        if self.inner.store.delete_case(id)? { Ok(()) } else { Err(ManagerError::CaseNotFound(id)) }
    }

    /// As pastas da raiz que ainda não são chamados (ocultas ficam de fora). Só lê.
    pub fn case_candidates(&self) -> Result<Vec<CaseCandidate>> {
        let settings = self.case_settings()?;
        if settings.root.is_empty() {
            return Err(invalid("escolha antes a pasta dos chamados, em Configurar etapas"));
        }
        let root = Path::new(&settings.root);
        let known = self.inner.store.cases()?;
        let mut names: Vec<String> = std::fs::read_dir(root)
            .map_err(|e| invalid(format!("não foi possível abrir {}: {e}", root.display())))?
            .filter_map(std::result::Result::ok)
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| cases::valid_name(name) && !name.starts_with('.'))
            .collect();
        // Pelo número, e não pelo texto: 95991 vem antes de 100466.
        names.sort_by_cached_key(|name| (cases::folder_numbers(name).first().and_then(|n| n.parse::<u128>().ok()).unwrap_or(u128::MAX), name.clone()));
        names.truncate(MAX_CANDIDATES);
        Ok(names
            .into_iter()
            .filter_map(|name| {
                let path = root.join(&name);
                let text = path.display().to_string();
                if known.iter().any(|case| same_folder(case.path.as_deref(), Some(&text))) {
                    return None;
                }
                let files = CaseFiles::read(&path).ok()?;
                let head = cases::read_head(&path, &files, &settings);
                Some(cases::candidate(&name, &files, head.as_deref(), &settings))
            })
            .collect())
    }

    /// Cadastra as pastas escolhidas, cada uma na etapa que o usuário confirmou. Nenhum arquivo muda.
    pub fn import_cases(&self, imports: Vec<CaseImport>) -> Result<Vec<CaseView>> {
        let settings = self.case_settings()?;
        let candidates = self.case_candidates()?;
        // Confere tudo antes de gravar o primeiro: um nome errado não deixa a importação pela metade.
        let chosen = imports
            .iter()
            .map(|import| {
                let kind = if import.kind.is_empty() { settings.kinds[0].id.clone() } else { import.kind.clone() };
                if settings.kind(&kind).is_none() || settings.position(&kind, &import.stage).is_none() {
                    return Err(invalid(format!("a etapa {} não faz parte do tipo de {}", import.stage, import.folder)));
                }
                candidates
                    .iter()
                    .find(|c| c.folder == import.folder)
                    .map(|c| (c, import.stage.clone(), kind))
                    .ok_or_else(|| invalid(format!("pasta não encontrada ou já importada: {}", import.folder)))
            })
            .collect::<Result<Vec<_>>>()?;
        let root = Path::new(&settings.root);
        chosen
            .into_iter()
            .map(|(c, stage, kind)| {
                let new = NewCase { title: c.title.clone(), links: c.links.clone(), stage, kind, ..NewCase::default() };
                self.insert_case(new, Some(&root.join(&c.folder)), &settings, false)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cases::DONE;
    use crate::Store;

    fn manager() -> (Manager, tempfile::TempDir) {
        let m = Manager::new(Store::in_memory().unwrap()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().display().to_string();
        m.set_case_settings(CaseSettings { root, ..CaseSettings::default() }).unwrap();
        (m, dir)
    }

    fn input(folder: &str) -> CaseInput {
        serde_json::from_value(serde_json::json!({ "title": "Erro ao salvar", "folder": folder })).unwrap()
    }

    #[test]
    fn cria_a_pasta_avanca_e_guarda_o_historico() {
        let (m, dir) = manager();
        let case = m.create_case(input("123")).unwrap();
        let id = case.case.id;
        assert!(dir.path().join("123").is_dir());
        assert!(matches!(m.create_case(input("123")), Err(ManagerError::Conflict(_))));
        assert!(matches!(m.move_case(id, "setup", false), Err(ManagerError::CaseIncomplete(_))));
        for step in ["read", "access", "evidence"] {
            m.check_case_step(id, "analysis", step, true).unwrap();
        }
        std::fs::write(dir.path().join("123/resumo.md"), "# x").unwrap();
        assert_eq!(m.move_case(id, "setup", false).unwrap().case.stage, "setup");
        let done = m.move_case(id, DONE, true).unwrap();
        assert_eq!(done.case.moves.len(), 3);
        m.delete_case(id).unwrap();
        assert!(dir.path().join("123/resumo.md").exists());
        assert!(matches!(m.case(id), Err(ManagerError::CaseNotFound(_))));
    }

    /// A conversa leva o contexto, as skills obrigatórias e a pasta do projeto; a da etapa seguinte, o que esta concluiu.
    #[tokio::test]
    async fn conversa_leva_o_que_a_anterior_concluiu() {
        let root = tempfile::tempdir().unwrap();
        let bin = av_fake_cli::sh(&root.path().join("claude"), "cat >/dev/null");
        let bins = std::collections::HashMap::from([(crate::AgentKind::ClaudeCode, bin)]);
        let m = Manager::with_binaries(Store::in_memory().unwrap(), bins).unwrap();
        m.set_skills_dir(root.path().join("skills"));
        m.save_skill("investigar", Some("---\ndescription: x\n---\noi"), None).unwrap();
        let (casos, projeto) = (root.path().join("casos"), root.path().join("projeto"));
        for dir in [&casos, &projeto] {
            std::fs::create_dir(dir).unwrap();
        }
        let project = m.add_project(projeto.to_str().unwrap(), None).unwrap();
        m.set_project_paused(project.id, true).unwrap();
        let mut settings = CaseSettings { root: casos.display().to_string(), ..CaseSettings::default() };
        settings.stages[0].skills = vec!["investigar".into()];
        m.set_case_settings(settings.clone()).unwrap();
        let case = m.create_case(CaseInput { project_id: Some(project.id), ..input("123") }).unwrap();
        let id = case.case.id;
        let chat = |stage: &str, cwd: &str| -> CaseChatInput {
            serde_json::from_value(serde_json::json!({ "stage": stage, "prompt": "Veja", "agent": "claude_code", "cwd": cwd })).unwrap()
        };
        let mut task = m.open_case_chat(id, chat("analysis", &project.path), Some("- Parecido".into())).unwrap();
        let text = task.spec.instructions.clone().unwrap();
        assert!(text.contains("Erro ao salvar") && text.contains("- Parecido") && text.contains("Skills obrigatórias: investigar"), "{text}");
        assert!(task.spec.skills.as_ref().unwrap().contains(&"investigar".to_owned()));
        assert!(task.spec.ai_memory && task.spec.shared_dirs.iter().any(|d| d.ends_with("123")), "{:?}", task.spec.shared_dirs);
        assert_eq!(task.meta.get("case.stage").map(String::as_str), Some("analysis"));
        assert_eq!(task.spec.chat_kind, ChatKind::Case);

        task.summary = Some("Causa: timeout de 30 s".into());
        m.inner.store.save_task(&task).unwrap();
        assert!(m.case_context(id, "build", None).unwrap().contains("Causa: timeout de 30 s"));
        assert!(m.case_memory_page(id).unwrap().1.contains("Causa: timeout de 30 s"));

        settings.stages[0].skills = vec!["sumiu".into()];
        m.set_case_settings(settings).unwrap();
        assert!(matches!(m.open_case_chat(id, chat("analysis", &project.path), None), Err(ManagerError::SkillNotFound(_))));
        assert_eq!(m.case(id).unwrap().case.runs.len(), 1);
    }

    #[test]
    fn nome_de_pasta_nao_sai_da_raiz() {
        let (m, dir) = manager();
        for bad in ["../fora", "a/b", "..", "a\\b"] {
            assert!(m.create_case(input(bad)).is_err(), "{bad}");
        }
        // Pedido recusado não deixa pasta para trás.
        assert!(m.create_case(CaseInput { stage: "nada".into(), ..input("9") }).is_err());
        assert!(!dir.path().join("9").exists());
    }

    #[test]
    fn importa_so_o_que_tem_numero_e_nao_muda_arquivo() {
        let (m, dir) = manager();
        std::fs::create_dir_all(dir.path().join("77/1-analise")).unwrap();
        std::fs::write(dir.path().join("77/1-analise/resumo.md"), "# Chamado 77: tela em branco\n").unwrap();
        std::fs::create_dir(dir.path().join("docs")).unwrap();
        let found = m.case_candidates().unwrap();
        // Pasta sem número também aparece, sem etapa sugerida e com o segundo tipo.
        assert_eq!((found.len(), found[1].folder.as_str(), found[1].stage.as_deref(), found[1].kind.as_str()), (2, "docs", None, "analysis"));
        assert_eq!((found[0].title.as_str(), found[0].stage.as_deref()), ("tela em branco", Some("analysis")));
        assert!(m.import_cases(vec![CaseImport { folder: "sumiu".into(), stage: "analysis".into(), kind: String::new() }]).is_err());
        m.import_cases(vec![CaseImport { folder: "77".into(), stage: "review".into(), kind: String::new() }]).unwrap();
        assert_eq!(m.case_candidates().unwrap().len(), 1);
        assert_eq!(m.case_board().unwrap().cases[0].case.stage, "review");
    }

    #[test]
    fn duas_pastas_do_mesmo_item_entram_na_importacao() {
        let (m, dir) = manager();
        for name in ["100-a", "100-b", "9"] {
            std::fs::create_dir(dir.path().join(name)).unwrap();
            std::fs::write(dir.path().join(name).join("resumo.md"), "# x\nhttps://github.com/a/b/issues/100").unwrap();
        }
        let found = m.case_candidates().unwrap();
        assert_eq!(found.iter().map(|c| c.folder.as_str()).collect::<Vec<_>>(), ["9", "100-a", "100-b"]);
        let all = found.into_iter().map(|c| CaseImport { folder: c.folder, stage: "analysis".into(), kind: String::new() }).collect();
        assert_eq!(m.import_cases(all).unwrap().len(), 3);
    }

    #[cfg(unix)]
    #[test]
    fn link_na_pasta_nao_e_seguido() {
        let (m, dir) = manager();
        let fora = tempfile::tempdir().unwrap();
        std::fs::write(fora.path().join("resumo.md"), "# segredo").unwrap();
        std::os::unix::fs::symlink(fora.path(), dir.path().join("55")).unwrap();
        std::fs::create_dir(dir.path().join("56")).unwrap();
        std::os::unix::fs::symlink(fora.path().join("resumo.md"), dir.path().join("56/resumo.md")).unwrap();
        let found = m.case_candidates().unwrap();
        assert_eq!(found.iter().map(|c| c.folder.as_str()).collect::<Vec<_>>(), ["56"]);
        assert!(found[0].found.is_empty());
        assert!(m.create_case(input("55")).is_err());
    }

    #[test]
    fn etapa_com_chamado_nao_sai_do_processo() {
        let (m, _dir) = manager();
        m.create_case(input("1")).unwrap();
        let mut settings = m.case_settings().unwrap();
        settings.stages.remove(0);
        assert!(matches!(m.set_case_settings(settings), Err(ManagerError::Conflict(_))));
    }
}
