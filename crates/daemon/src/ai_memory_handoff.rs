//! Handoff do ai-memory no fim da tarefa (ADR 0057): quando uma tarefa de um projeto assenta
//! (`TaskStatus::is_settled`), a CLI dela não tem os hooks do ai-memory e o handoff está ligado em
//! `settings` (`ai_memory.handoff`), o daemon chama `memory_handoff_begin` pela ponte da CLI
//! ([`crate::ai_memory::call_tool`]), com o projeto fixado pela pasta do projeto.
//!
//! - **Só fatos:** resultado, duração e até 30 arquivos alterados (do diff da worktree, quando há, ou
//!   das mudanças da pasta do projeto). Nunca o prompt nem a saída da tarefa.
//! - **Hooks:** a detecção é a simulação de `ai-memory uninstall --only hooks` sem `--apply`; saída
//!   em formato desconhecido é "não sei" e não publica. O Oh My Pi não tem integração com o
//!   ai-memory, então ali os hooks nunca estão presentes.
//! - **Sem falhar a tarefa:** qualquer falha vira aviso no log (`tracing::warn!`); sem a CLI, com a
//!   integração desligada ou com o handoff desativado, nada é feito.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use av_core::{AgentKind, BusMessage, Manager, Project, Task, TaskStatus, WorktreeState};
use serde_json::{Value, json};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::ai_memory_status;
use crate::routes::blocking;

/// Teto de arquivos alterados no handoff.
pub(crate) const MAX_FILES: usize = 30;
/// Prazo da simulação de `ai-memory uninstall --only hooks`.
const HOOKS_TIMEOUT: Duration = Duration::from_secs(10);
/// Teto de tarefas ativas lidas na partida do seguidor.
const ACTIVE_SEED: usize = 5000;

/// Segue o barramento e publica o handoff quando uma tarefa ativa assenta.
///
/// Assina antes de ler as tarefas ativas: nenhuma que já estava rodando e termine logo em seguida
/// fica de fora. Atualizações de uma tarefa já assentada (anotação, etiqueta...) não publicam de novo.
pub(crate) fn spawn(manager: Manager, bin: PathBuf) -> JoinHandle<()> {
    let mut bus = manager.subscribe();
    tokio::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        let mut tracker = Tracker::default();
        let filter = av_core::TaskFilter { active: true, ..av_core::TaskFilter::default() };
        match blocking(&manager, move |m| m.list_tasks(ACTIVE_SEED, None, &filter)).await {
            Ok(tasks) => tracker.seed(tasks.into_iter().map(|task| task.id)),
            Err(e) => tracing::warn!("handoff do ai-memory: não deu para ler as tarefas ativas: {e}"),
        }
        loop {
            match bus.recv().await {
                Ok(BusMessage::TaskUpdated(task)) => {
                    if !tracker.observe(&task) {
                        continue;
                    }
                    let manager = manager.clone();
                    let bin = bin.clone();
                    tokio::spawn(async move {
                        if let Err(e) = publish(&manager, &bin, &task).await {
                            tracing::warn!(task = %task.id, "handoff do ai-memory: {e}");
                        }
                    });
                }
                Ok(BusMessage::TaskDeleted(id)) => tracker.forget(id),
                Ok(_) => {}
                Err(RecvError::Lagged(missed)) => manager.note_bus_lag(missed),
                Err(RecvError::Closed) => break,
            }
        }
    })
}

/// As tarefas ativas que o seguidor acompanha: `true` na passagem para assentada, uma vez só.
#[derive(Default)]
struct Tracker {
    active: HashSet<Uuid>,
}

impl Tracker {
    fn seed(&mut self, ids: impl IntoIterator<Item = Uuid>) {
        self.active.extend(ids);
    }

    fn observe(&mut self, task: &Task) -> bool {
        if !task.status.is_settled() {
            self.active.insert(task.id);
            return false;
        }
        self.active.remove(&task.id)
    }

    fn forget(&mut self, id: Uuid) {
        self.active.remove(&id);
    }
}

/// Publica o handoff de uma tarefa que assentou, se for o caso.
async fn publish(manager: &Manager, bin: &Path, task: &Task) -> Result<(), String> {
    // Chat não é tarefa de projeto; a pergunta aguarda resposta, então a conversa ainda continua.
    if task.spec.chat || task.asking {
        return Ok(());
    }
    let settings = {
        let manager = manager.clone();
        blocking(&manager, |m| Ok(ai_memory_status::effective(m))).await.map_err(|e| e.to_string())?
    };
    if !settings.enabled || !settings.handoff {
        return Ok(());
    }
    let Some(project) = project_of(manager, task).await? else { return Ok(()) };
    // Sem o binário, o ai-memory não está em uso: nada a publicar e nenhum aviso.
    let Some(bin) = ai_memory_status::resolve_binary(bin) else { return Ok(()) };
    if hooks_installed(&bin, task.spec.agent, manager).await? {
        return Ok(());
    }
    let changed = changed_files(task).await;
    let arguments = handoff_arguments(task, changed.as_ref());
    crate::ai_memory::call_tool(&bin, Path::new(&project.path), "memory_handoff_begin", &arguments).await?;
    tracing::info!(task = %task.id, project = %project.id, "handoff do ai-memory deixado para a tarefa");
    Ok(())
}

/// O projeto cadastrado que contém a origem da tarefa (o mais específico, se houver mais de um).
async fn project_of(manager: &Manager, task: &Task) -> Result<Option<Project>, String> {
    let manager = manager.clone();
    let origin = task.origin().to_owned();
    blocking(&manager, move |m| {
        let projects = m.projects()?;
        Ok(projects
            .into_iter()
            .filter(|project| av_core::paths::is_within(&origin, &project.path))
            .max_by_key(|project| project.path.len()))
    })
    .await
    .map_err(|e| e.to_string())
}

/// O que a tarefa alterou: os arquivos (ordenados, até [`MAX_FILES`]) e o total medido.
struct Changed {
    files: Vec<String>,
    total: usize,
}

/// Os argumentos da ferramenta `memory_handoff_begin`: só fatos da tarefa, sem prompt nem saída.
fn handoff_arguments(task: &Task, changed: Option<&Changed>) -> Value {
    let mut arguments = serde_json::Map::new();
    arguments.insert("summary".into(), Value::String(handoff_summary(task, changed)));
    arguments.insert("shared".into(), Value::Bool(false));
    if let Some(files) = changed.map(|changed| &changed.files).filter(|files| !files.is_empty()) {
        arguments.insert("files_touched".into(), json!(files));
    }
    Value::Object(arguments)
}

/// O resumo em frases curtas: resultado, duração e (quando medido) a quantidade de arquivos alterados.
fn handoff_summary(task: &Task, changed: Option<&Changed>) -> String {
    let result = match task.status {
        TaskStatus::Review | TaskStatus::Completed => "concluída com sucesso".to_owned(),
        TaskStatus::Failed => match task.exit_code {
            Some(code) => format!("falhou (código {code})"),
            None => "falhou".to_owned(),
        },
        TaskStatus::Cancelled => "cancelada".to_owned(),
        _ => "terminou".to_owned(),
    };
    let mut summary = format!("Tarefa do {} no agent-vision: {result}", task.spec.agent.label());
    if let (Some(started), Some(finished)) = (task.started_at, task.finished_at) {
        let secs = (finished - started).num_seconds().max(0);
        summary.push_str(&format!(" em {}", duration_words(secs)));
    }
    summary.push('.');
    if let Some(changed) = changed {
        summary.push_str(&format!(" Alterou {} arquivo(s).", changed.total));
    }
    summary
}

fn duration_words(secs: i64) -> String {
    let minutes = secs / 60;
    if minutes < 1 {
        "menos de 1 min".to_owned()
    } else if minutes < 60 {
        format!("{} min", minutes)
    } else {
        format!("{} h {:02} min", minutes / 60, minutes % 60)
    }
}

/// Os arquivos alterados pela tarefa, em ordem, sem repetir e até [`MAX_FILES`]; `None` quando não
/// deu para medir (pasta fora do git, worktree descartada ou diff ilegível).
async fn changed_files(task: &Task) -> Option<Changed> {
    let task = task.clone();
    tokio::task::spawn_blocking(move || {
        let review = if let Some(worktree) = task.worktree.as_ref() {
            if worktree.state == WorktreeState::Discarded {
                return None;
            }
            av_core::git::review(worktree).ok()?
        } else {
            av_core::git::working_changes(Path::new(&task.spec.cwd)).ok()??
        };
        let total = review.files.len() + review.omitted;
        let files = cap_files(review.files.into_iter().map(|file| file.path).collect());
        Some(Changed { files, total })
    })
    .await
    .ok()
    .flatten()
}

fn cap_files(mut files: Vec<String>) -> Vec<String> {
    files.sort();
    files.dedup();
    files.truncate(MAX_FILES);
    files
}

/// Se os hooks do ai-memory estão instalados na CLI `agent`; `Err` quando não deu para saber (saída
/// desconhecida): nesse caso o handoff não é publicado.
async fn hooks_installed(bin: &Path, agent: AgentKind, manager: &Manager) -> Result<bool, String> {
    if agent == AgentKind::Omp {
        return Ok(false);
    }
    let homes = manager.session_homes_handle();
    let codex_home = homes.read().ok().and_then(|homes| homes.clone()).map(|homes| homes.codex);
    let stdout = crate::ai_memory::run(bin, &std::env::temp_dir(), &["uninstall", "--only", "hooks"], HOOKS_TIMEOUT)
        .await
        .map_err(|e| format!("não deu para conferir os hooks do ai-memory: {e}"))?;
    parse_uninstall_hooks(&stdout, agent, codex_home.as_deref()).ok_or_else(|| {
        "a saída de `ai-memory uninstall --only hooks` está num formato desconhecido; nenhum handoff foi deixado".into()
    })
}

/// Lê a simulação do `uninstall --only hooks`: `Some(true)` se a CLI `agent` aparece entre os
/// arquivos que seriam limpos, `Some(false)` se a saída é reconhecida e não a cita, `None` se o
/// formato não é conhecido.
fn parse_uninstall_hooks(stdout: &str, agent: AgentKind, codex_home: Option<&Path>) -> Option<bool> {
    let mut recognized = false;
    let mut found = false;
    for raw in stdout.lines() {
        let line = raw.trim().trim_start_matches('\u{feff}').trim();
        if line.starts_with("Nothing to remove") {
            recognized = true;
            continue;
        }
        let path = if let Some(rest) = line.strip_prefix("would delete ") {
            let rest = rest.trim();
            let path = match rest.rfind(" (") {
                Some(index) if rest.ends_with(')') => &rest[..index],
                _ => rest,
            };
            Some(path.trim().to_owned())
        } else if let Some(rest) = line.strip_prefix("would remove ") {
            rest.rsplit_once(" from ").map(|(_, path)| path.trim().to_owned())
        } else {
            None
        };
        let Some(path) = path else { continue };
        recognized = true;
        if agent_for_config_path(&path, codex_home) == Some(agent) {
            found = true;
        }
    }
    recognized.then_some(found)
}

/// O agente dono de um arquivo de configuração citado pelo ai-memory (só pelo fim do caminho).
fn agent_for_config_path(path: &str, codex_home: Option<&Path>) -> Option<AgentKind> {
    let normalized = normalize_path(path);
    let parts: Vec<&str> = normalized.split('/').filter(|part| !part.is_empty()).collect();
    let base = *parts.last()?;
    let dirs = &parts[..parts.len().saturating_sub(1)];
    if base == ".claude.json" || dirs.iter().any(|dir| *dir == ".claude" || dir.starts_with(".claude-")) {
        return Some(AgentKind::ClaudeCode);
    }
    if dirs.contains(&".codex") || under_dir(&normalized, codex_home) {
        return Some(AgentKind::Codex);
    }
    if parts.len() >= 3
        && parts[parts.len() - 3] == ".gemini"
        && parts[parts.len() - 2] == "config"
        && matches!(base, "hooks.json" | "mcp_config.json")
    {
        return Some(AgentKind::Agy);
    }
    None
}

fn normalize_path(path: &str) -> String {
    let path = path.trim().replace('\\', "/").to_ascii_lowercase();
    path.strip_prefix("//?/").map(str::to_owned).unwrap_or(path)
}

fn under_dir(normalized_path: &str, dir: Option<&Path>) -> bool {
    let Some(dir) = dir else { return false };
    let dir = normalize_path(&dir.to_string_lossy());
    let dir = dir.trim_end_matches('/');
    !dir.is_empty() && (normalized_path == dir || normalized_path.starts_with(&format!("{dir}/")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use av_core::Store;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("av-ai-memory-handoff-{name}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        av_core::paths::canonicalize(&dir).unwrap()
    }

    fn setup(dir: &Path) -> (Manager, Project) {
        let project_dir = dir.join("projeto");
        std::fs::create_dir_all(&project_dir).unwrap();
        let output = std::process::Command::new("git").args(["init", "--quiet"]).current_dir(&project_dir).output().unwrap();
        assert!(output.status.success(), "git init: {}", String::from_utf8_lossy(&output.stderr));
        std::fs::write(project_dir.join("base.txt"), "base\n").unwrap();
        let add = std::process::Command::new("git").args(["add", "base.txt"]).current_dir(&project_dir).output().unwrap();
        assert!(add.status.success(), "git add: {}", String::from_utf8_lossy(&add.stderr));
        let commit = std::process::Command::new("git")
            .args(["-c", "user.name=Teste", "-c", "user.email=teste@example.com", "commit", "--quiet", "-m", "inicio"])
            .current_dir(&project_dir)
            .output()
            .unwrap();
        assert!(commit.status.success(), "git commit: {}", String::from_utf8_lossy(&commit.stderr));
        let manager = Manager::with_binaries(Store::in_memory().unwrap(), Default::default()).unwrap();
        let project = manager.add_project(project_dir.to_str().unwrap(), Some("projeto".into())).unwrap();
        (manager, project)
    }

    fn completed_task(project: &Project, agent: &str) -> Task {
        let now = chrono::Utc::now();
        serde_json::from_value(json!({
            "id": Uuid::new_v4(),
            "agent": agent,
            "prompt": "segredo-do-prompt",
            "cwd": project.path,
            "status": "completed",
            "created_at": now - chrono::Duration::seconds(90),
            "started_at": now - chrono::Duration::seconds(75),
            "finished_at": now,
            "exit_code": 0,
            "session_id": null,
            "cost_usd": null,
            "summary": "saida-secreta",
            "retry_of": null,
            "autonomy": "edit",
            "isolated": false,
            "chat": false,
        }))
        .unwrap()
    }

    /// CLI falsa do ai-memory: `uninstall` responde com `uninstall_body`; `call` grava o 3º argumento.
    fn fake_memory(dir: &Path, uninstall_body: &str, call_log: &Path, uninstall_log: &Path) -> PathBuf {
        let script = format!(
            "if [ \"$1\" = uninstall ]; then printf 'uninstall' > '{ul}'; {uninstall_body}; exit 0; fi\n\
             if [ \"$1\" = call ]; then printf '%s' \"$3\" > '{cl}'; echo '{{\"handoff_id\":\"H1\"}}'; exit 0; fi\n\
             exit 1",
            ul = av_fake_cli::sh_path(uninstall_log),
            cl = av_fake_cli::sh_path(call_log),
        );
        av_fake_cli::sh(&dir.join("ai-memory"), &script)
    }

    #[tokio::test]
    async fn tarefa_concluida_chama_o_binario_falso_com_os_fatos() {
        let dir = temp_dir("fatos");
        let (manager, project) = setup(&dir);
        std::fs::write(Path::new(&project.path).join("mudado.txt"), "oi\n").unwrap();
        let (call_log, uninstall_log) = (dir.join("call.json"), dir.join("uninstall.log"));
        let bin = fake_memory(&dir, "echo 'Nothing to remove. ai-memory wiring not found.'", &call_log, &uninstall_log);
        let task = completed_task(&project, "claude_code");

        publish(&manager, &bin, &task).await.unwrap();

        let arguments: Value = serde_json::from_str(&std::fs::read_to_string(&call_log).unwrap()).unwrap();
        assert_eq!(arguments["shared"], false);
        let summary = arguments["summary"].as_str().unwrap();
        assert!(summary.contains("concluída com sucesso"), "{summary}");
        assert!(summary.contains("1 min"), "{summary}");
        assert!(summary.contains("Alterou 1 arquivo(s)"), "{summary}");
        assert_eq!(arguments["files_touched"], json!(["mudado.txt"]));
        assert!(arguments.get("workspace").is_none() && arguments.get("project").is_none(), "o escopo é o da pasta");
        let sent = arguments.to_string();
        assert!(!sent.contains("segredo-do-prompt"), "sem o prompt: {sent}");
        assert!(!sent.contains("saida-secreta"), "sem a saída: {sent}");
        assert!(std::fs::read_to_string(&uninstall_log).unwrap().contains("uninstall"));
    }

    #[tokio::test]
    async fn com_hooks_presentes_nao_publica_handoff() {
        let dir = temp_dir("hooks");
        let (manager, project) = setup(&dir);
        let (call_log, uninstall_log) = (dir.join("call.json"), dir.join("uninstall.log"));
        let bin = fake_memory(
            &dir,
            "echo 'would remove SessionStart, Stop from /home/x/.claude/settings.json'",
            &call_log,
            &uninstall_log,
        );
        let task = completed_task(&project, "claude_code");

        publish(&manager, &bin, &task).await.unwrap();

        assert!(std::fs::read_to_string(&uninstall_log).unwrap().contains("uninstall"));
        assert!(!call_log.exists(), "com os hooks o ai-memory já deixa o handoff");
    }

    #[tokio::test]
    async fn com_o_binario_ausente_nao_falha() {
        let dir = temp_dir("ausente");
        let (manager, project) = setup(&dir);
        let task = completed_task(&project, "claude_code");
        publish(&manager, &dir.join("nao-existe").join("ai-memory"), &task).await.unwrap();
    }

    #[tokio::test]
    async fn handoff_desligado_em_settings_nao_chama_a_cli() {
        let dir = temp_dir("desligado");
        let (manager, project) = setup(&dir);
        manager.save_setting(ai_memory_status::SETTINGS_KEY, &json!({ "handoff": false })).unwrap();
        let (call_log, uninstall_log) = (dir.join("call.json"), dir.join("uninstall.log"));
        let bin = fake_memory(&dir, "echo 'Nothing to remove. ai-memory wiring not found.'", &call_log, &uninstall_log);
        let task = completed_task(&project, "claude_code");

        publish(&manager, &bin, &task).await.unwrap();

        assert!(!uninstall_log.exists() && !call_log.exists());
    }

    #[tokio::test]
    async fn tarefa_sem_projeto_cadastrado_nao_publica() {
        let dir = temp_dir("sem-projeto");
        let project_dir = dir.join("fora");
        std::fs::create_dir_all(&project_dir).unwrap();
        let manager = Manager::with_binaries(Store::in_memory().unwrap(), Default::default()).unwrap();
        let project = Project {
            id: Uuid::new_v4(),
            name: "fora".into(),
            path: av_core::paths::canonicalize(&project_dir).unwrap().to_string_lossy().into_owned(),
            created_at: chrono::Utc::now(),
            instructions: String::new(),
            defaults: Default::default(),
            paused: false,
            connections: Vec::new(),
            skills: Vec::new(),
            check: None,
            check_command: None,
            origin: None,
        };
        let (call_log, uninstall_log) = (dir.join("call.json"), dir.join("uninstall.log"));
        let bin = fake_memory(&dir, "echo 'Nothing to remove. ai-memory wiring not found.'", &call_log, &uninstall_log);
        let task = completed_task(&project, "claude_code");
        publish(&manager, &bin, &task).await.unwrap();
        assert!(!uninstall_log.exists() && !call_log.exists());
    }

    #[test]
    fn seguidor_so_dispara_na_passagem_para_assentada() {
        let mut tracker = Tracker::default();
        let id = Uuid::new_v4();
        let task = |status: &str| -> Task {
            serde_json::from_value(json!({
                "id": id, "agent": "codex", "prompt": "p", "cwd": "/p", "status": status,
                "created_at": "2026-12-14T10:00:00Z", "started_at": null, "finished_at": null,
                "exit_code": null, "session_id": null, "cost_usd": null, "summary": null, "retry_of": null,
            }))
            .unwrap()
        };
        assert!(!tracker.observe(&task("queued")));
        assert!(!tracker.observe(&task("running")));
        assert!(tracker.observe(&task("completed")));
        assert!(!tracker.observe(&task("completed")), "uma atualização depois de assentada não repete");
        tracker.seed([id]);
        assert!(tracker.observe(&task("completed")));
        tracker.forget(id);
        assert!(!tracker.observe(&task("completed")));
        assert!(!tracker.observe(&task("failed")));
    }

    #[test]
    fn deteccao_dos_hooks_le_a_simulacao_do_uninstall() {
        let claude =
            "would remove SessionStart, Stop from C:\\Users\\x\\.claude\\settings.json\n(dry-run; pass --apply to remove)\n";
        assert_eq!(parse_uninstall_hooks(claude, AgentKind::ClaudeCode, None), Some(true));
        assert_eq!(parse_uninstall_hooks(claude, AgentKind::Codex, None), Some(false));
        assert_eq!(
            parse_uninstall_hooks("Nothing to remove. ai-memory wiring not found.\n", AgentKind::ClaudeCode, None),
            Some(false)
        );
        let codex = "would remove SessionStart, Stop from D:\\Codex-Home\\hooks.json\nwould remove ai-memory from d:/codex-home/config.toml\n";
        assert_eq!(parse_uninstall_hooks(codex, AgentKind::Codex, Some(Path::new("D:\\Codex-Home"))), Some(true));
        let agy = "would remove SessionStart from C:\\Users\\x\\.gemini\\config\\hooks.json\n";
        assert_eq!(parse_uninstall_hooks(agy, AgentKind::Agy, None), Some(true));
        let gemini = "would remove SessionStart from C:\\Users\\x\\.gemini\\settings.json\n";
        assert_eq!(parse_uninstall_hooks(gemini, AgentKind::Agy, None), Some(false));
        assert_eq!(parse_uninstall_hooks("formato novo\n", AgentKind::ClaudeCode, None), None);
    }

    #[test]
    fn arquivos_alterados_sao_ordenados_unicos_e_limitados_a_trinta() {
        let mut files: Vec<String> = (0..35).rev().map(|i| format!("f{i:02}.rs")).collect();
        files.push("f00.rs".into());
        let capped = cap_files(files);
        assert_eq!(capped.len(), MAX_FILES);
        assert_eq!(capped.first().map(String::as_str), Some("f00.rs"));
        assert_eq!(capped.last().map(String::as_str), Some("f29.rs"));
        assert_eq!(capped.iter().filter(|file| *file == "f00.rs").count(), 1);
    }
}
