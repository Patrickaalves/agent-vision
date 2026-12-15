//! Ligação do ai-memory nas CLIs a pedido (ADR 0045): prévia e aplicação pelos comandos oficiais
//! (`install-hooks`/`install-mcp`), detecção pelo `uninstall --only hooks|mcp` sem `--apply`,
//! servidor em Docker e marcador `.ai-memory.toml` do projeto.
//!
//! - **Nunca edita a configuração das CLIs à mão:** só chama a CLI do ai-memory, que preserva o que
//!   não é dela. A prévia roda sem `--apply` e não altera nada; aplicar exige confirmação explícita e
//!   roda como job.
//! - **Nomes por CLI:** Claude Code é `claude-code`, Codex é `codex` e Antigravity é
//!   `antigravity-cli`. O Oh My Pi não tem integração: o motivo vem no lugar dos nomes.
//! - **Endereço:** `AV_AI_MEMORY_URL` ou `http://127.0.0.1:49374`, sempre validado como loopback
//!   (`ai_memory_status::loopback_base`).
//! - **Docker:** só age quando o Docker existe e responde; ausente, o estado diz o que falta. A
//!   imagem é fixada pelo digest e os dados ficam no volume nomeado `ai-memory-data`.
//! - **Marcador:** `.ai-memory.toml` na raiz do projeto, criado só a pedido; não substitui um que já
//!   existe.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use av_core::AgentKind;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;

use crate::ai_memory_status;

/// Nome do contêiner do servidor reconhecido no Docker.
pub(crate) const CONTAINER_NAME: &str = "ai-memory";
/// Volume com os dados do servidor: apagar o contêiner não apaga a memória.
pub(crate) const VOLUME_NAME: &str = "ai-memory-data";
/// Política de reinício do contêiner criado.
pub(crate) const RESTART_POLICY: &str = "unless-stopped";
/// Imagem do servidor fixada pelo digest (a tag pode ser movida pelo autor; o digest não).
pub(crate) const PINNED_IMAGE: &str = "akitaonrails/ai-memory@sha256:699db63c4c26227a975d15d58ebccb91e7e03a0e3ff19d92986c79eb38d21dd2";
/// Porta do servidor dentro do contêiner.
pub(crate) const CONTAINER_PORT: u16 = 49374;
/// Nome do marcador de escopo do ai-memory na pasta do projeto.
pub(crate) const MARKER_FILE: &str = ".ai-memory.toml";
/// Espaço padrão do ai-memory quando o marcador não diz outro.
pub(crate) const DEFAULT_WORKSPACE: &str = "default";

/// Prazo dos comandos `install-*`/`uninstall` do ai-memory.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(60);
/// Prazo da simulação de `uninstall --only hooks|mcp`.
const WIRING_TIMEOUT: Duration = Duration::from_secs(10);
/// Prazo de um comando comum do Docker.
const DOCKER_TIMEOUT: Duration = Duration::from_secs(15);
/// Prazo do `docker run`, que pode baixar a imagem.
const DOCKER_CREATE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// Teto da saída guardada de cada comando.
const MAX_OUTPUT_BYTES: usize = 256 * 1024;
/// Tentativas do `spawn` quando o executável está "ocupado" (`ETXTBSY`).
const BUSY_RETRIES: u32 = 5;

/// O que se liga no agente.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Hooks,
    Mcp,
}

impl Kind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Hooks => "hooks",
            Self::Mcp => "mcp",
        }
    }
}

/// Erro da ligação: pedido inválido, estado que impede a ação ou falha do programa externo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SetupError {
    Invalid(String),
    Conflict(String),
    Failed(String),
}

impl std::fmt::Display for SetupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid(message) | Self::Conflict(message) | Self::Failed(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for SetupError {}

/// O caminho da CLI e os endereços com que a configuração trabalha.
#[derive(Debug, Clone)]
pub(crate) struct Setup {
    bin: PathBuf,
    url: String,
    docker: PathBuf,
}

impl Setup {
    /// O ambiente do daemon (`AV_AI_MEMORY_BIN`, `AV_AI_MEMORY_URL` e `docker` no `PATH`).
    pub(crate) fn from_env() -> Self {
        let url = std::env::var("AV_AI_MEMORY_URL")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| ai_memory_status::DEFAULT_URL.to_owned());
        Self { bin: crate::ai_memory::bin(), url, docker: PathBuf::from("docker") }
    }

    fn base_url(&self) -> Result<String, SetupError> {
        ai_memory_status::loopback_base(&self.url).map_err(|why| {
            SetupError::Invalid(format!(
                "a URL do ai-memory não é aceita ({why}); use http://127.0.0.1:49374 em AV_AI_MEMORY_URL"
            ))
        })
    }

    fn resolve_bin(&self) -> Result<PathBuf, SetupError> {
        ai_memory_status::resolve_binary(&self.bin).ok_or_else(|| {
            SetupError::Invalid(
                "o ai-memory não foi encontrado em AV_AI_MEMORY_BIN nem no PATH; instale o programa ou aponte a variável para ele"
                    .into(),
            )
        })
    }

    /// Os argumentos da CLI para o agente; recusa o Oh My Pi (sem integração) e URL fora de loopback.
    fn install_args(&self, agent: AgentKind, kind: Kind, apply: bool) -> Result<Vec<String>, SetupError> {
        let base = self.base_url()?;
        let name = cli_name(agent).ok_or_else(|| unsupported(agent))?;
        let mut args = match kind {
            Kind::Hooks => vec!["install-hooks".to_owned(), "--agent".into(), name.into(), "--server-url".into(), base],
            Kind::Mcp => vec!["install-mcp".to_owned(), "--client".into(), name.into(), "--server-url".into(), base],
        };
        if apply {
            args.push("--apply".into());
        }
        Ok(args)
    }

    /// Confere o pedido sem rodar nada: confirmação, agente com suporte, URL e binário presente.
    pub(crate) fn validate_install(&self, agent: AgentKind, kind: Kind, apply: bool, confirm: bool) -> Result<(), SetupError> {
        if apply && !confirm {
            return Err(SetupError::Invalid("confirme a aplicação depois da prévia (envie confirm=true)".into()));
        }
        self.install_args(agent, kind, apply)?;
        self.resolve_bin().map(|_| ())
    }

    /// Roda `install-hooks`/`install-mcp` (sem `--apply` na prévia, com `--apply` só após a confirmação).
    pub(crate) async fn run_install(
        &self,
        agent: AgentKind,
        kind: Kind,
        apply: bool,
        confirm: bool,
    ) -> Result<InstallOutput, SetupError> {
        if apply && !confirm {
            return Err(SetupError::Invalid("confirme a aplicação depois da prévia (envie confirm=true)".into()));
        }
        let args = self.install_args(agent, kind, apply)?;
        let bin = self.resolve_bin()?;
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let ran = run_command(&bin, &std::env::temp_dir(), &arg_refs, INSTALL_TIMEOUT)
            .await
            .map_err(SetupError::Failed)?;
        let command = format!("ai-memory {}", args.join(" "));
        if !ran.success {
            let why = first_line(&ran.stderr, &ran.stdout);
            return Err(SetupError::Failed(format!("`{command}` falhou{why}")));
        }
        Ok(InstallOutput { agent, kind, command, stdout: ran.stdout, stderr: ran.stderr, applied: apply })
    }

    /// Matriz de ligação por CLI, lida das simulações de `uninstall --only hooks` e `--only mcp`.
    pub(crate) async fn wiring(&self, codex_home: Option<&Path>) -> Result<Wiring, SetupError> {
        let base = self.base_url()?;
        let Some(bin) = ai_memory_status::resolve_binary(&self.bin) else {
            let problem = "o ai-memory não foi encontrado em AV_AI_MEMORY_BIN nem no PATH; instale o programa ou aponte a variável para ele".to_owned();
            return Ok(Wiring { agents: agent_wiring(&[], &[], Some(&problem)), problem: Some(problem) });
        };
        let hooks = dry_run_uninstall(&bin, &base, Kind::Hooks, codex_home).await?;
        let mcp = dry_run_uninstall(&bin, &base, Kind::Mcp, codex_home).await?;
        Ok(Wiring { agents: agent_wiring(&hooks, &mcp, None), problem: None })
    }

    /// Estado do Docker e do contêiner do servidor. Nunca falha: o problema vira `problem`.
    pub(crate) async fn docker_state(&self) -> DockerState {
        let Some(docker) = ai_memory_status::resolve_binary(&self.docker) else {
            return DockerState {
                installed: false,
                running: false,
                server_os: None,
                version: None,
                container: None,
                problem: "o Docker não está instalado (ou não está no PATH)".into(),
            };
        };
        let temp = std::env::temp_dir();
        let args = ["version", "--format", "{{.Server.Os}}|{{.Server.Version}}"];
        match run_command(&docker, &temp, &args, DOCKER_TIMEOUT).await {
            Ok(ran) if ran.success => {
                let line = ran.stdout.trim();
                let Some((os, version)) = line.split_once('|') else {
                    return DockerState {
                        installed: true,
                        running: false,
                        server_os: None,
                        version: None,
                        container: None,
                        problem: format!("o Docker respondeu num formato inesperado: {line:?}"),
                    };
                };
                let server_os = os.trim().to_owned();
                let version = version.trim().to_owned();
                let mut state = DockerState {
                    installed: true,
                    running: true,
                    server_os: (!server_os.is_empty()).then(|| server_os.clone()),
                    version: (!version.is_empty()).then_some(version),
                    container: None,
                    problem: String::new(),
                };
                if server_os != "linux" {
                    state.problem = format!(
                        "o Docker está em modo de contêineres {server_os:?}; o ai-memory precisa de contêineres Linux (no Docker Desktop: \"Switch to Linux containers\")"
                    );
                    return state;
                }
                state.container = container_state(&docker).await;
                state
            }
            Ok(ran) => DockerState::not_running(Some(first_line(&ran.stderr, &ran.stdout))),
            Err(e) => DockerState::not_running(Some(format!(": {e}"))),
        }
    }

    /// Confere o estado do Docker e do contêiner antes de abrir o job de iniciar ou parar.
    pub(crate) async fn validate_docker(&self, action: DockerAction) -> Result<(), SetupError> {
        let state = self.docker_state().await;
        check_docker_state(action, &state)
    }

    /// Executa `start` ou `stop` no contêiner do servidor (comando oficial do Docker).
    pub(crate) async fn docker_run(&self, action: DockerAction) -> Result<ActionOutput, SetupError> {
        let state = self.docker_state().await;
        check_docker_state(action, &state)?;
        let docker = ai_memory_status::resolve_binary(&self.docker)
            .ok_or_else(|| SetupError::Conflict("o Docker não está instalado (ou não está no PATH)".into()))?;
        let args: Vec<String> = match action {
            DockerAction::Stop => vec!["stop".into(), CONTAINER_NAME.into()],
            DockerAction::Start if state.container.is_some() => vec!["start".into(), CONTAINER_NAME.into()],
            DockerAction::Start => self.docker_run_args()?,
        };
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let timeout = if action == DockerAction::Start && state.container.is_none() {
            DOCKER_CREATE_TIMEOUT
        } else {
            DOCKER_TIMEOUT
        };
        let ran = run_command(&docker, &std::env::temp_dir(), &arg_refs, timeout).await.map_err(SetupError::Failed)?;
        let command = format!("docker {}", args.join(" "));
        if !ran.success {
            let why = first_line(&ran.stderr, &ran.stdout);
            return Err(SetupError::Failed(format!("`{command}` falhou{why}")));
        }
        Ok(ActionOutput { action: action.as_str().into(), command, stdout: ran.stdout, stderr: ran.stderr })
    }

    fn docker_run_args(&self) -> Result<Vec<String>, SetupError> {
        let base = self.base_url()?;
        let url = reqwest::Url::parse(&base).map_err(|e| SetupError::Invalid(format!("endereço do ai-memory inválido: {e}")))?;
        let port = url.port_or_known_default().unwrap_or(CONTAINER_PORT);
        Ok(vec![
            "run".into(),
            "-d".into(),
            "--name".into(),
            CONTAINER_NAME.into(),
            "--restart".into(),
            RESTART_POLICY.into(),
            "-p".into(),
            format!("127.0.0.1:{port}:{CONTAINER_PORT}"),
            "-v".into(),
            format!("{VOLUME_NAME}:/data"),
            PINNED_IMAGE.into(),
        ])
    }
}

/// O nome que o ai-memory usa para o agente; `None` quando não há integração (Oh My Pi).
pub(crate) fn cli_name(agent: AgentKind) -> Option<&'static str> {
    match agent {
        AgentKind::ClaudeCode => Some("claude-code"),
        AgentKind::Codex => Some("codex"),
        AgentKind::Agy => Some("antigravity-cli"),
        AgentKind::Omp => None,
    }
}

fn unsupported(agent: AgentKind) -> SetupError {
    SetupError::Invalid(format!(
        "o ai-memory não tem suporte a hooks nem MCP para o {}; nada a ligar",
        agent.label()
    ))
}

/// Resultado de uma prévia ou aplicação.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct InstallOutput {
    pub agent: AgentKind,
    pub kind: Kind,
    /// O comando sem o caminho do executável (`ai-memory install-hooks ...`).
    pub command: String,
    pub stdout: String,
    pub stderr: String,
    pub applied: bool,
}

/// Uma CLI na matriz de ligação.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct AgentWiring {
    pub agent: AgentKind,
    pub label: String,
    /// Nome do agente para o ai-memory; `None` quando não há suporte.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub supported: bool,
    pub hooks: bool,
    pub mcp: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// Matriz de ligação das CLIs (`GET /api/ai-memory/wiring`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Wiring {
    pub agents: Vec<AgentWiring>,
    /// Por que não deu para detectar (sem a CLI, por exemplo); vazio/ausente quando deu.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

fn agent_wiring(hooks: &[AgentKind], mcp: &[AgentKind], problem: Option<&str>) -> Vec<AgentWiring> {
    AgentKind::ALL
        .into_iter()
        .map(|agent| match cli_name(agent) {
            Some(name) => AgentWiring {
                agent,
                label: agent.label().into(),
                name: Some(name.into()),
                supported: true,
                hooks: hooks.contains(&agent),
                mcp: mcp.contains(&agent),
                problem: problem.map(str::to_owned),
            },
            None => AgentWiring {
                agent,
                label: agent.label().into(),
                name: None,
                supported: false,
                hooks: false,
                mcp: false,
                problem: Some(format!("o ai-memory não tem integração (hooks nem MCP) com o {}", agent.label())),
            },
        })
        .collect()
}

/// Simulação de `uninstall --only <tipo>`: devolve os agentes com aquele tipo de ligação.
async fn dry_run_uninstall(
    bin: &Path,
    base: &str,
    kind: Kind,
    codex_home: Option<&Path>,
) -> Result<Vec<AgentKind>, SetupError> {
    let mcp_url = format!("{base}/mcp");
    let mut args = vec!["uninstall", "--only", kind.as_str()];
    // O `uninstall --only mcp` só reconhece a entrada com o endereço exato; no padrão, omitir serve.
    if kind == Kind::Mcp && base != ai_memory_status::DEFAULT_URL {
        args.push("--server-url");
        args.push(&mcp_url);
    }
    let ran = run_command(bin, &std::env::temp_dir(), &args, WIRING_TIMEOUT).await.map_err(SetupError::Failed)?;
    if !ran.success {
        let why = first_line(&ran.stderr, &ran.stdout);
        return Err(SetupError::Failed(format!(
            "`ai-memory uninstall --only {}` (simulação) falhou{why}",
            kind.as_str()
        )));
    }
    parse_uninstall(&ran.stdout, codex_home).ok_or_else(|| {
        SetupError::Failed(format!(
            "a saída de `ai-memory uninstall --only {}` tem um formato desconhecido; nada foi concluído",
            kind.as_str()
        ))
    })
}

/// Lê a simulação do `uninstall`: `Some(agentes citados)` quando o formato é reconhecido (`Nothing
/// to remove` ou linhas `would remove`/`would delete`), `None` quando começa um formato novo.
fn parse_uninstall(stdout: &str, codex_home: Option<&Path>) -> Option<Vec<AgentKind>> {
    let mut recognized = false;
    let mut found = Vec::new();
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
        if let Some(agent) = agent_for_config_path(&path, codex_home)
            && !found.contains(&agent)
        {
            found.push(agent);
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

/// Estado do servidor no Docker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct DockerState {
    pub installed: bool,
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_os: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container: Option<ContainerState>,
    /// Por que o Docker ou o contêiner não está pronto; vazio quando está.
    pub problem: String,
}

impl DockerState {
    fn not_running(detail: Option<String>) -> Self {
        let mut problem = "o Docker não está respondendo; abra o Docker Desktop ou inicie o serviço do Docker".to_owned();
        if let Some(detail) = detail.filter(|text| !text.is_empty()) {
            problem.push_str(&format!(" ({})", detail.trim_start_matches(": ")));
        }
        Self { installed: true, running: false, server_os: None, version: None, container: None, problem }
    }
}

/// O contêiner `ai-memory` encontrado no Docker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct ContainerState {
    pub running: bool,
    pub status: String,
    pub restart: String,
    pub image: String,
    /// Se usa exatamente a imagem fixada por digest.
    pub pinned: bool,
}

async fn container_state(docker: &Path) -> Option<ContainerState> {
    let args = [
        "inspect",
        "--type",
        "container",
        CONTAINER_NAME,
        "--format",
        "{{.State.Running}}|{{.State.Status}}|{{.HostConfig.RestartPolicy.Name}}|{{.Config.Image}}",
    ];
    let ran = run_command(docker, &std::env::temp_dir(), &args, DOCKER_TIMEOUT).await.ok()?;
    ran.success.then(|| parse_container_inspect(&ran.stdout)).flatten()
}

fn parse_container_inspect(stdout: &str) -> Option<ContainerState> {
    let line = stdout.lines().map(str::trim).find(|line| !line.is_empty())?;
    let mut fields = line.splitn(4, '|');
    let running = fields.next()?.trim();
    let status = fields.next()?.trim().to_owned();
    let restart = fields.next()?.trim().to_owned();
    let image = fields.next()?.trim().to_owned();
    Some(ContainerState { running: running == "true", status, restart, pinned: image == PINNED_IMAGE, image })
}

/// Ações sobre o servidor em Docker.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DockerAction {
    Start,
    Stop,
}

impl DockerAction {
    pub(crate) fn parse(raw: &str) -> Result<Self, SetupError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "start" => Ok(Self::Start),
            "stop" => Ok(Self::Stop),
            other => Err(SetupError::Invalid(format!("ação de servidor desconhecida: {other:?} (use start ou stop)"))),
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
        }
    }

    pub(crate) fn subject(self) -> &'static str {
        match self {
            Self::Start => "iniciar o servidor do ai-memory",
            Self::Stop => "parar o servidor do ai-memory",
        }
    }
}

fn check_docker_state(action: DockerAction, state: &DockerState) -> Result<(), SetupError> {
    if !state.installed {
        return Err(SetupError::Conflict(state.problem.clone()));
    }
    if !state.running || state.server_os.as_deref() != Some("linux") {
        return Err(SetupError::Conflict(state.problem.clone()));
    }
    match action {
        DockerAction::Stop if state.container.is_none() => {
            Err(SetupError::Conflict("não existe contêiner ai-memory para parar; inicie o servidor primeiro".into()))
        }
        DockerAction::Start if state.container.as_ref().is_some_and(|container| !container.pinned) => {
            let image = state.container.as_ref().map(|container| container.image.as_str()).unwrap_or("");
            Err(SetupError::Conflict(format!(
                "existe um contêiner ai-memory que não usa a imagem fixada desta instalação ({image}); nada foi feito"
            )))
        }
        _ => Ok(()),
    }
}

/// Resultado de uma ação no Docker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct ActionOutput {
    pub action: String,
    /// O comando sem o caminho do executável (`docker run ...`).
    pub command: String,
    pub stdout: String,
    pub stderr: String,
}

/// O `.ai-memory.toml` criado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct MarkerCreated {
    pub path: String,
    pub workspace: String,
    pub project: String,
}

/// Se o projeto tem o marcador, e onde ele fica.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct MarkerState {
    pub path: String,
    pub exists: bool,
}

/// Diz se a raiz do projeto tem o `.ai-memory.toml`, sem ler o conteúdo nem seguir link simbólico (um link conta
/// como existente: criar por cima seria recusado do mesmo jeito).
pub(crate) fn marker_state(project_dir: &Path) -> MarkerState {
    let dir = av_core::paths::canonicalize(project_dir).unwrap_or_else(|_| project_dir.to_owned());
    let path = dir.join(MARKER_FILE);
    MarkerState { exists: std::fs::symlink_metadata(&path).is_ok(), path: path.display().to_string() }
}

/// Cria o `.ai-memory.toml` na raiz do projeto, sem sobrescrever um que já existe.
pub(crate) fn write_marker(
    project_dir: &Path,
    workspace: Option<&str>,
    project: Option<&str>,
) -> Result<MarkerCreated, SetupError> {
    let dir = av_core::paths::canonicalize(project_dir)
        .map_err(|e| SetupError::Invalid(format!("pasta do projeto inválida ({}): {e}", project_dir.display())))?;
    if !dir.is_dir() {
        return Err(SetupError::Invalid(format!("a pasta do projeto não existe: {}", dir.display())));
    }
    let folder_name = dir
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .ok_or_else(|| SetupError::Invalid("não deu para usar o nome da pasta do projeto; informe project".into()))?;
    let workspace = workspace.map(str::trim).filter(|value| !value.is_empty()).unwrap_or(DEFAULT_WORKSPACE);
    let project = project.map(str::trim).filter(|value| !value.is_empty()).unwrap_or(folder_name);
    for (label, value) in [("workspace", workspace), ("project", project)] {
        if value.chars().any(char::is_control) {
            return Err(SetupError::Invalid(format!("o {label} do marcador não pode ter caracteres de controle")));
        }
    }
    let path = dir.join(MARKER_FILE);
    let content = marker_toml(workspace, project);
    use std::io::Write;
    let mut file = match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(SetupError::Conflict(format!("o projeto já tem {MARKER_FILE}")));
        }
        Err(e) => return Err(SetupError::Failed(format!("não deu para criar {}: {e}", path.display()))),
    };
    file.write_all(content.as_bytes())
        .map_err(|e| SetupError::Failed(format!("não deu para gravar {}: {e}", path.display())))?;
    Ok(MarkerCreated {
        path: path.display().to_string(),
        workspace: workspace.to_owned(),
        project: project.to_owned(),
    })
}

fn marker_toml(workspace: &str, project: &str) -> String {
    format!(
        "# marcador do ai-memory: fixa o espaço e o projeto desta pasta\nworkspace = {}\nproject = {}\n",
        toml_string(workspace),
        toml_string(project)
    )
}

fn toml_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

/// O que um comando rodado escreveu, já sem cores e sem o log de partida.
struct Ran {
    success: bool,
    stdout: String,
    stderr: String,
}

/// Roda um programa por `av_core::process::spawn` com prazo e saída limitada.
async fn run_command(program: &Path, cwd: &Path, args: &[&str], limit: Duration) -> Result<Ran, String> {
    let resolved = av_core::process::resolve_program(program, cwd);
    let mut command = tokio::process::Command::new(&resolved);
    command.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = spawn_when_not_busy(&mut command).await.map_err(|e| {
        format!("não deu para rodar {}: {}", program.display(), av_core::process::spawn_error(&resolved, &e))
    })?;
    let mut stdout = child.stdout.take().expect("stdout").take(MAX_OUTPUT_BYTES as u64 + 1);
    let mut stderr = child.stderr.take().expect("stderr").take(MAX_OUTPUT_BYTES as u64 + 1);
    let work = async {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let read_out = stdout.read_to_end(&mut out);
        let read_err = stderr.read_to_end(&mut err);
        let (a, b) = tokio::join!(read_out, read_err);
        a.map_err(|e| format!("falha ao ler a saída de {}: {e}", program.display()))?;
        b.map_err(|e| format!("falha ao ler o erro de {}: {e}", program.display()))?;
        let status = child.wait().await.map_err(|e| format!("falha ao esperar {}: {e}", program.display()))?;
        Ok::<_, String>((status, out, err))
    };
    let Ok(outcome) = tokio::time::timeout(limit, work).await else {
        child.terminate(Duration::from_secs(2)).await;
        return Err(format!("{} não respondeu em {} s", program.display(), limit.as_secs()));
    };
    let (status, mut out, mut err) = outcome?;
    out.truncate(MAX_OUTPUT_BYTES);
    err.truncate(MAX_OUTPUT_BYTES);
    Ok(Ran {
        success: status.success(),
        stdout: clean_output(&String::from_utf8_lossy(&out)),
        stderr: clean_output(&String::from_utf8_lossy(&err)),
    })
}

/// `spawn` que tenta de novo quando o executável está aberto para escrita (`ETXTBSY`), como no
/// `ai_memory::run`.
async fn spawn_when_not_busy(command: &mut tokio::process::Command) -> std::io::Result<av_core::process::Spawned> {
    let mut attempt = 0;
    loop {
        match av_core::process::spawn(command) {
            Err(e) if text_busy(&e) && attempt < BUSY_RETRIES => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(10 << attempt)).await;
            }
            result => return result,
        }
    }
}

#[cfg(unix)]
fn text_busy(e: &std::io::Error) -> bool {
    e.raw_os_error() == Some(libc::ETXTBSY)
}

#[cfg(not(unix))]
fn text_busy(_: &std::io::Error) -> bool {
    false
}

/// Tira cores ANSI, o prefixo `\\?\` dos caminhos do Windows e as linhas de log de partida da CLI.
fn clean_output(raw: &str) -> String {
    let cleaned = strip_ansi(raw);
    let cleaned = cleaned.replace("\\\\?\\", "");
    let kept: Vec<&str> = cleaned.lines().filter(|line| !is_startup_log(line)).collect();
    kept.join("\n").trim().to_owned()
}

fn strip_ansi(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for next in chars.by_ref() {
                    if next.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

/// A linha de partida que o ai-memory escreve no stderr: `2026-10-08T12:05:56Z  INFO ai-memory...`.
fn is_startup_log(line: &str) -> bool {
    let bytes = line.as_bytes();
    if bytes.len() < 24 || bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' {
        return false;
    }
    if !bytes[..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return false;
    }
    let rest = line[11..].trim_start();
    let Some(space) = rest.find(|c: char| c.is_whitespace()) else { return false };
    let level = rest[space..].split_whitespace().next().unwrap_or("");
    matches!(level, "INFO" | "DEBUG" | "TRACE")
}

/// `": <primeira linha útil>"` do erro ou da saída, ou vazio.
fn first_line(stderr: &str, stdout: &str) -> String {
    for text in [stderr, stdout] {
        if let Some(line) = text.lines().map(str::trim).find(|line| !line.is_empty()) {
            return format!(": {line}");
        }
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("av-ai-memory-setup-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        av_core::paths::canonicalize(&dir).unwrap()
    }

    fn setup_with(dir: &Path, bin: PathBuf, url: &str) -> Setup {
        Setup { bin, url: url.into(), docker: dir.join("sem-docker") }
    }

    /// CLI falsa do ai-memory: registra os argumentos e toca `applied` quando recebe `--apply`.
    fn fake_memory(dir: &Path) -> (PathBuf, PathBuf, PathBuf) {
        let log = dir.join("args.log");
        let applied = dir.join("applied");
        let script = format!(
            "printf '%s\\n' \"$*\" >> '{log}'\n\
             case \"$*\" in *--apply*) printf 'aplicado' > '{applied}' ;; esac\n\
             if [ \"$1\" = install-hooks ] || [ \"$1\" = install-mcp ]; then echo 'prévia ok'; exit 0; fi\n\
             exit 1",
            log = av_fake_cli::sh_path(&log),
            applied = av_fake_cli::sh_path(&applied),
        );
        let bin = av_fake_cli::sh(&dir.join("ai-memory"), &script);
        (bin, log, applied)
    }

    #[tokio::test]
    async fn previa_nao_aplica_e_aplicar_so_depois_de_confirmar() {
        let dir = temp_dir("install");
        let (bin, log, applied) = fake_memory(&dir);
        let setup = setup_with(&dir, bin, "http://127.0.0.1:49374");

        let preview = setup.run_install(AgentKind::ClaudeCode, Kind::Hooks, false, false).await.unwrap();
        assert!(!preview.applied);
        assert_eq!(preview.command, "ai-memory install-hooks --agent claude-code --server-url http://127.0.0.1:49374");
        assert_eq!(preview.stdout, "prévia ok");
        assert!(!applied.exists(), "a prévia nunca passa --apply");
        let logged = std::fs::read_to_string(&log).unwrap();
        assert_eq!(logged.trim(), "install-hooks --agent claude-code --server-url http://127.0.0.1:49374");
        assert!(!logged.contains("--apply"));

        // Sem confirmação, aplicar é recusado sem rodar a CLI.
        std::fs::remove_file(&log).unwrap();
        let refused = setup.run_install(AgentKind::ClaudeCode, Kind::Hooks, true, false).await.unwrap_err();
        assert!(matches!(refused, SetupError::Invalid(_)));
        assert!(refused.to_string().contains("confirme"), "{refused}");
        assert!(!log.exists() && !applied.exists(), "nada rodou sem confirmação");

        // Com confirmação, o comando recebe --apply.
        let applied_out = setup.run_install(AgentKind::ClaudeCode, Kind::Hooks, true, true).await.unwrap();
        assert!(applied_out.applied);
        let logged = std::fs::read_to_string(&log).unwrap();
        assert!(logged.contains("--apply"), "{logged}");
        assert!(applied.exists());
    }

    #[tokio::test]
    async fn nomes_por_cli_e_oh_my_pi_sem_suporte() {
        let dir = temp_dir("nomes");
        let (bin, log, _) = fake_memory(&dir);
        let setup = setup_with(&dir, bin, "http://localhost:49500");

        let mcp = setup.run_install(AgentKind::Agy, Kind::Mcp, false, false).await.unwrap();
        assert_eq!(mcp.command, "ai-memory install-mcp --client antigravity-cli --server-url http://127.0.0.1:49500");
        let codex = setup.run_install(AgentKind::Codex, Kind::Hooks, false, false).await.unwrap();
        assert_eq!(codex.command, "ai-memory install-hooks --agent codex --server-url http://127.0.0.1:49500");
        let logged = std::fs::read_to_string(&log).unwrap();
        assert!(logged.contains("install-mcp --client antigravity-cli"), "{logged}");
        assert!(logged.contains("install-hooks --agent codex"), "{logged}");

        let omp = setup.run_install(AgentKind::Omp, Kind::Hooks, false, false).await.unwrap_err();
        assert!(matches!(omp, SetupError::Invalid(_)));
        let message = omp.to_string();
        assert!(message.contains("Oh My Pi") && message.contains("não tem suporte"), "{message}");
    }

    #[tokio::test]
    async fn deteccao_le_a_saida_do_uninstall_dos_hooks_e_do_mcp() {
        let dir = temp_dir("wiring");
        let log = dir.join("wiring.log");
        let script = format!(
            "printf '%s\\n' \"$*\" >> '{log}'\n\
             if [ \"$1\" = uninstall ]; then\n\
               if [ \"$3\" = hooks ]; then\n\
                 echo 'would remove SessionStart, Stop from /home/x/.claude/settings.json';\n\
               else\n\
                 echo 'would remove ai-memory from /home/x/.codex/config.toml';\n\
                 echo 'would remove ai-memory from /home/x/.gemini/config/mcp_config.json';\n\
               fi\n\
               echo '(dry-run; pass --apply to remove)';\n\
               exit 0;\n\
             fi\n\
             exit 1",
            log = av_fake_cli::sh_path(&log),
        );
        let bin = av_fake_cli::sh(&dir.join("ai-memory"), &script);
        let setup = setup_with(&dir, bin, "http://127.0.0.1:49500");

        let wiring = setup.wiring(None).await.unwrap();
        assert!(wiring.problem.is_none());
        let by = |agent: AgentKind| wiring.agents.iter().find(|item| item.agent == agent).unwrap();
        assert!(by(AgentKind::ClaudeCode).hooks && !by(AgentKind::ClaudeCode).mcp);
        assert!(!by(AgentKind::Codex).hooks && by(AgentKind::Codex).mcp);
        assert!(by(AgentKind::Agy).mcp && !by(AgentKind::Agy).hooks);
        let omp = by(AgentKind::Omp);
        assert!(!omp.supported && !omp.hooks && !omp.mcp);
        assert!(omp.problem.as_deref().is_some_and(|problem| problem.contains("Oh My Pi") && problem.contains("não tem")));
        assert_eq!(by(AgentKind::ClaudeCode).name.as_deref(), Some("claude-code"));
        assert_eq!(by(AgentKind::Agy).name.as_deref(), Some("antigravity-cli"));

        let logged = std::fs::read_to_string(&log).unwrap();
        assert!(logged.lines().any(|line| line == "uninstall --only hooks"), "{logged}");
        assert!(
            logged.contains("uninstall --only mcp --server-url http://127.0.0.1:49500/mcp"),
            "o uninstall de mcp recebe o endereço completo: {logged}"
        );
        assert!(!logged.contains("--apply"), "a detecção é só simulação: {logged}");
    }

    #[test]
    fn leitura_da_simulacao_do_uninstall() {
        assert_eq!(parse_uninstall("Nothing to remove. ai-memory wiring not found.\n", None), Some(vec![]));
        let claude = "would remove SessionStart, Stop from C:\\Users\\x\\.claude\\settings.json\n";
        assert_eq!(parse_uninstall(claude, None), Some(vec![AgentKind::ClaudeCode]));
        let codex = "would remove SessionStart, Stop from D:\\Codex-Home\\hooks.json\n";
        assert_eq!(parse_uninstall(codex, Some(Path::new("D:\\Codex-Home"))), Some(vec![AgentKind::Codex]));
        let codex_plain = "would remove ai-memory from /home/x/.codex/config.toml\n";
        assert_eq!(parse_uninstall(codex_plain, None), Some(vec![AgentKind::Codex]));
        let agy = "would remove ai-memory from C:\\Users\\x\\.gemini\\config\\mcp_config.json\n";
        assert_eq!(parse_uninstall(agy, None), Some(vec![AgentKind::Agy]));
        let plugin = "would delete /home/x/opencode/plugins/ai-memory.js (OpenCode plugin)\n";
        assert_eq!(parse_uninstall(plugin, None), Some(vec![]));
        assert_eq!(parse_uninstall("formato novo\n", None), None);
    }

    #[tokio::test]
    async fn docker_ausente_da_um_estado_claro() {
        let dir = temp_dir("docker-ausente");
        let setup = Setup {
            bin: dir.join("sem-ai-memory"),
            url: ai_memory_status::DEFAULT_URL.into(),
            docker: dir.join("sem-docker"),
        };
        let state = setup.docker_state().await;
        assert!(!state.installed);
        assert!(!state.running);
        assert!(state.container.is_none());
        assert!(state.problem.contains("Docker") && state.problem.contains("não está instalado"), "{}", state.problem);

        let err = setup.docker_run(DockerAction::Start).await.unwrap_err();
        assert!(matches!(err, SetupError::Conflict(_)));
        assert!(err.to_string().contains("Docker"), "{err}");
        assert!(error_subject_covers(&setup, DockerAction::Stop).await);
    }

    async fn error_subject_covers(setup: &Setup, action: DockerAction) -> bool {
        matches!(setup.validate_docker(action).await, Err(SetupError::Conflict(message)) if message.contains("Docker"))
    }

    #[tokio::test]
    async fn docker_usa_a_imagem_fixada_e_publica_so_em_loopback() {
        let dir = temp_dir("docker");
        let log = dir.join("docker.log");
        let script = format!(
            "printf '%s\\n' \"$*\" >> '{log}'\n\
             if [ \"$1\" = version ]; then echo 'linux|27.1.0'; exit 0; fi\n\
             if [ \"$1\" = inspect ]; then echo 'No such object' >&2; exit 1; fi\n\
             if [ \"$1\" = run ]; then echo 'container-id'; exit 0; fi\n\
             exit 1",
            log = av_fake_cli::sh_path(&log),
        );
        let docker = av_fake_cli::sh(&dir.join("docker"), &script);
        let setup = Setup { bin: dir.join("sem-ai-memory"), url: "http://127.0.0.1:49500".into(), docker };

        let state = setup.docker_state().await;
        assert!(state.installed && state.running);
        assert_eq!(state.server_os.as_deref(), Some("linux"));
        assert_eq!(state.version.as_deref(), Some("27.1.0"));
        assert!(state.problem.is_empty());
        assert!(state.container.is_none());

        let out = setup.docker_run(DockerAction::Start).await.unwrap();
        assert_eq!(out.action, "start");
        assert!(out.command.starts_with("docker run -d --name ai-memory --restart unless-stopped -p 127.0.0.1:49500:49374 -v ai-memory-data:/data "), "{}", out.command);
        assert!(out.command.ends_with(PINNED_IMAGE), "{}", out.command);
        assert!(out.command.contains("ai-memory@sha256:"), "{}", out.command);
        let logged = std::fs::read_to_string(&log).unwrap();
        assert!(logged.contains("-p 127.0.0.1:49500:49374"), "{logged}");
        assert!(logged.contains(PINNED_IMAGE), "{logged}");
    }

    #[tokio::test]
    async fn docker_presente_sem_resposta_fica_com_o_motivo() {
        let dir = temp_dir("docker-parado");
        let script = "if [ \"$1\" = version ]; then echo 'Cannot connect to the Docker daemon' >&2; exit 1; fi\nexit 1";
        let docker = av_fake_cli::sh(&dir.join("docker"), script);
        let setup = Setup { bin: dir.join("sem-ai-memory"), url: ai_memory_status::DEFAULT_URL.into(), docker };
        let state = setup.docker_state().await;
        assert!(state.installed && !state.running);
        assert!(state.problem.contains("não está respondendo"), "{}", state.problem);
        assert!(state.problem.contains("Cannot connect"), "{}", state.problem);
    }

    #[test]
    fn leitura_do_inspect_do_contendor() {
        let stdout = "true|running|unless-stopped|akitaonrails/ai-memory@sha256:699db63c4c26227a975d15d58ebccb91e7e03a0e3ff19d92986c79eb38d21dd2\n";
        let container = parse_container_inspect(stdout).unwrap();
        assert!(container.running && container.pinned);
        assert_eq!(container.restart, "unless-stopped");
        assert!(!parse_container_inspect("false|exited|no|outra/imagem:1\n").unwrap().pinned);
        assert!(parse_container_inspect("").is_none());
    }

    #[test]
    fn marcador_do_projeto_e_criado_so_uma_vez() {
        let dir = temp_dir("marcador");
        let project = dir.join("meu-projeto");
        std::fs::create_dir_all(&project).unwrap();
        let created = write_marker(&project, None, None).unwrap();
        assert_eq!(created.workspace, "default");
        assert_eq!(created.project, "meu-projeto");
        let text = std::fs::read_to_string(project.join(MARKER_FILE)).unwrap();
        let parsed: toml::Value = toml::from_str(&text).unwrap();
        assert_eq!(parsed["workspace"].as_str(), Some("default"));
        assert_eq!(parsed["project"].as_str(), Some("meu-projeto"));

        let again = write_marker(&project, Some("time"), Some("outro")).unwrap_err();
        assert!(matches!(again, SetupError::Conflict(_)));
        assert_eq!(std::fs::read_to_string(project.join(MARKER_FILE)).unwrap(), text, "não sobrescreve");

        let other = dir.join("outro");
        std::fs::create_dir_all(&other).unwrap();
        let custom = write_marker(&other, Some("time"), Some("projeto \"x\"")).unwrap();
        assert_eq!(custom.workspace, "time");
        let parsed: toml::Value = toml::from_str(&std::fs::read_to_string(other.join(MARKER_FILE)).unwrap()).unwrap();
        assert_eq!(parsed["project"].as_str(), Some("projeto \"x\""));

        let bad = write_marker(&other, None, Some("x\nproject = \"y\"")).unwrap_err();
        assert!(matches!(bad, SetupError::Invalid(_)));
        assert!(matches!(write_marker(&dir.join("nao-existe"), None, None), Err(SetupError::Invalid(_))));
    }

    #[test]
    fn saida_da_cli_sai_sem_cores_e_sem_o_log_de_partida() {
        let raw = "2026-10-08T12:05:56.239428Z  INFO ai_memory_cli: ai-memory starting\n\u{1b}[32mok\u{1b}[0m\nPronto\n";
        assert_eq!(clean_output(raw), "ok\nPronto");
        assert_eq!(first_line("", " \n erro aqui\n"), ": erro aqui");
    }
}
