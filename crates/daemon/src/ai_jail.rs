//! Sonda do ai-jail, o isolamento opcional das CLIs (seção 5.8 de
//! `docs/contribuir/roteiro-agents-hub.md`).
//!
//! Regras:
//! - **Opcional e só Linux.** No Windows a sonda devolve [`JailState::Unsupported`], com a sugestão de
//!   usar o WSL, sem abrir processo nenhum. O ai-jail não é embutido: só encontrado e chamado.
//! - **Só lê.** Procura o programa (`AV_AI_JAIL_BIN`, depois o `PATH` e `~/.local/bin/ai-jail`), pergunta
//!   a versão (`--version`, mínima [`MIN_VERSION`]) e as opções (`--help`), e confere o bubblewrap
//!   (`AV_BWRAP_BIN` ou o `bwrap` do `PATH`). Nenhuma chamada passa de [`PROBE_TIMEOUT`].
//! - **Teste real sob pedido** ([`Probe::check`] com `smoke = true`): roda `ai-jail --no-save-config
//!   [--exec] -- true` com prazo de [`SMOKE_TIMEOUT`], sem gravar configuração na pasta, e traduz o
//!   bloqueio do AppArmor num motivo com o que fazer. Nunca usa `sudo` nem altera o sistema.
//! - **Estados** ([`JailState`]): `unsupported`, `not_installed`, `no_bwrap`, `blocked` e `ready`. O motivo
//!   fica em `problem`, em português e acionável; em `ready` fica vazio.
//! - A montagem do argv do isolamento fica no core (`av_core::process::jail_command`): aqui só se diz se dá para
//!   isolar e com quais opções (`flags`). [`install`] liga a sonda ao `Manager`, que a consulta a cada turno de
//!   tarefa isolada ([`JailStatus::into_jail`]); fora de `ready`, a tarefa não começa e o motivo é o `problem`.

use std::cmp::Ordering;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt};

/// Menor versão do ai-jail aceita: a que entende o separador `--` entre as opções e o comando do agent.
pub(crate) const MIN_VERSION: &str = "2.4.2";

/// Prazo de cada pergunta da sonda (`--version`, `--help`): um programa travado nunca segura a rota.
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// Prazo do teste real (`ai-jail --no-save-config -- true`): criar o sandbox leva milissegundos.
const SMOKE_TIMEOUT: Duration = Duration::from_secs(15);

/// Teto do que se lê da saída de uma chamada (o resto é descartado sem parar a leitura).
const MAX_CAPTURE: usize = 256 * 1024;

/// O que se sabe sobre o ai-jail, do menos ao mais disponível.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum JailState {
    /// O sistema não tem ai-jail (Windows nativo): use o WSL.
    Unsupported,
    /// O programa não foi achado.
    NotInstalled,
    /// O programa existe, mas falta o bubblewrap (pacote do sistema, só no Linux).
    NoBwrap,
    /// O programa existe, mas não dá para usá-lo: versão velha, `--help` ilegível ou o sandbox não abre
    /// (AppArmor, por exemplo).
    Blocked,
    /// Dá para isolar uma tarefa.
    Ready,
}

/// O resultado da sonda (sem rede e sem custo: nenhum modelo é chamado).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct JailStatus {
    pub state: JailState,
    /// O executável achado; `None` quando não instalado ou sem suporte ao sistema.
    pub path: Option<String>,
    /// O que de fato será executado (caminho sem links simbólicos).
    pub exe: Option<String>,
    /// Versão do programa; vazia se não foi possível lê-la.
    pub version: String,
    /// As opções longas que o `--help` lista, sem repetição e em ordem.
    pub flags: Vec<String>,
    /// Por que o estado não é `ready`, em português e com o que fazer.
    pub problem: Option<String>,
}

impl JailStatus {
    fn failed(state: JailState, problem: String) -> Self {
        Self { state, path: None, exe: None, version: String::new(), flags: Vec::new(), problem: Some(problem) }
    }

    /// O ai-jail para o embrulho do core (`av_core::process::jail_command`): só `ready`, com o executável resolvido;
    /// qualquer outro estado vira o motivo.
    pub(crate) fn into_jail(self) -> Result<av_core::process::Jail, String> {
        if self.state != JailState::Ready {
            return Err(self.problem.unwrap_or_else(|| "o ai-jail não está pronto".into()));
        }
        let Some(exe) = self.exe.or(self.path) else { return Err("o ai-jail não foi achado".into()) };
        Ok(av_core::process::Jail { exe: PathBuf::from(exe), version: self.version, flags: self.flags })
    }
}

/// Dá a sonda ao `Manager`: cada turno de tarefa isolada pergunta o estado de agora, sem o teste real (que leva
/// segundos); se o sandbox não abrir de fato, a CLI falha dentro do ai-jail, nunca fora dele.
pub(crate) fn install(manager: &av_core::Manager, probe: std::sync::Arc<Probe>) {
    manager.set_jail_probe(std::sync::Arc::new(move || {
        let probe = probe.clone();
        Box::pin(async move { probe.check(false).await.into_jail() })
    }));
}

/// O que a sonda precisa do ambiente, para os testes trocarem sem mexer em variável global.
#[derive(Debug, Clone)]
pub(crate) struct Probe {
    /// Esta plataforma é o Linux, onde o ai-jail roda.
    linux: bool,
    /// `AV_AI_JAIL_BIN`: nome ou caminho absoluto do programa; `None` procura no `PATH` e nos fallbacks.
    binary: Option<String>,
    /// `AV_BWRAP_BIN`: o bubblewrap pedido; `None` usa o `bwrap` do `PATH`.
    bwrap: Option<String>,
    /// O `PATH` usado na procura (`None` lê o do processo).
    path: Option<OsString>,
    /// A pasta do usuário para o fallback `~/.local/bin/ai-jail` (`None` lê a do sistema).
    home: Option<PathBuf>,
}

impl Probe {
    /// A sonda com a configuração do daemon. As variáveis são lidas uma vez, ao subir.
    pub(crate) fn from_env() -> Self {
        let var = |name: &str| std::env::var(name).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        Self {
            linux: cfg!(target_os = "linux"),
            binary: var("AV_AI_JAIL_BIN"),
            bwrap: var("AV_BWRAP_BIN"),
            path: std::env::var_os("PATH"),
            home: av_core::paths::home(),
        }
    }

    /// O estado do ai-jail. Com `smoke`, roda também o teste real quando a sonda está `ready`.
    pub(crate) async fn check(&self, smoke: bool) -> JailStatus {
        if !self.linux {
            return JailStatus::failed(JailState::Unsupported, unsupported_problem().to_owned());
        }
        let status = self.probe().await;
        if smoke
            && status.state == JailState::Ready
            && let Err(problem) = self.smoke(&status).await
        {
            return JailStatus { state: JailState::Blocked, problem: Some(problem), ..status };
        }
        status
    }

    async fn probe(&self) -> JailStatus {
        let path = match self.resolve_program() {
            Ok(path) => path,
            Err(problem) => return JailStatus::failed(JailState::NotInstalled, problem),
        };
        let exe = av_core::paths::canonicalize(&path).unwrap_or_else(|_| path.clone());
        let mut status = JailStatus {
            state: JailState::Blocked,
            path: Some(path.display().to_string()),
            exe: Some(exe.display().to_string()),
            version: String::new(),
            flags: Vec::new(),
            problem: None,
        };
        let version_out = self.probe_arg(&path, "--version").await;
        status.version = parse_version(&version_out);
        let help_out = self.probe_arg(&path, "--help").await;
        status.flags = parse_flags(&help_out);
        if status.version.is_empty() {
            status.problem = Some(format!("encontrei {}, mas não consegui ler a versão dele", path.display()));
            return status;
        }
        if compare_versions(&status.version, MIN_VERSION) == Ordering::Less {
            status.problem = Some(format!(
                "o ai-jail {} é velho demais; é preciso a versão {MIN_VERSION} ou mais nova",
                status.version
            ));
            return status;
        }
        if status.flags.is_empty() {
            status.problem = Some("não consegui ler as opções do ai-jail (--help)".into());
            return status;
        }
        if let Some(problem) = self.bwrap_problem() {
            status.state = JailState::NoBwrap;
            status.problem = Some(problem);
            return status;
        }
        status.state = JailState::Ready;
        status
    }

    /// Onde o programa está: `AV_AI_JAIL_BIN`, o `PATH` e `~/.local/bin/ai-jail`, nessa ordem.
    fn resolve_program(&self) -> Result<PathBuf, String> {
        if let Some(raw) = self.binary.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
            let candidate = Path::new(raw);
            if candidate.is_relative() && (raw.contains('/') || raw.contains('\\')) {
                return Err(format!(
                    "o ai-jail em AV_AI_JAIL_BIN precisa ser um nome do PATH ou um caminho absoluto; \"{raw}\" foi recusado"
                ));
            }
            return find_program(raw, self.path.as_deref())
                .ok_or_else(|| format!("não achei \"{raw}\" (AV_AI_JAIL_BIN); confira o caminho"));
        }
        if let Some(found) = find_program("ai-jail", self.path.as_deref()) {
            return Ok(found);
        }
        if let Some(home) = self.home.as_deref() {
            let fallback = home.join(".local").join("bin").join("ai-jail");
            if let Ok(found) = which::which(&fallback) {
                return Ok(found);
            }
        }
        Err("o ai-jail não está instalado; instale o ai-jail ou informe o caminho em AV_AI_JAIL_BIN".into())
    }

    /// O que falta do bubblewrap no Linux (`None` quando está lá). Ele é pacote do sistema: a sonda só
    /// avisa e nunca usa `sudo`.
    fn bwrap_problem(&self) -> Option<String> {
        if !self.linux {
            return None;
        }
        if let Some(bin) = self.bwrap.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
            let candidate = Path::new(bin);
            let found = if candidate.is_relative() && (bin.contains('/') || bin.contains('\\')) {
                None
            } else {
                find_program(bin, self.path.as_deref())
            };
            return found.is_none().then(|| {
                format!("não achei \"{bin}\" (AV_BWRAP_BIN), que o ai-jail usa no Linux para criar o sandbox")
            });
        }
        if find_program("bwrap", self.path.as_deref()).is_none() {
            return Some(
                "falta o bubblewrap (bwrap), que o ai-jail usa no Linux; instale-o com o gerenciador de pacotes \
                 (apt install bubblewrap, dnf install bubblewrap ou pacman -S bubblewrap)"
                    .into(),
            );
        }
        None
    }

    /// A saída de `--version` ou `--help` (a de erro entra se a padrão veio vazia); vazia em qualquer falha.
    async fn probe_arg(&self, path: &Path, arg: &str) -> String {
        match run_capture(path, &[arg], PROBE_TIMEOUT).await {
            Ok(out) if out.success => {
                if out.stdout.trim().is_empty() {
                    out.stderr
                } else {
                    out.stdout
                }
            }
            _ => String::new(),
        }
    }

    /// Roda o ai-jail de verdade para saber se o sandbox abre: o `--dry-run` não reproduz erros como o
    /// do AppArmor. A chamada vai sem `--exec` a não ser que o `--help` liste a opção (não há terminal).
    async fn smoke(&self, status: &JailStatus) -> Result<(), String> {
        if let Some(problem) = self.bwrap_problem() {
            return Err(problem);
        }
        let path = PathBuf::from(status.path.as_deref().unwrap_or_default());
        let mut args: Vec<&str> = vec!["--no-save-config"];
        if status.flags.iter().any(|f| f == "--exec") {
            args.push("--exec");
        }
        args.extend(["--", "true"]);
        match run_capture(&path, &args, SMOKE_TIMEOUT).await {
            Ok(out) if out.success => Ok(()),
            Ok(out) => Err(explain_smoke_failure(out.code, &format!("{}\n{}", out.stderr, out.stdout))),
            Err(CaptureError::Timeout) => Err(format!("o ai-jail não terminou o teste real em {} s", SMOKE_TIMEOUT.as_secs())),
            Err(e) => Err(e.message(&path, SMOKE_TIMEOUT)),
        }
    }
}

fn unsupported_problem() -> &'static str {
    "o ai-jail só roda no Linux; no Windows use o WSL (WSL2)"
}

/// Procura `name` no `PATH` dado (ou no do processo) e devolve o caminho executável.
fn find_program(name: &str, path: Option<&OsStr>) -> Option<PathBuf> {
    match path {
        Some(path) => {
            let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
            which::which_in(name, Some(path), cwd).ok()
        }
        None => which::which(name).ok(),
    }
}

/// Lê a versão da saída de `ai-jail --version` (por exemplo `ai-jail 2.8.1`); vazio se o formato não é
/// o conhecido.
pub(crate) fn parse_version(out: &str) -> String {
    for line in out.lines() {
        let Some(after) = line.strip_prefix("ai-jail") else { continue };
        let Some(first) = after.chars().next() else { continue };
        if !first.is_ascii_whitespace() {
            continue;
        }
        let token = after.trim_start_matches(|c: char| c.is_ascii_whitespace());
        let token = token.strip_prefix('v').unwrap_or(token);
        let token = token.split_ascii_whitespace().next().unwrap_or("");
        if version_token_ok(token) {
            return token.to_owned();
        }
    }
    String::new()
}

/// `\d+\.\d+\.\d+\S*`: dois grupos numéricos e o terceiro começando por dígito.
fn version_token_ok(token: &str) -> bool {
    let mut parts = token.splitn(3, '.');
    let (Some(a), Some(b), Some(rest)) = (parts.next(), parts.next(), parts.next()) else { return false };
    if a.is_empty() || !a.bytes().all(|c| c.is_ascii_digit()) {
        return false;
    }
    if b.is_empty() || !b.bytes().all(|c| c.is_ascii_digit()) {
        return false;
    }
    rest.bytes().next().is_some_and(|c| c.is_ascii_digit())
}

/// As opções longas que o texto do `--help` cita, sem repetição e em ordem: só `--nome` em minúsculas,
/// com pedaços separados por `-`.
pub(crate) fn parse_flags(help: &str) -> Vec<String> {
    fn flag_byte(byte: u8) -> bool {
        byte.is_ascii_lowercase() || byte.is_ascii_digit()
    }
    let bytes = help.as_bytes();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i + 2 < bytes.len() {
        if bytes[i] == b'-' && bytes[i + 1] == b'-' && bytes[i + 2].is_ascii_lowercase() {
            let mut j = i + 3;
            while j < bytes.len() && flag_byte(bytes[j]) {
                j += 1;
            }
            while j + 1 < bytes.len() && bytes[j] == b'-' && flag_byte(bytes[j + 1]) {
                j += 2;
                while j < bytes.len() && flag_byte(bytes[j]) {
                    j += 1;
                }
            }
            let flag = &help[i..j];
            if !out.iter().any(|known| known == flag) {
                out.push(flag.to_owned());
            }
            i = j;
        } else {
            i += 1;
        }
    }
    out.sort();
    out
}

/// Compara duas versões `a.b.c` numericamente; o que vem depois do terceiro número é ignorado e um
/// pedaço que não é número vale 0.
pub(crate) fn compare_versions(a: &str, b: &str) -> Ordering {
    version_parts(a).cmp(&version_parts(b))
}

fn version_parts(version: &str) -> [u32; 3] {
    let version = version.strip_prefix('v').unwrap_or(version);
    let mut out = [0u32; 3];
    for (i, part) in version.splitn(3, '.').enumerate() {
        let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
        out[i] = digits.parse().unwrap_or(0);
    }
    out
}

/// A saída capturada de uma chamada da sonda.
struct RunOutput {
    success: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

enum CaptureError {
    Spawn(std::io::Error),
    Io(std::io::Error),
    Timeout,
}

impl CaptureError {
    fn message(&self, program: &Path, timeout: Duration) -> String {
        match self {
            CaptureError::Spawn(e) => {
                format!("não consegui executar {}: {}", program.display(), av_core::process::spawn_error(program, e))
            }
            CaptureError::Io(e) => format!("falha ao executar {}: {e}", program.display()),
            CaptureError::Timeout => format!("o ai-jail não terminou em {} s", timeout.as_secs()),
        }
    }
}

/// Roda `program` com `args`, sem entrada e com prazo, lendo no máximo [`MAX_CAPTURE`] bytes de cada
/// saída. O processo vai por [`av_core::process::spawn`], como todo processo do daemon.
async fn run_capture(program: &Path, args: &[&str], timeout: Duration) -> Result<RunOutput, CaptureError> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = av_core::process::spawn(&mut command).map_err(CaptureError::Spawn)?;
    let mut stdout = child.stdout.take().expect("stdout do processo sonda");
    let mut stderr = child.stderr.take().expect("stderr do processo sonda");
    let work = async {
        let (out, err, waited) = tokio::join!(read_capped(&mut stdout), read_capped(&mut stderr), child.wait());
        let status = waited.map_err(CaptureError::Io)?;
        Ok::<_, CaptureError>(RunOutput {
            success: status.success(),
            code: status.code(),
            stdout: String::from_utf8_lossy(&out.map_err(CaptureError::Io)?).into_owned(),
            stderr: String::from_utf8_lossy(&err.map_err(CaptureError::Io)?).into_owned(),
        })
    };
    match tokio::time::timeout(timeout, work).await {
        Ok(result) => result,
        Err(_) => {
            child.terminate(Duration::from_secs(2)).await;
            Err(CaptureError::Timeout)
        }
    }
}

/// Lê até o fim, guardando só os primeiros `cap` bytes (o resto é descartado para o processo não travar).
async fn read_capped<R: AsyncRead + Unpin>(reader: &mut R) -> std::io::Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            return Ok(out);
        }
        if out.len() < MAX_CAPTURE {
            let take = (MAX_CAPTURE - out.len()).min(n);
            out.extend_from_slice(&buf[..take]);
        }
    }
}

/// Traduz a saída de um ai-jail que não conseguiu criar o sandbox.
fn explain_smoke_failure(code: Option<i32>, text: &str) -> String {
    let low = text.to_lowercase();
    if ["uid map", "unprivileged", "operation not permitted", "permission denied", "namespace"]
        .iter()
        .any(|needle| low.contains(needle))
    {
        return "o sistema não deixou criar o sandbox (namespaces de usuário bloqueados). No Ubuntu 24.04 ou mais \
                novo, o AppArmor bloqueia o bubblewrap: rode você mesmo `sudo sysctl -w \
                kernel.apparmor_restrict_unprivileged_userns=0` (ou crie um perfil do AppArmor só para o bwrap). \
                Dentro de um contêiner Docker, o contêiner precisa permitir namespaces (por exemplo, \
                --security-opt seccomp=unconfined). O agent-vision nunca usa sudo"
            .to_owned();
    }
    let code = code.unwrap_or(-1);
    let first = text.trim().lines().next().unwrap_or("").trim();
    if first.is_empty() {
        return format!("o ai-jail saiu com código {code}, sem mensagem");
    }
    let first = if first.chars().count() > 200 {
        let cut: String = first.chars().take(200).collect();
        format!("{cut}…")
    } else {
        first.to_owned()
    };
    format!("o ai-jail saiu com código {code}: {first}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn le_a_versao_e_as_opcoes_do_ai_jail() {
        assert_eq!(parse_version("ai-jail 2.8.1\n"), "2.8.1");
        assert_eq!(parse_version("outra linha\nai-jail v2.4.2\n"), "2.4.2");
        assert_eq!(parse_version("ai-jail 2.8.1-beta\n"), "2.8.1-beta");
        assert_eq!(parse_version("ai-jail\n2.8.1\n"), "");
        assert_eq!(parse_version("x ai-jail 2.8.1\n"), "");
        assert_eq!(parse_version("ai-jail 2.8\n"), "");
        assert_eq!(parse_version(""), "");

        let help = "uso: ai-jail [--github] [--no-save-config]\n  --no-save-config  não grava .ai-jail\n  --mask PADRAO, --env NOME\n  --foo--bar ---x --1x\n";
        assert_eq!(
            parse_flags(help),
            ["--bar", "--env", "--foo", "--github", "--mask", "--no-save-config", "--x"]
                .map(String::from)
        );
    }

    #[test]
    fn compara_versoes_numericamente_e_ignora_o_resto() {
        assert_eq!(compare_versions("2.4.2", "2.4.2"), Ordering::Equal);
        assert_eq!(compare_versions("2.4.1", "2.4.2"), Ordering::Less);
        assert_eq!(compare_versions("2.10.0", "2.4.2"), Ordering::Greater);
        assert_eq!(compare_versions("v2.4.2-beta", "2.4.2"), Ordering::Equal);
        assert_eq!(compare_versions("2.x.9", "2.0.0"), Ordering::Greater);
        assert_eq!(compare_versions("2", "2.0.1"), Ordering::Less);
    }

    #[test]
    fn traduz_o_bloqueio_do_apparmor_e_as_outras_falhas() {
        let apparmor = explain_smoke_failure(Some(1), "bwrap: setting up uid map: Permission denied\n");
        assert!(apparmor.contains("AppArmor"), "{apparmor}");
        assert!(apparmor.contains("kernel.apparmor_restrict_unprivileged_userns=0"), "{apparmor}");
        assert!(apparmor.contains("nunca usa sudo"), "{apparmor}");
        assert_eq!(
            explain_smoke_failure(Some(3), "\n  erro qualquer\noutra linha\n"),
            "o ai-jail saiu com código 3: erro qualquer"
        );
        assert_eq!(explain_smoke_failure(Some(2), "  \n"), "o ai-jail saiu com código 2, sem mensagem");
        let long = "x".repeat(250);
        let message = explain_smoke_failure(None, &long);
        assert!(message.ends_with('…') && message.chars().count() < 250, "{message}");
    }

    #[tokio::test]
    async fn no_windows_o_ai_jail_e_sempre_unsupported() {
        let probe = Probe {
            linux: false,
            binary: Some("/qualquer/ai-jail".into()),
            bwrap: None,
            path: None,
            home: None,
        };
        let status = probe.check(false).await;
        assert_eq!(status.state, JailState::Unsupported);
        assert_eq!(serde_json::to_value(&status).unwrap()["state"], json!("unsupported"));
        assert!(status.problem.unwrap().contains("use o WSL"));
    }

    #[test]
    fn so_o_estado_ready_vira_ai_jail_para_o_embrulho() {
        let ready = JailStatus {
            state: JailState::Ready,
            path: Some("/usr/local/bin/ai-jail".into()),
            exe: Some("/opt/ai-jail/bin/ai-jail".into()),
            version: "2.8.1".into(),
            flags: vec!["--exec".into()],
            problem: None,
        };
        let jail = ready.clone().into_jail().unwrap();
        assert_eq!(jail.exe, PathBuf::from("/opt/ai-jail/bin/ai-jail"));
        assert_eq!((jail.version.as_str(), jail.flags.as_slice()), ("2.8.1", ["--exec".to_owned()].as_slice()));
        let blocked = JailStatus { state: JailState::Blocked, problem: Some("AppArmor".into()), ..ready };
        assert_eq!(blocked.into_jail().unwrap_err(), "AppArmor");
        let windows = JailStatus::failed(JailState::Unsupported, unsupported_problem().into());
        assert!(windows.into_jail().unwrap_err().contains("WSL"));
    }

    #[cfg(not(target_os = "linux"))]
    #[tokio::test]
    async fn fora_do_linux_a_sonda_do_ambiente_e_unsupported() {
        let status = Probe::from_env().check(true).await;
        assert_eq!(status.state, JailState::Unsupported);
        assert!(status.problem.unwrap().contains("WSL"));
    }

    mod com_binario_falso {
        use super::*;

        /// Grava um `ai-jail` falso: responde `--version` e `--help`, e trata o teste real pelo script `smoke`.
        fn fake_ai_jail(dir: &Path, version: &str, help: &str, smoke: &str) -> PathBuf {
            let body = format!(
                "case \"$1\" in\n\
                 --version) printf '%s\\n' '{version}' ;;\n\
                 --help) printf '%s\\n' '{help}' ;;\n\
                 --no-save-config) {smoke} ;;\n\
                 *) exit 3 ;;\n\
                 esac"
            );
            av_fake_cli::sh(&dir.join("ai-jail"), &body)
        }

        fn fake_bwrap(dir: &Path) -> PathBuf {
            av_fake_cli::sh(&dir.join("bwrap"), "exit 0")
        }

        fn probe(binary: Option<String>, bwrap: Option<String>, path: Option<PathBuf>, home: Option<PathBuf>) -> Probe {
            Probe {
                linux: true,
                binary,
                bwrap,
                path: path.map(std::ffi::OsString::from),
                home,
            }
        }

        fn vazia(dir: &Path) -> PathBuf {
            let empty = dir.join("vazio");
            std::fs::create_dir_all(&empty).unwrap();
            empty
        }

        const HELP_OK: &str = "--no-save-config --exec --private-home --agent-state --mask --env";
        const APPARMOR_STDERR: &str = "bwrap: setting up uid map: Permission denied";

        #[tokio::test]
        async fn sem_binario_e_not_installed() {
            let dir = tempfile::tempdir().unwrap();
            let p = probe(None, None, Some(vazia(dir.path())), Some(dir.path().join("casa")));
            let status = p.check(false).await;
            assert_eq!(status.state, JailState::NotInstalled);
            assert!(status.path.is_none() && status.exe.is_none());
            assert!(status.problem.unwrap().contains("não está instalado"));

            let missing = probe(Some(dir.path().join("sumiu").display().to_string()), None, Some(vazia(dir.path())), None);
            let status = missing.check(false).await;
            assert_eq!(status.state, JailState::NotInstalled);
            assert!(status.problem.unwrap().contains("AV_AI_JAIL_BIN"));

            let relative = probe(Some("./ai-jail".into()), None, Some(vazia(dir.path())), None);
            let status = relative.check(false).await;
            assert_eq!(status.state, JailState::NotInstalled);
            assert!(status.problem.unwrap().contains("recusado"));
        }

        #[tokio::test]
        async fn encontra_o_ai_jail_no_path_e_em_local_bin() {
            let dir = tempfile::tempdir().unwrap();
            let bwrap = fake_bwrap(dir.path());
            let no_path_bin = dir.path().join("pathbin");
            std::fs::create_dir_all(&no_path_bin).unwrap();
            let no_path = fake_ai_jail(&no_path_bin, "ai-jail 2.4.2", HELP_OK, "exit 0");
            let p = probe(None, Some(bwrap.display().to_string()), Some(no_path_bin.clone()), Some(dir.path().join("casa")));
            let status = p.check(false).await;
            assert_eq!(status.state, JailState::Ready, "{status:?}");
            assert_eq!(av_core::paths::canonicalize(status.path.unwrap()).unwrap(), av_core::paths::canonicalize(&no_path).unwrap());

            let home = dir.path().join("casa");
            let local_bin = home.join(".local").join("bin");
            std::fs::create_dir_all(&local_bin).unwrap();
            let fallback_script = format!(
                "case \"$1\" in --version) echo 'ai-jail 2.4.2';; --help) echo '{HELP_OK}';; *) exit 0;; esac"
            );
            let fallback = av_fake_cli::sh(&local_bin.join("ai-jail"), &fallback_script);
            let p = probe(None, Some(bwrap.display().to_string()), Some(vazia(dir.path())), Some(home));
            let status = p.check(false).await;
            assert_eq!(status.state, JailState::Ready, "{status:?}");
            assert_eq!(
                av_core::paths::canonicalize(status.path.unwrap()).unwrap(),
                av_core::paths::canonicalize(&fallback).unwrap()
            );
        }

        #[tokio::test]
        async fn usa_o_binario_configurado_em_av_ai_jail_bin() {
            let dir = tempfile::tempdir().unwrap();
            let bin = fake_ai_jail(dir.path(), "ai-jail 2.8.1", HELP_OK, "exit 0");
            let bwrap = fake_bwrap(dir.path());
            let p = probe(
                Some(bin.display().to_string()),
                Some(bwrap.display().to_string()),
                Some(vazia(dir.path())),
                None,
            );
            let status = p.check(false).await;
            assert_eq!(status.state, JailState::Ready, "{status:?}");
            assert_eq!(status.version, "2.8.1");
            assert!(status.flags.contains(&"--private-home".to_owned()));
            assert!(status.problem.is_none());
        }

        #[tokio::test]
        async fn sem_bwrap_e_no_bwrap() {
            let dir = tempfile::tempdir().unwrap();
            let bin = fake_ai_jail(dir.path(), "ai-jail 2.8.1", HELP_OK, "exit 0");
            let p = probe(
                Some(bin.display().to_string()),
                None,
                Some(vazia(dir.path())),
                Some(dir.path().join("casa")),
            );
            let status = p.check(false).await;
            assert_eq!(status.state, JailState::NoBwrap);
            assert!(status.problem.as_deref().unwrap().contains("bubblewrap"));
            assert_eq!(status.version, "2.8.1");

            let wrong = probe(
                Some(bin.display().to_string()),
                Some(dir.path().join("bwrap-sumiu").display().to_string()),
                Some(vazia(dir.path())),
                None,
            );
            let status = wrong.check(false).await;
            assert_eq!(status.state, JailState::NoBwrap);
            assert!(status.problem.unwrap().contains("AV_BWRAP_BIN"));
        }

        #[tokio::test]
        async fn bloqueia_versao_velha_versao_ilegivel_e_ajuda_ilegivel() {
            let dir = tempfile::tempdir().unwrap();
            let bwrap = fake_bwrap(dir.path());
            let check = |bin: PathBuf| {
                let p = probe(
                    Some(bin.display().to_string()),
                    Some(bwrap.display().to_string()),
                    Some(vazia(dir.path())),
                    None,
                );
                async move { p.check(false).await }
            };

            let old = fake_ai_jail(dir.path(), "ai-jail 2.4.1", HELP_OK, "exit 0");
            let status = check(old).await;
            assert_eq!(status.state, JailState::Blocked);
            assert!(status.problem.unwrap().contains("velho demais"));

            let sem_versao = av_fake_cli::sh(
                &dir.path().join("sem-versao"),
                "case \"$1\" in --version) echo 'qualquer coisa';; --help) printf '%s\\n' '--no-save-config';; esac",
            );
            let status = check(sem_versao).await;
            assert_eq!(status.state, JailState::Blocked);
            assert!(status.problem.unwrap().contains("não consegui ler a versão"));

            let sem_ajuda = av_fake_cli::sh(
                &dir.path().join("sem-ajuda"),
                "case \"$1\" in --version) echo 'ai-jail 2.8.1';; --help) exit 1;; esac",
            );
            let status = check(sem_ajuda).await;
            assert_eq!(status.state, JailState::Blocked);
            assert!(status.problem.unwrap().contains("não consegui ler as opções"));
        }

        #[tokio::test]
        async fn teste_real_opcional_traduz_o_bloqueio_do_apparmor() {
            let dir = tempfile::tempdir().unwrap();
            let bwrap = fake_bwrap(dir.path());
            let smoke = format!("echo \"{APPARMOR_STDERR}\" >&2; exit 1");
            let bin = fake_ai_jail(dir.path(), "ai-jail 2.8.1", HELP_OK, &smoke);
            let p = probe(
                Some(bin.display().to_string()),
                Some(bwrap.display().to_string()),
                Some(vazia(dir.path())),
                None,
            );
            let status = p.check(false).await;
            assert_eq!(status.state, JailState::Ready, "{status:?}");
            let status = p.check(true).await;
            assert_eq!(status.state, JailState::Blocked);
            let problem = status.problem.unwrap();
            assert!(problem.contains("AppArmor"), "{problem}");
            assert!(problem.contains("kernel.apparmor_restrict_unprivileged_userns=0"), "{problem}");
        }

        #[tokio::test]
        async fn teste_real_opcional_passa_com_as_opcoes_certas() {
            let dir = tempfile::tempdir().unwrap();
            let bwrap = fake_bwrap(dir.path());
            let smoke = "test \"$2\" = \"--exec\" && test \"$3\" = \"--\" && test \"$4\" = \"true\" || exit 2; exit 0";
            let bin = fake_ai_jail(dir.path(), "ai-jail 2.8.1", HELP_OK, smoke);
            let p = probe(
                Some(bin.display().to_string()),
                Some(bwrap.display().to_string()),
                Some(vazia(dir.path())),
                None,
            );
            let status = p.check(true).await;
            assert_eq!(status.state, JailState::Ready, "{status:?}");
            assert!(status.problem.is_none());
        }
    }
}
