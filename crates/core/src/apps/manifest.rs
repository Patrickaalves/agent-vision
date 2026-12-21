//! O manifesto `app.yaml` (`agent-vision/app@1`): o que o app traz
//! (`items`), do que depende (`requires`), o que pede (`permissions`, `secrets` só pelo nome, `config`) e onde
//! instala (`scope`).
//!
//! Cada tipo de item vira algo que o agent-vision já tem (ADR 0050):
//!
//! | `type` | vira | regra |
//! | --- | --- | --- |
//! | `skill` | skill da biblioteca | cópia, sem link; não vale em lugar nenhum até marcar |
//! | `role`, `preset` | preset | autonomia nunca acima do teto do app ([`AppManifest::ceiling`]) |
//! | `mcp` | conexão | entra desligada; o segredo só pelo nome no cofre |
//! | `template` | modelo de tarefa | autonomia no teto do app |
//! | `workflow` | workflow | passa pela aprovação por conteúdo |
//! | `tool` | guia de instalação + `detect` | sonda de versão de lista fechada; nunca baixa nem executa instalador |
//! | `bundle` | os membros, no plano | cada membro segue a própria linha |
//! | `plugin` | o caminho atual de plugins | só Linux, aprovação própria; a loja não instala |
//! | `screen` | tela da área «Telas de apps» | só componentes declarados (`super::screen`); nunca executa nada |
//! | `connector`, `adapter` | recusados com o motivo | fora da v1 |
//!
//! A leitura é a dos workflows (`crate::workflows::parse`): estrita, com linha e coluna, juntando todos os problemas.
//! As regras que cruzam campos (ids repetidos, `used_by`, segredo e config citados pela conexão, preset citado pelo
//! modelo, pacote sozinho) ficam em `cross_check`.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use super::index::{
    EMPTY_FILE, FILE_TOO_BIG, INVALID_ID, TOO_MANY, finish, range, rel_path, semver,
};
use super::{MANIFEST_LIMITS, MAX_MANIFEST_BYTES, valid_app_id, valid_item_id, valid_store_id};
use crate::model::{AgentKind, Autonomy};
use crate::workflows::parse::{Fields, Item, Node, Parser, Shape, describe, join, pos, read_tree, suggest};
use crate::workflows::{Diagnostic, Pos, Rule};

/// Os `schema` aceitos: o primeiro é o atual; o segundo é o nome antigo do mesmo formato, que os pacotes já
/// publicados usam e continua valendo para eles instalarem sem mudança.
pub const SCHEMAS: &[&str] = &["agent-vision/app@1", "agents-hub/app@1"];
/// Itens de um app.
pub const MAX_ITEMS: usize = 200;

pub(crate) const NOT_A_MAP: Rule = Rule::error("not_a_map", "Escreva como `chave: valor`, um por linha.");
pub(crate) const DUPLICATE_ITEM: Rule = Rule::error("duplicate_item", "Use um id diferente para cada item.");
const UNSUPPORTED_SCHEMA: Rule = Rule::error("unsupported_schema", "Use `schema: agent-vision/app@1`.");
const UNSUPPORTED_ITEM: Rule = Rule::error("unsupported_item", "Tire o item: este tipo fica fora desta versão.");
const UNKNOWN_VALUE: Rule = Rule::error("unknown_value", "Use um dos valores aceitos.");
const UNSAFE_PROBE: Rule = Rule::error(
    "unsafe_probe",
    "Use uma das sondas de versão aceitas: --version, -v, -V, version, -version ou version --client.",
);
const INTERPRETER: Rule = Rule::error("interpreter_check", "Confira o programa pelo nome dele, sem shell ou interpretador.");
const SECRET_IN_CONFIG: Rule = Rule::error("secret_in_config", "Declare o segredo em `secrets`; `config` é só para valores comuns.");
const UNKNOWN_REF: Rule = Rule::error("unknown_ref", "Aponte para um item, segredo ou valor declarado no app.");
const BUNDLE_ALONE: Rule =
    Rule::error("bundle_alone", "Um pacote leva só o item `bundle`, sem `requires`, `permissions` nem `secrets`.");
const MISSING_FIELD: Rule = Rule::error("missing_field", "Acrescente o campo que falta.");
const INSECURE_URL: Rule = Rule::error("insecure_url", "Use um endereço `https://` (`http://` só em localhost).");
const INVALID_NAME: Rule = Rule::error("invalid_name", "Use letras, dígitos e _, começando por letra.");

const TOP_FIELDS: &[&str] = &[
    "schema", "id", "version", "name", "summary", "description", "owner", "contact", "license", "homepage", "icon", "docs",
    "tags", "compat", "scope", "requires", "items", "permissions", "secrets", "config",
];
const TOP_UNSUPPORTED: &[&str] = &["triggers", "requirements", "lint_ignore", "provides"];
const COMPAT_FIELDS: &[&str] = &["hub", "os", "arch", "clis", "requires_programs"];
const COMPAT_UNSUPPORTED: &[&str] = &["platforms"];
const PROGRAM_FIELDS: &[&str] = &["program", "minimum"];
const REQUIRE_FIELDS: &[&str] = &["app", "version", "why"];
const ITEM_UNSUPPORTED: &[&str] = &["depends", "compat"];
const SKILL_FIELDS: &[&str] = &["type", "id", "path", "clis"];
const WORKFLOW_FIELDS: &[&str] = &["type", "id", "path"];
const WORKFLOW_UNSUPPORTED: &[&str] = &["mcp_expose"];
const ROLE_FIELDS: &[&str] = &["type", "id", "path"];
const ROLE_UNSUPPORTED: &[&str] = &["notes", "tests", "tools", "mcp"];
const PRESET_FIELDS: &[&str] = &["type", "id", "name", "description", "agent", "model", "effort", "autonomy", "path"];
const TEMPLATE_FIELDS: &[&str] =
    &["type", "id", "name", "agent", "prompt", "path", "preset", "model", "effort", "autonomy", "isolated"];
const MCP_FIELDS: &[&str] = &["type", "id", "transport", "command", "url", "env", "clis"];
const MCP_UNSUPPORTED: &[&str] = &["default_args_read_only"];
const COMMAND_FIELDS: &[&str] = &["program", "tool", "args"];
const TOOL_FIELDS: &[&str] = &["type", "id", "detect", "install", "guide", "checks"];
const TOOL_UNSUPPORTED: &[&str] = &["env", "login", "risks", "windows", "linux", "darwin"];
const DETECT_FIELDS: &[&str] = &["programs", "version", "minimum", "tested"];
const DETECT_VERSION_FIELDS: &[&str] = &["args", "regex"];
const INSTALL_FIELDS: &[&str] = &["all", "windows", "linux", "darwin"];
const STEP_FIELDS: &[&str] =
    &["id", "via", "package", "version", "bucket", "cask", "url", "path", "sha256", "command_text", "runtime", "needs", "note"];
const GUIDE_FIELDS: &[&str] = &["id", "kind", "title", "who", "needs", "text", "command_text", "verify"];
const CHECK_FIELDS: &[&str] = &["id", "title", "run", "expect", "on_fail"];
const RUN_FIELDS: &[&str] = &["program", "args"];
const EXPECT_FIELDS: &[&str] = &["exit"];
const BUNDLE_FIELDS: &[&str] = &["type", "id", "apps"];
const BUNDLE_REF_FIELDS: &[&str] = &["app", "version", "optional", "default", "why"];
const PLUGIN_FIELDS: &[&str] = &["type", "id"];
const SCREEN_FIELDS: &[&str] = &["type", "id", "path"];
const PERMISSION_FIELDS: &[&str] = &["agents", "folders", "commands", "network", "external_writes", "mcp", "env_pass"];
const PATH_GRANT_FIELDS: &[&str] = &["path", "why"];
const COMMAND_GRANT_FIELDS: &[&str] = &["program", "args_prefix", "argv", "risk"];
const HOST_GRANT_FIELDS: &[&str] = &["host", "why"];
const MCP_GRANT_FIELDS: &[&str] = &["server", "access"];
const SECRET_FIELDS: &[&str] = &["id", "label", "used_by", "delivery", "name", "required", "help"];
const CONFIG_FIELDS: &[&str] = &["id", "label", "type", "default", "required"];

const ITEM_TYPES: &[&str] =
    &["skill", "workflow", "role", "preset", "template", "mcp", "tool", "bundle", "plugin", "screen"];
/// Tipos do formato que ficam fora da v1, com o motivo.
const REFUSED_TYPES: &[(&str, &str)] = &[
    ("connector", "conectores ficam fora desta versão"),
    ("adapter", "adaptador por configuração não é aceito nesta versão"),
];
const CLIS: &[&str] = &["claude", "codex", "opencode", "kiro", "antigravity", "agy", "omp"];
const OSES: &[&str] = &["windows", "linux", "darwin"];
const ARCHS: &[&str] = &["amd64", "arm64"];
const AGENTS: &[(&str, AgentKind)] = &[
    ("claude", AgentKind::ClaudeCode),
    ("claude_code", AgentKind::ClaudeCode),
    ("codex", AgentKind::Codex),
    ("antigravity", AgentKind::Agy),
    ("agy", AgentKind::Agy),
    ("omp", AgentKind::Omp),
];
/// O teto em `permissions.agents` (`unattended` é o `full` daqui).
const CEILINGS: &[(&str, Autonomy)] =
    &[("read-only", Autonomy::ReadOnly), ("edit", Autonomy::Edit), ("unattended", Autonomy::Full)];
/// A autonomia de um preset ou modelo (a daqui, mais `unattended` como apelido do `full`).
const AUTONOMIES: &[(&str, Autonomy)] = &[
    ("read-only", Autonomy::ReadOnly),
    ("edit", Autonomy::Edit),
    ("ask", Autonomy::Ask),
    ("full", Autonomy::Full),
    ("unattended", Autonomy::Full),
];
const SCOPES: &[(&str, InstallScope)] = &[("project", InstallScope::Project), ("user", InstallScope::User)];
const TRANSPORTS: &[(&str, McpTransport)] = &[("stdio", McpTransport::Stdio), ("http", McpTransport::Http)];
const CONFIG_KINDS: &[(&str, ConfigKind)] = &[
    ("string", ConfigKind::String),
    ("bool", ConfigKind::Bool),
    ("int", ConfigKind::Int),
    ("path", ConfigKind::Path),
    ("url", ConfigKind::Url),
];
const DELIVERIES: &[&str] = &["env", "header"];
const RISKS: &[&str] = &["read", "write"];
const ACCESS: &[&str] = &["read", "write"];
/// As únicas sondas de versão do `detect`: todas só leem a saída do programa.
pub const VERSION_PROBES: &[&[&str]] =
    &[&["--version"], &["-v"], &["-V"], &["version"], &["-version"], &["version", "--client"]];
/// O vocabulário do `via` de um passo do guia de instalação.
const VIAS: &[&str] = &[
    "winget", "scoop", "choco", "brew", "apt", "dnf", "pacman", "zypper", "flatpak", "snap", "npm", "pip", "pipx", "uv", "go",
    "cargo", "maven", "jbang", "sdkman", "dotnet-tool", "gem", "composer", "docker", "link", "file", "command",
];
/// Os `via` de gerenciador de pacotes, que exigem `package`.
const VIAS_WITHOUT_PACKAGE: &[&str] = &["link", "file", "command"];
const NEEDS: &[&str] = &["admin", "restart_terminal", "reboot", "network", "vpn", "browser", "person_input"];
/// Programas que uma conferência (`checks`) nunca chama: ela confere um programa pelo nome, sem shell.
const INTERPRETERS: &[&str] = &[
    "sh", "bash", "zsh", "cmd", "powershell", "pwsh", "node", "perl", "ruby", "php", "wscript", "cscript", "mshta", "rundll32",
    "regsvr32", "osascript", "env", "xargs", "sudo", "su", "doas", "runas",
];

// ------------------------------------------------------------------------------------------------- tipos

/// O manifesto lido, com os padrões aplicados.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct AppManifest {
    pub schema: String,
    pub id: String,
    pub version: String,
    pub name: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub contact: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub homepage: Option<String>,
    /// Caminho relativo ao manifesto.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub icon: Option<String>,
    /// O Markdown da aba Sobre, relativo ao manifesto.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub docs: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub compat: Compat,
    /// Onde pode instalar; sem o campo, `[project]`.
    pub scope: Vec<InstallScope>,
    #[serde(default)]
    pub requires: Vec<Requirement>,
    pub items: Vec<AppItem>,
    #[serde(default)]
    pub permissions: Permissions,
    /// Segredos pedidos, só pelo nome.
    #[serde(default)]
    pub secrets: Vec<SecretDecl>,
    /// Valores comuns (não secretos) pedidos no plano.
    #[serde(default)]
    pub config: Vec<ConfigField>,
}

/// Onde o app roda.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct Compat {
    /// Faixa de versões do hub de origem; guardada, não conferida aqui.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hub: Option<String>,
    /// `windows`, `linux`, `darwin`; vazio vale em qualquer um.
    #[serde(default)]
    pub os: Vec<String>,
    #[serde(default)]
    pub arch: Vec<String>,
    #[serde(default)]
    pub clis: Vec<String>,
    #[serde(default)]
    pub requires_programs: Vec<ProgramReq>,
}

/// Um programa e a versão mínima.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ProgramReq {
    pub program: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub minimum: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum InstallScope {
    /// Na pasta de um projeto.
    Project,
    /// Na pasta de dados do agent-vision, para todos os projetos.
    User,
}

/// Outro app de que este depende.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct Requirement {
    /// `<id>` (mesma fonte) ou `<fonte>/<id>`.
    pub app: String,
    /// Faixa de versões (`^1.0`); vazia aceita qualquer uma.
    #[serde(default)]
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub why: Option<String>,
}

impl Requirement {
    /// A fonte (se escrita) e o id do app.
    pub fn target(&self) -> (Option<&str>, &str) {
        app_ref(&self.app)
    }
}

/// `<fonte>/<id>` ou `<id>`.
pub fn app_ref(text: &str) -> (Option<&str>, &str) {
    match text.split_once('/') {
        Some((source, app)) => (Some(source), app),
        None => (None, text),
    }
}

fn valid_app_ref(text: &str) -> bool {
    match app_ref(text) {
        (Some(source), app) => valid_store_id(source) && valid_app_id(app),
        (None, app) => valid_app_id(app),
    }
}

/// Um item do app, pelo `type`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AppItem {
    /// Pasta com `SKILL.md`, relativa ao manifesto.
    Skill { id: String, path: String },
    /// Arquivo YAML do workflow.
    Workflow { id: String, path: String },
    /// Arquivo Markdown do papel; vira preset com estas instruções.
    Role { id: String, path: String },
    Preset(PresetItem),
    Template(TemplateItem),
    Mcp(McpItem),
    Tool(ToolItem),
    /// Outros apps, resolvidos no plano.
    Bundle { id: String, apps: Vec<BundleRef> },
    /// Uma tela declarativa (`agent-vision/screen@1`), relativa ao manifesto.
    Screen { id: String, path: String },
    /// Um plugin: fica no caminho próprio dos plugins (só Linux).
    Plugin { id: String },
}

impl AppItem {
    pub fn id(&self) -> &str {
        match self {
            AppItem::Skill { id, .. }
            | AppItem::Workflow { id, .. }
            | AppItem::Role { id, .. }
            | AppItem::Screen { id, .. }
            | AppItem::Bundle { id, .. }
            | AppItem::Plugin { id } => id,
            AppItem::Preset(p) => &p.id,
            AppItem::Template(t) => &t.id,
            AppItem::Mcp(m) => &m.id,
            AppItem::Tool(t) => &t.id,
        }
    }

    /// O `type` como no manifesto.
    pub fn kind(&self) -> &'static str {
        match self {
            AppItem::Skill { .. } => "skill",
            AppItem::Workflow { .. } => "workflow",
            AppItem::Role { .. } => "role",
            AppItem::Preset(_) => "preset",
            AppItem::Template(_) => "template",
            AppItem::Mcp(_) => "mcp",
            AppItem::Tool(_) => "tool",
            AppItem::Bundle { .. } => "bundle",
            AppItem::Plugin { .. } => "plugin",
            AppItem::Screen { .. } => "screen",
        }
    }

    /// `<type>/<id>`, como `used_by` cita.
    pub fn reference(&self) -> String {
        format!("{}/{}", self.kind(), self.id())
    }

    /// O arquivo ou a pasta do item, relativo ao manifesto. A skill é uma pasta (com o `SKILL.md`).
    pub fn path(&self) -> Option<&str> {
        match self {
            AppItem::Skill { path, .. }
            | AppItem::Workflow { path, .. }
            | AppItem::Role { path, .. }
            | AppItem::Screen { path, .. } => Some(path),
            AppItem::Preset(p) => p.path.as_deref(),
            AppItem::Template(t) => t.path.as_deref(),
            _ => None,
        }
    }
}

/// Um preset próprio do agent-vision.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PresetItem {
    pub id: String,
    /// O nome do preset; sem ele, o id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: String,
    /// Sem ela, o Claude Code.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub agent: Option<AgentKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effort: Option<String>,
    /// Pedida pelo app; fica no teto ([`AppManifest::ceiling`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub autonomy: Option<Autonomy>,
    /// As instruções, num Markdown relativo ao manifesto.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
}

/// Um modelo de tarefa.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct TemplateItem {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub agent: Option<AgentKind>,
    /// O prompt no próprio manifesto; ou `path`, num arquivo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    /// O id de um item `preset` ou `role` deste app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub preset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub autonomy: Option<Autonomy>,
    #[serde(default)]
    pub isolated: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum McpTransport {
    #[default]
    Stdio,
    Http,
}

/// Um servidor MCP; vira conexão desligada.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct McpItem {
    pub id: String,
    pub transport: McpTransport,
    /// O programa (stdio). Ou `tool`: o programa de um item `tool` do app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub program: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tool: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    /// O endereço (http).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub url: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, McpEnv>,
    #[serde(default)]
    pub clis: Vec<String>,
}

/// O valor de uma variável do servidor: texto comum, um segredo (pelo id em `secrets`) ou um valor de `config`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum McpEnv {
    Text(String),
    Secret(String),
    Config(String),
}

/// Uma ferramenta externa: só o guia e a sonda de versão. O daemon nunca baixa nem executa instalador.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ToolItem {
    pub id: String,
    pub detect: ToolDetect,
    /// Passos por sistema: `all`, `windows`, `linux`, `darwin`.
    #[serde(default)]
    pub install: BTreeMap<String, Vec<InstallStep>>,
    #[serde(default)]
    pub guide: Vec<GuideStep>,
    /// Conferências para mostrar à pessoa (o programa e os argumentos); a loja não as executa.
    #[serde(default)]
    pub checks: Vec<AppToolCheck>,
}

/// Como achar o programa: pelo nome no `PATH` e, se pedir, a versão por uma sonda de lista fechada.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ToolDetect {
    pub programs: Vec<String>,
    /// Uma das [`VERSION_PROBES`].
    #[serde(default)]
    pub version_args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version_regex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub minimum: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tested: Option<String>,
}

/// Um passo do guia de instalação, com o `via` do vocabulário fechado. Mostrado, nunca executado.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct InstallStep {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id: Option<String>,
    pub via: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub package: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bucket: Option<String>,
    #[serde(default)]
    pub cask: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub command_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub runtime: Option<ProgramReq>,
    #[serde(default)]
    pub needs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
}

/// Um passo que é da pessoa: login, VPN, permissão.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct GuideStep {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kind: Option<String>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub who: Option<String>,
    #[serde(default)]
    pub needs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub command_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub verify: Option<String>,
}

/// Uma conferência do programa instalado, para a pessoa rodar.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct AppToolCheck {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub exit: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub on_fail: Option<String>,
}

/// Um app de um pacote.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct BundleRef {
    pub app: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub optional: bool,
    /// Num opcional, se vem marcado (`default: on`, o padrão).
    #[serde(default)]
    pub default_on: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub why: Option<String>,
}

/// O que o app pede. Vocabulário fechado: campo desconhecido recusa o manifesto.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct Permissions {
    /// O teto de autonomia de qualquer CLI (`agents.default`); sem ele, só leitura.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub agents_default: Option<Autonomy>,
    /// O teto por CLI, quando difere.
    #[serde(default)]
    pub agents: BTreeMap<String, Autonomy>,
    #[serde(default)]
    pub folders: Vec<PathGrant>,
    #[serde(default)]
    pub commands: Vec<CommandGrant>,
    #[serde(default)]
    pub network: Vec<HostGrant>,
    #[serde(default)]
    pub external_writes: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub mcp: Vec<McpGrant>,
    #[serde(default)]
    pub env_pass: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PathGrant {
    pub path: String,
    #[serde(default)]
    pub why: String,
}

/// Um programa que os itens rodam: por prefixo de argumentos (`program`) ou argv exato (`argv`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct CommandGrant {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub program: Option<String>,
    #[serde(default)]
    pub args_prefix: Vec<String>,
    #[serde(default)]
    pub argv: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub risk: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct HostGrant {
    pub host: String,
    #[serde(default)]
    pub why: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct McpGrant {
    pub server: String,
    pub access: String,
}

/// Um segredo que o app pede, só pelo nome; o valor vai ao cofre.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct SecretDecl {
    pub id: String,
    #[serde(default)]
    pub label: String,
    /// Os itens que o usam (`mcp/github`).
    #[serde(default)]
    pub used_by: Vec<String>,
    /// `env` ou `header`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub delivery: Option<String>,
    /// A variável ou o cabeçalho que leva o segredo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub help: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum ConfigKind {
    #[default]
    String,
    Bool,
    Int,
    Path,
    Url,
}

/// Um valor comum pedido no plano (nunca segredo).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ConfigField {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(rename = "type")]
    pub kind: ConfigKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub default: Option<String>,
    #[serde(default)]
    pub required: bool,
}

impl AppManifest {
    /// O teto de autonomia do app: `permissions.agents.default`, ou só leitura sem ele.
    pub fn ceiling(&self) -> Autonomy {
        self.permissions.agents_default.unwrap_or(Autonomy::ReadOnly)
    }

    /// `autonomy` limitada ao teto do app (`ask` conta como `full`).
    pub fn capped(&self, autonomy: Option<Autonomy>) -> Autonomy {
        let ceiling = self.ceiling();
        match autonomy {
            Some(wanted) if level(wanted) <= level(ceiling) => wanted,
            _ => ceiling,
        }
    }

    /// Se é um pacote (só o item `bundle`).
    pub fn is_bundle(&self) -> bool {
        matches!(self.items.as_slice(), [AppItem::Bundle { .. }])
    }

    /// Se vale neste sistema (`compat.os` vazio vale em todos).
    pub fn supports_os(&self, os: &str) -> bool {
        let os = if os == "macos" { "darwin" } else { os };
        self.compat.os.is_empty() || self.compat.os.iter().any(|o| o == os)
    }
}

/// A ordem dos níveis de autonomia, com `ask` como `full` (o alcance com tudo aprovado).
fn level(autonomy: Autonomy) -> u8 {
    match autonomy.reach() {
        Autonomy::ReadOnly => 0,
        Autonomy::Edit => 1,
        Autonomy::Ask | Autonomy::Full => 2,
    }
}

// ------------------------------------------------------------------------------------------------- leitura

/// Lê o manifesto. `Ok` traz o manifesto e os avisos; `Err`, todos os problemas, com ao menos um erro.
pub fn parse_manifest(src: &str) -> Result<(AppManifest, Vec<Diagnostic>), Vec<Diagnostic>> {
    if src.len() > MAX_MANIFEST_BYTES {
        let message = format!("manifesto grande demais ({} bytes; o limite é {} KiB)", src.len(), MAX_MANIFEST_BYTES >> 10);
        return Err(vec![FILE_TOO_BIG.at(Pos::NONE, "", message)]);
    }
    let src = src.strip_prefix('\u{feff}').unwrap_or(src);
    let root = read_tree(src, MANIFEST_LIMITS).map_err(|d| vec![d])?;
    let mut p = Parser::default();
    let manifest = read_manifest(&mut p, &root);
    if !crate::workflows::has_errors(&p.ds) {
        cross_check(&mut p, &manifest);
    }
    finish(p, manifest)
}

fn shape<'a>(accepted: &'a [&'a str], unsupported: &'a [&'a [&'a str]]) -> Shape<'a> {
    Shape { accepted, unsupported, foreign: &[], extensions: true }
}

fn at(p: &Parser, path: &str) -> Pos {
    p.positions.get(path).copied().unwrap_or_default()
}

/// Uma palavra de uma lista fechada, com a sugestão da mais parecida.
fn closed<T: Copy>(p: &mut Parser, item: &Item, path: &str, options: &[(&str, T)]) -> Option<T> {
    p.word(item, path, options, &[], UNKNOWN_VALUE)
}

/// Uma palavra de uma lista fechada de textos.
fn closed_text(p: &mut Parser, item: &Item, path: &str, options: &[&str]) -> Option<String> {
    let pairs: Vec<(&str, &str)> = options.iter().map(|o| (*o, *o)).collect();
    p.word(item, path, &pairs, &[], UNKNOWN_VALUE).map(str::to_owned)
}

/// Uma lista de palavras de uma lista fechada.
fn closed_list(p: &mut Parser, item: &Item, path: &str, options: &[&str]) -> Vec<String> {
    p.list(item, path, |p, it, at| closed_text(p, it, at, options))
}

fn text_list(p: &mut Parser, f: &Fields, path: &str, key: &str) -> Vec<String> {
    f.get(key).and_then(|v| p.text_list(v, &join(path, key))).unwrap_or_default()
}

fn boolean(p: &mut Parser, f: &Fields, path: &str, key: &str) -> bool {
    f.get(key).and_then(|v| p.boolean(v, &join(path, key))).unwrap_or_default()
}

fn id(p: &mut Parser, f: &Fields, path: &str, valid: fn(&str) -> bool, rule_text: &str) -> String {
    let Some(v) = f.get("id") else { return String::new() };
    let at = join(path, "id");
    let Some(id) = p.text(v, &at) else { return String::new() };
    if !valid(&id) {
        p.err(INVALID_ID, pos(v), &at, format!("id inválido `{id}` ({rule_text})"));
    }
    id
}

fn https_url(p: &mut Parser, item: &Item, path: &str) -> Option<String> {
    let url = p.text(item, path)?;
    if !matches!(super::source_location(&url), Ok(super::SourceLocation::Remote(_))) {
        p.err(INSECURE_URL, pos(item), path, format!("endereço recusado `{url}`"));
        return None;
    }
    Some(url)
}

fn read_manifest(p: &mut Parser, root: &Item) -> AppManifest {
    let mut m = AppManifest::default();
    if matches!(root.value, Node::Null) {
        p.err(EMPTY_FILE, Pos::NONE, "", "o manifesto está vazio");
        return m;
    }
    let Some(f) = p.fields(root, "", &shape(TOP_FIELDS, &[TOP_UNSUPPORTED])) else { return m };
    p.require(&f, "", &["schema", "id", "version", "name", "summary", "items"]);
    if let Some(v) = f.get("schema")
        && let Some(schema) = p.text(v, "schema")
    {
        if !SCHEMAS.contains(&schema.as_str()) {
            p.err(UNSUPPORTED_SCHEMA, pos(v), "schema", format!("esquema `{schema}` não suportado (aceitos: {})", SCHEMAS.join(", ")));
        }
        m.schema = schema;
    }
    m.id = id(p, &f, "", valid_app_id, "de 2 a 48 minúsculas, dígitos e -");
    if let Some(v) = f.get("version") {
        m.version = semver(p, v, "version").unwrap_or_default();
    }
    m.name = p.field_text(&f, "", "name").unwrap_or_default();
    m.summary = p.field_text(&f, "", "summary").unwrap_or_default();
    m.description = p.field_text(&f, "", "description");
    m.owner = p.field_text(&f, "", "owner");
    m.contact = p.field_text(&f, "", "contact");
    m.license = p.field_text(&f, "", "license");
    m.homepage = p.field_text(&f, "", "homepage");
    if let Some(v) = f.get("icon") {
        m.icon = rel_path(p, v, "icon");
    }
    if let Some(v) = f.get("docs") {
        m.docs = rel_path(p, v, "docs");
    }
    m.tags = text_list(p, &f, "", "tags");
    if let Some(v) = f.get("compat") {
        m.compat = read_compat(p, v);
    }
    m.scope = match f.get("scope") {
        Some(v) => p.list(v, "scope", |p, it, at| closed(p, it, at, SCOPES)),
        None => vec![InstallScope::Project],
    };
    if m.scope.is_empty() && f.has("scope") {
        p.err(MISSING_FIELD, at(p, "scope"), "scope", "`scope` precisa de `project`, `user` ou os dois");
    }
    if let Some(v) = f.get("requires") {
        m.requires = p.list(v, "requires", read_requirement);
    }
    if let Some(v) = f.get("items") {
        if let Node::List(items) = &v.value
            && items.len() > MAX_ITEMS
        {
            p.err(TOO_MANY, pos(v), "items", format!("itens demais ({}; o limite é {MAX_ITEMS})", items.len()));
        } else {
            m.items = p.list(v, "items", read_item);
            if matches!(&v.value, Node::List(items) if items.is_empty()) {
                p.err(MISSING_FIELD, pos(v), "items", "o app não traz nenhum item");
            }
        }
    }
    if let Some(v) = f.get("permissions") {
        m.permissions = read_permissions(p, v);
    }
    if let Some(v) = f.get("secrets") {
        m.secrets = p.list(v, "secrets", read_secret);
    }
    if let Some(v) = f.get("config") {
        m.config = p.list(v, "config", read_config);
    }
    m
}

fn read_compat(p: &mut Parser, item: &Item) -> Compat {
    let mut c = Compat::default();
    let Some(f) = p.fields(item, "compat", &shape(COMPAT_FIELDS, &[COMPAT_UNSUPPORTED])) else { return c };
    c.hub = p.field_text(&f, "compat", "hub");
    if let Some(v) = f.get("os") {
        c.os = closed_list(p, v, "compat.os", OSES);
    }
    if let Some(v) = f.get("arch") {
        c.arch = closed_list(p, v, "compat.arch", ARCHS);
    }
    if let Some(v) = f.get("clis") {
        c.clis = closed_list(p, v, "compat.clis", CLIS);
    }
    if let Some(v) = f.get("requires_programs") {
        c.requires_programs = p.list(v, "compat.requires_programs", read_program);
    }
    c
}

fn read_program(p: &mut Parser, item: &Item, path: &str) -> Option<ProgramReq> {
    let f = p.fields(item, path, &shape(PROGRAM_FIELDS, &[]))?;
    p.require(&f, path, &["program"]);
    Some(ProgramReq { program: p.field_text(&f, path, "program").unwrap_or_default(), minimum: p.field_text(&f, path, "minimum") })
}

fn read_requirement(p: &mut Parser, item: &Item, path: &str) -> Option<Requirement> {
    let f = p.fields(item, path, &shape(REQUIRE_FIELDS, &[]))?;
    p.require(&f, path, &["app"]);
    let mut r = Requirement { why: p.field_text(&f, path, "why"), ..Requirement::default() };
    if let Some(v) = f.get("app") {
        let at = join(path, "app");
        if let Some(app) = p.text(v, &at) {
            if !valid_app_ref(&app) {
                p.err(INVALID_ID, pos(v), &at, format!("app inválido `{app}` (use `<id>` ou `<fonte>/<id>`)"));
            }
            r.app = app;
        }
    }
    if let Some(v) = f.get("version") {
        r.version = range(p, v, &join(path, "version")).unwrap_or_default();
    }
    Some(r)
}

/// O `type` do item, antes de conferir os campos (como o tipo de um passo de workflow).
fn item_type(p: &mut Parser, item: &Item, path: &str) -> Option<&'static str> {
    let Node::Map(entries) = &item.value else {
        let message = format!("precisa ser um mapa (chave: valor), e é {}", describe(&item.value));
        p.err(NOT_A_MAP, pos(item), path, message);
        return None;
    };
    let Some((_, value)) = entries.iter().find(|(k, _)| k.value == "type") else {
        p.err(MISSING_FIELD, pos(item), path, "falta o campo obrigatório `type`");
        return None;
    };
    let at = join(path, "type");
    let word = p.text(value, &at)?;
    if let Some(kind) = ITEM_TYPES.iter().find(|t| **t == word) {
        return Some(*kind);
    }
    if let Some((_, why)) = REFUSED_TYPES.iter().find(|(t, _)| *t == word) {
        p.err(UNSUPPORTED_ITEM, pos(value), &at, format!("item `{word}` recusado: {why}"));
        return None;
    }
    let accepted = ITEM_TYPES.join(", ");
    let diagnostic = match suggest(&word, ITEM_TYPES) {
        Some(meant) => UNKNOWN_VALUE
            .at(pos(value), &at, format!("tipo de item desconhecido `{word}`; você quis dizer `{meant}`? (aceitos: {accepted})")),
        None => UNKNOWN_VALUE.at(pos(value), &at, format!("tipo de item desconhecido `{word}` (aceitos: {accepted})")),
    };
    p.ds.push(diagnostic);
    None
}

fn read_item(p: &mut Parser, item: &Item, path: &str) -> Option<AppItem> {
    let kind = item_type(p, item, path)?;
    let (accepted, unsupported): (&[&str], &[&str]) = match kind {
        "skill" => (SKILL_FIELDS, &[]),
        "workflow" => (WORKFLOW_FIELDS, WORKFLOW_UNSUPPORTED),
        "role" => (ROLE_FIELDS, ROLE_UNSUPPORTED),
        "preset" => (PRESET_FIELDS, &[]),
        "template" => (TEMPLATE_FIELDS, &[]),
        "mcp" => (MCP_FIELDS, MCP_UNSUPPORTED),
        "tool" => (TOOL_FIELDS, TOOL_UNSUPPORTED),
        "bundle" => (BUNDLE_FIELDS, &[]),
        "screen" => (SCREEN_FIELDS, &[]),
        _ => (PLUGIN_FIELDS, &[]),
    };
    let f = p.fields(item, path, &shape(accepted, &[unsupported, ITEM_UNSUPPORTED]))?;
    if kind != "bundle" {
        p.require(&f, path, &["id"]);
    }
    let item_id = if kind == "bundle" && !f.has("id") {
        "bundle".to_owned()
    } else {
        id(p, &f, path, valid_item_id, "de 1 a 64 minúsculas, dígitos, _ e -")
    };
    let file = |p: &mut Parser, required: bool| -> Option<String> {
        if required {
            p.require(&f, path, &["path"]);
        }
        f.get("path").and_then(|v| rel_path(p, v, &join(path, "path")))
    };
    Some(match kind {
        "skill" => {
            if let Some(v) = f.get("clis") {
                closed_list(p, v, &join(path, "clis"), CLIS);
            }
            AppItem::Skill { id: item_id, path: file(p, true).unwrap_or_default() }
        }
        "workflow" => AppItem::Workflow { id: item_id, path: file(p, true).unwrap_or_default() },
        "role" => AppItem::Role { id: item_id, path: file(p, true).unwrap_or_default() },
        "screen" => AppItem::Screen { id: item_id, path: file(p, true).unwrap_or_default() },
        "preset" => AppItem::Preset(PresetItem {
            id: item_id,
            name: p.field_text(&f, path, "name"),
            description: p.field_text(&f, path, "description").unwrap_or_default(),
            agent: f.get("agent").and_then(|v| closed(p, v, &join(path, "agent"), AGENTS)),
            model: p.field_text(&f, path, "model"),
            effort: effort(p, &f, path),
            autonomy: f.get("autonomy").and_then(|v| closed(p, v, &join(path, "autonomy"), AUTONOMIES)),
            path: file(p, false),
        }),
        "template" => {
            let template = TemplateItem {
                id: item_id,
                name: p.field_text(&f, path, "name"),
                agent: f.get("agent").and_then(|v| closed(p, v, &join(path, "agent"), AGENTS)),
                prompt: p.field_text(&f, path, "prompt"),
                path: file(p, false),
                preset: p.field_text(&f, path, "preset"),
                model: p.field_text(&f, path, "model"),
                effort: effort(p, &f, path),
                autonomy: f.get("autonomy").and_then(|v| closed(p, v, &join(path, "autonomy"), AUTONOMIES)),
                isolated: boolean(p, &f, path, "isolated"),
            };
            if f.has("prompt") == f.has("path") {
                p.err(MISSING_FIELD, f.at, path, "o modelo precisa de `prompt` ou de `path` (um dos dois)");
            }
            AppItem::Template(template)
        }
        "mcp" => AppItem::Mcp(read_mcp(p, &f, path, item_id)),
        "tool" => AppItem::Tool(read_tool(p, &f, path, item_id)),
        "bundle" => {
            p.require(&f, path, &["apps"]);
            let apps = f.get("apps").map(|v| p.list(v, &join(path, "apps"), read_bundle_ref)).unwrap_or_default();
            AppItem::Bundle { id: item_id, apps }
        }
        _ => AppItem::Plugin { id: item_id },
    })
}

fn effort(p: &mut Parser, f: &Fields, path: &str) -> Option<String> {
    let v = f.get("effort")?;
    let at = join(path, "effort");
    let effort = p.text(v, &at)?;
    if !crate::model::valid_effort(&effort) {
        p.err(UNKNOWN_VALUE, pos(v), &at, format!("esforço inválido `{effort}`"));
        return None;
    }
    Some(effort)
}

fn read_mcp(p: &mut Parser, f: &Fields, path: &str, id: String) -> McpItem {
    p.require(f, path, &["transport"]);
    let mut m = McpItem { id, ..McpItem::default() };
    if let Some(v) = f.get("transport") {
        m.transport = closed(p, v, &join(path, "transport"), TRANSPORTS).unwrap_or_default();
    }
    if let Some(v) = f.get("command") {
        let at = join(path, "command");
        if let Some(c) = p.fields(v, &at, &shape(COMMAND_FIELDS, &[])) {
            m.program = p.field_text(&c, &at, "program");
            m.tool = p.field_text(&c, &at, "tool");
            m.args = text_list(p, &c, &at, "args");
            if c.has("program") == c.has("tool") {
                p.err(MISSING_FIELD, c.at, &at, "o comando precisa de `program` ou de `tool` (um dos dois)");
            }
        }
    }
    if let Some(v) = f.get("url") {
        m.url = https_url(p, v, &join(path, "url"));
    }
    match m.transport {
        McpTransport::Stdio if !f.has("command") => p.err(MISSING_FIELD, f.at, path, "servidor stdio precisa de `command`"),
        McpTransport::Http if !f.has("url") => p.err(MISSING_FIELD, f.at, path, "servidor http precisa de `url`"),
        _ => {}
    }
    if let Some(v) = f.get("env") {
        m.env = read_env(p, v, &join(path, "env"));
    }
    if let Some(v) = f.get("clis") {
        m.clis = closed_list(p, v, &join(path, "clis"), CLIS);
    }
    m
}

fn valid_env_name(name: &str) -> bool {
    let b = name.as_bytes();
    !b.is_empty() && b.len() <= 128 && (b[0].is_ascii_alphabetic() || b[0] == b'_') && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_')
}

fn read_env(p: &mut Parser, item: &Item, path: &str) -> BTreeMap<String, McpEnv> {
    let mut env = BTreeMap::new();
    let Node::Map(entries) = &item.value else {
        p.err(NOT_A_MAP, pos(item), path, "precisa ser um mapa de variáveis");
        return env;
    };
    for (key, value) in entries {
        let name = key.value.as_str();
        let at = join(path, name);
        if !valid_env_name(name) {
            p.err(INVALID_NAME, crate::workflows::parse::pos_of(&key.referenced), &at, format!("nome de variável inválido `{name}`"));
            continue;
        }
        let parsed = match &value.value {
            Node::Map(_) => {
                let Some(f) = p.fields(value, &at, &shape(&["secret", "config"], &[])) else { continue };
                match (p.field_text(&f, &at, "secret"), p.field_text(&f, &at, "config")) {
                    (Some(secret), None) => McpEnv::Secret(secret),
                    (None, Some(config)) => McpEnv::Config(config),
                    _ => {
                        p.err(MISSING_FIELD, f.at, &at, "use `{ secret: <id> }` ou `{ config: <id> }`, um dos dois");
                        continue;
                    }
                }
            }
            _ => match p.text(value, &at) {
                Some(text) => McpEnv::Text(text),
                None => continue,
            },
        };
        env.insert(name.to_owned(), parsed);
    }
    env
}

fn read_tool(p: &mut Parser, f: &Fields, path: &str, id: String) -> ToolItem {
    p.require(f, path, &["detect"]);
    let mut t = ToolItem { id, ..ToolItem::default() };
    if let Some(v) = f.get("detect") {
        t.detect = read_detect(p, v, &join(path, "detect"));
    }
    if let Some(v) = f.get("install") {
        let at = join(path, "install");
        if let Some(i) = p.fields(v, &at, &shape(INSTALL_FIELDS, &[])) {
            for os in INSTALL_FIELDS {
                if let Some(list) = i.get(os) {
                    let steps = p.list(list, &join(&at, os), read_step);
                    t.install.insert((*os).to_owned(), steps);
                }
            }
        }
    }
    if let Some(v) = f.get("guide") {
        t.guide = p.list(v, &join(path, "guide"), read_guide);
    }
    if let Some(v) = f.get("checks") {
        t.checks = p.list(v, &join(path, "checks"), read_check);
    }
    t
}

fn read_detect(p: &mut Parser, item: &Item, path: &str) -> ToolDetect {
    let mut d = ToolDetect::default();
    let Some(f) = p.fields(item, path, &shape(DETECT_FIELDS, &[])) else { return d };
    p.require(&f, path, &["programs"]);
    d.programs = text_list(p, &f, path, "programs");
    if f.has("programs") && d.programs.is_empty() {
        p.err(MISSING_FIELD, at(p, &join(path, "programs")), &join(path, "programs"), "diga ao menos um programa");
    }
    if let Some(v) = f.get("version") {
        let at = join(path, "version");
        if let Some(vf) = p.fields(v, &at, &shape(DETECT_VERSION_FIELDS, &[])) {
            d.version_args = text_list(p, &vf, &at, "args");
            d.version_regex = p.field_text(&vf, &at, "regex");
            let probe: Vec<&str> = d.version_args.iter().map(String::as_str).collect();
            if vf.has("args") && !VERSION_PROBES.contains(&probe.as_slice()) {
                let args_at = join(&at, "args");
                let message = format!("a sonda `{}` não é uma das aceitas: o daemon só roda sondas de versão conhecidas", probe.join(" "));
                p.err(UNSAFE_PROBE, crate::apps::manifest::at(p, &args_at), &args_at, message);
                d.version_args.clear();
            }
        }
    }
    if let Some(v) = f.get("minimum") {
        d.minimum = semver(p, v, &join(path, "minimum"));
    }
    if let Some(v) = f.get("tested") {
        d.tested = semver(p, v, &join(path, "tested"));
    }
    d
}

fn read_step(p: &mut Parser, item: &Item, path: &str) -> Option<InstallStep> {
    let f = p.fields(item, path, &shape(STEP_FIELDS, &[]))?;
    p.require(&f, path, &["via"]);
    let mut s = InstallStep {
        id: p.field_text(&f, path, "id"),
        package: p.field_text(&f, path, "package"),
        version: p.field_text(&f, path, "version"),
        bucket: p.field_text(&f, path, "bucket"),
        cask: boolean(p, &f, path, "cask"),
        sha256: p.field_text(&f, path, "sha256"),
        command_text: p.field_text(&f, path, "command_text"),
        note: p.field_text(&f, path, "note"),
        ..InstallStep::default()
    };
    if let Some(v) = f.get("via") {
        s.via = closed_text(p, v, &join(path, "via"), VIAS).unwrap_or_default();
    }
    if !s.via.is_empty() && !VIAS_WITHOUT_PACKAGE.contains(&s.via.as_str()) && s.package.is_none() {
        p.err(MISSING_FIELD, f.at, path, format!("o passo `{}` precisa de `package`", s.via));
    }
    if let Some(v) = f.get("url") {
        s.url = https_url(p, v, &join(path, "url"));
    }
    if let Some(v) = f.get("path") {
        s.path = rel_path(p, v, &join(path, "path"));
    }
    if let Some(v) = f.get("runtime") {
        s.runtime = read_program(p, v, &join(path, "runtime"));
    }
    if let Some(v) = f.get("needs") {
        s.needs = closed_list(p, v, &join(path, "needs"), NEEDS);
    }
    Some(s)
}

fn read_guide(p: &mut Parser, item: &Item, path: &str) -> Option<GuideStep> {
    let f = p.fields(item, path, &shape(GUIDE_FIELDS, &[]))?;
    p.require(&f, path, &["title"]);
    let mut g = GuideStep {
        id: p.field_text(&f, path, "id"),
        kind: p.field_text(&f, path, "kind"),
        title: p.field_text(&f, path, "title").unwrap_or_default(),
        who: p.field_text(&f, path, "who"),
        text: p.field_text(&f, path, "text"),
        command_text: p.field_text(&f, path, "command_text"),
        verify: p.field_text(&f, path, "verify"),
        ..GuideStep::default()
    };
    if let Some(v) = f.get("needs") {
        g.needs = closed_list(p, v, &join(path, "needs"), NEEDS);
    }
    Some(g)
}

fn read_check(p: &mut Parser, item: &Item, path: &str) -> Option<AppToolCheck> {
    let f = p.fields(item, path, &shape(CHECK_FIELDS, &[]))?;
    p.require(&f, path, &["run"]);
    let mut c = AppToolCheck {
        id: p.field_text(&f, path, "id"),
        title: p.field_text(&f, path, "title"),
        on_fail: p.field_text(&f, path, "on_fail"),
        ..AppToolCheck::default()
    };
    if let Some(v) = f.get("run") {
        let at = join(path, "run");
        if let Some(r) = p.fields(v, &at, &shape(RUN_FIELDS, &[])) {
            p.require(&r, &at, &["program"]);
            c.program = p.field_text(&r, &at, "program").unwrap_or_default();
            c.args = text_list(p, &r, &at, "args");
            let name = c.program.trim().to_ascii_lowercase();
            let name = name.strip_suffix(".exe").unwrap_or(&name);
            if INTERPRETERS.contains(&name) || name.starts_with("python") {
                let program_at = join(&at, "program");
                p.err(INTERPRETER, crate::apps::manifest::at(p, &program_at), &program_at, format!("`{}` é um interpretador", c.program));
            }
        }
    }
    if let Some(v) = f.get("expect") {
        let at = join(path, "expect");
        if let Some(e) = p.fields(v, &at, &shape(EXPECT_FIELDS, &[])) {
            c.exit = e.get("exit").and_then(|x| p.integer(x, &join(&at, "exit"))).and_then(|n| i32::try_from(n).ok()).unwrap_or(0);
        }
    }
    Some(c)
}

fn read_bundle_ref(p: &mut Parser, item: &Item, path: &str) -> Option<BundleRef> {
    let f = p.fields(item, path, &shape(BUNDLE_REF_FIELDS, &[]))?;
    p.require(&f, path, &["app"]);
    let mut r = BundleRef { optional: boolean(p, &f, path, "optional"), why: p.field_text(&f, path, "why"), default_on: true, ..BundleRef::default() };
    if let Some(v) = f.get("app") {
        let at = join(path, "app");
        if let Some(app) = p.text(v, &at) {
            if !valid_app_ref(&app) {
                p.err(INVALID_ID, pos(v), &at, format!("app inválido `{app}` (use `<id>` ou `<fonte>/<id>`)"));
            }
            r.app = app;
        }
    }
    if let Some(v) = f.get("version") {
        r.version = range(p, v, &join(path, "version")).unwrap_or_default();
    }
    if let Some(v) = f.get("default") {
        r.default_on = closed(p, v, &join(path, "default"), &[("on", true), ("off", false)]).unwrap_or(true);
    }
    Some(r)
}

fn read_permissions(p: &mut Parser, item: &Item) -> Permissions {
    let mut perms = Permissions::default();
    // Vocabulário fechado: aqui nem `x-...` passa (não dá para consentir com o que não se entende).
    let shape = Shape { accepted: PERMISSION_FIELDS, unsupported: &[], foreign: &[], extensions: false };
    let Some(f) = p.fields(item, "permissions", &shape) else { return perms };
    if let Some(v) = f.get("agents") {
        let mut keys: Vec<&str> = vec!["default"];
        keys.extend(CLIS);
        let strict = Shape { accepted: &keys, unsupported: &[], foreign: &[], extensions: false };
        if let Some(a) = p.fields(v, "permissions.agents", &strict) {
            for (key, value) in &a.entries {
                let at = join("permissions.agents", key);
                if let Some(level) = closed(p, value, &at, CEILINGS) {
                    if *key == "default" {
                        perms.agents_default = Some(level);
                    } else {
                        perms.agents.insert((*key).to_owned(), level);
                    }
                }
            }
        }
    }
    let strict = |accepted: &'static [&'static str]| Shape { accepted, unsupported: &[], foreign: &[], extensions: false };
    if let Some(v) = f.get("folders") {
        perms.folders = p.list(v, "permissions.folders", |p, it, at| {
            let g = p.fields(it, at, &strict(PATH_GRANT_FIELDS))?;
            p.require(&g, at, &["path"]);
            Some(PathGrant { path: p.field_text(&g, at, "path").unwrap_or_default(), why: p.field_text(&g, at, "why").unwrap_or_default() })
        });
    }
    if let Some(v) = f.get("commands") {
        perms.commands = p.list(v, "permissions.commands", |p, it, at| {
            let g = p.fields(it, at, &strict(COMMAND_GRANT_FIELDS))?;
            let grant = CommandGrant {
                program: p.field_text(&g, at, "program"),
                args_prefix: text_list(p, &g, at, "args_prefix"),
                argv: text_list(p, &g, at, "argv"),
                risk: g.get("risk").and_then(|r| closed_text(p, r, &join(at, "risk"), RISKS)),
            };
            if g.has("program") == g.has("argv") {
                p.err(MISSING_FIELD, g.at, at, "use `program` (com `args_prefix`) ou `argv`, um dos dois");
            }
            Some(grant)
        });
    }
    if let Some(v) = f.get("network") {
        perms.network = p.list(v, "permissions.network", |p, it, at| {
            let g = p.fields(it, at, &strict(HOST_GRANT_FIELDS))?;
            p.require(&g, at, &["host"]);
            Some(HostGrant { host: p.field_text(&g, at, "host").unwrap_or_default(), why: p.field_text(&g, at, "why").unwrap_or_default() })
        });
    }
    if let Some(v) = f.get("external_writes") {
        if let Node::Map(entries) = &v.value {
            for (key, value) in entries {
                let at = join("permissions.external_writes", &key.value);
                if let Some(list) = p.text_list(value, &at) {
                    perms.external_writes.insert(key.value.clone(), list);
                }
            }
        } else {
            p.err(NOT_A_MAP, pos(v), "permissions.external_writes", "precisa ser um mapa de serviço para ações");
        }
    }
    if let Some(v) = f.get("mcp") {
        perms.mcp = p.list(v, "permissions.mcp", |p, it, at| {
            let g = p.fields(it, at, &strict(MCP_GRANT_FIELDS))?;
            p.require(&g, at, &["server", "access"]);
            let server = p.field_text(&g, at, "server").unwrap_or_default();
            let access = g.get("access").and_then(|a| closed_text(p, a, &join(at, "access"), ACCESS)).unwrap_or_default();
            Some(McpGrant { server, access })
        });
    }
    perms.env_pass = text_list(p, &f, "permissions", "env_pass");
    perms
}

fn valid_secret_id(id: &str) -> bool {
    let b = id.as_bytes();
    (1..=64).contains(&b.len()) && b[0].is_ascii_alphabetic() && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_')
}

fn read_secret(p: &mut Parser, item: &Item, path: &str) -> Option<SecretDecl> {
    let shape = Shape { accepted: SECRET_FIELDS, unsupported: &[], foreign: &[], extensions: false };
    let f = p.fields(item, path, &shape)?;
    p.require(&f, path, &["id"]);
    let mut s = SecretDecl {
        id: id(p, &f, path, valid_secret_id, "letras, dígitos e _, começando por letra"),
        label: p.field_text(&f, path, "label").unwrap_or_default(),
        used_by: text_list(p, &f, path, "used_by"),
        name: p.field_text(&f, path, "name"),
        required: boolean(p, &f, path, "required"),
        help: p.field_text(&f, path, "help"),
        ..SecretDecl::default()
    };
    if let Some(v) = f.get("delivery") {
        s.delivery = closed_text(p, v, &join(path, "delivery"), DELIVERIES);
    }
    Some(s)
}

fn read_config(p: &mut Parser, item: &Item, path: &str) -> Option<ConfigField> {
    let f = p.fields(item, path, &shape(CONFIG_FIELDS, &[&["secret"]]))?;
    p.require(&f, path, &["id"]);
    let mut c = ConfigField {
        id: id(p, &f, path, valid_secret_id, "letras, dígitos e _, começando por letra"),
        label: p.field_text(&f, path, "label").unwrap_or_default(),
        required: boolean(p, &f, path, "required"),
        ..ConfigField::default()
    };
    if let Some(v) = f.get("type") {
        let at = join(path, "type");
        if matches!(&v.value, Node::Text(t) if matches!(t.as_str(), "secret" | "password" | "token")) {
            p.err(SECRET_IN_CONFIG, pos(v), &at, "`config` não aceita segredo");
        } else {
            c.kind = closed(p, v, &at, CONFIG_KINDS).unwrap_or_default();
        }
    }
    if let Some(v) = f.get("default") {
        c.default = match &v.value {
            Node::Bool(b) => Some(b.to_string()),
            Node::Int(n) => Some(n.to_string()),
            _ => p.text(v, &join(path, "default")),
        };
    }
    Some(c)
}

/// As regras que cruzam campos. Só roda quando a leitura não achou erro.
fn cross_check(p: &mut Parser, m: &AppManifest) {
    let mut seen = HashSet::new();
    for (i, item) in m.items.iter().enumerate() {
        if !seen.insert(item.reference()) {
            let path = format!("items[{i}].id");
            p.err(DUPLICATE_ITEM, at(p, &path), &path, format!("o item {} aparece duas vezes", item.reference()));
        }
    }
    let refs: HashSet<String> = m.items.iter().map(AppItem::reference).collect();
    let secrets: HashSet<&str> = m.secrets.iter().map(|s| s.id.as_str()).collect();
    let config: HashSet<&str> = m.config.iter().map(|c| c.id.as_str()).collect();
    if secrets.len() != m.secrets.len() {
        p.err(DUPLICATE_ITEM, at(p, "secrets"), "secrets", "há segredos com o mesmo id");
    }
    if config.len() != m.config.len() {
        p.err(DUPLICATE_ITEM, at(p, "config"), "config", "há valores de `config` com o mesmo id");
    }
    if m.items.iter().any(|i| matches!(i, AppItem::Bundle { .. }))
        && (m.items.len() > 1 || !m.requires.is_empty() || m.permissions != Permissions::default() || !m.secrets.is_empty())
    {
        p.err(BUNDLE_ALONE, at(p, "items"), "items", "o pacote mistura o item `bundle` com outros itens ou pedidos");
    }
    for (i, secret) in m.secrets.iter().enumerate() {
        for (j, used) in secret.used_by.iter().enumerate() {
            if !refs.contains(used) {
                let path = format!("secrets[{i}].used_by[{j}]");
                p.err(UNKNOWN_REF, at(p, &path), &path, format!("`{used}` não é um item do app (use `<tipo>/<id>`)"));
            }
        }
    }
    for (i, item) in m.items.iter().enumerate() {
        match item {
            AppItem::Mcp(mcp) => {
                for (name, value) in &mcp.env {
                    let path = format!("items[{i}].env.{name}");
                    match value {
                        McpEnv::Secret(id) if !secrets.contains(id.as_str()) => {
                            p.err(UNKNOWN_REF, at(p, &path), &path, format!("o segredo `{id}` não está em `secrets`"))
                        }
                        McpEnv::Config(id) if !config.contains(id.as_str()) => {
                            p.err(UNKNOWN_REF, at(p, &path), &path, format!("o valor `{id}` não está em `config`"))
                        }
                        _ => {}
                    }
                }
                if let Some(tool) = &mcp.tool
                    && !refs.contains(&format!("tool/{tool}"))
                {
                    let path = format!("items[{i}].command.tool");
                    p.err(UNKNOWN_REF, at(p, &path), &path, format!("não há item `tool` com o id `{tool}`"));
                }
            }
            AppItem::Template(t) => {
                if let Some(preset) = &t.preset
                    && !refs.contains(&format!("preset/{preset}"))
                    && !refs.contains(&format!("role/{preset}"))
                {
                    let path = format!("items[{i}].preset");
                    p.err(UNKNOWN_REF, at(p, &path), &path, format!("não há item `preset` ou `role` com o id `{preset}`"));
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALIDO: &str = r#"schema: agent-vision/app@1
id: gh
version: 1.2.0
name: GitHub CLI para agentes
summary: Skills, workflows e MCP do GitHub
license: MIT
tags: [git, github]
x-interno: livre
compat:
  os: [windows, linux]
  clis: [claude, codex, opencode]
  requires_programs: [ { program: git, minimum: "2.40.0" } ]
scope: [project, user]
requires:
  - { app: plataforma/base, version: "^1.0", why: "a base" }
items:
  - type: tool
    id: gh
    detect:
      programs: [gh]
      version: { args: [--version], regex: "gh version (\\d+\\.\\d+\\.\\d+)" }
      minimum: 2.50.0
    install:
      windows:
        - { via: winget, package: GitHub.cli }
      linux:
        - { via: link, url: "https://github.com/cli/cli/releases/latest", needs: [admin] }
    checks:
      - { id: sessao, title: "Logado?", run: { program: gh, args: [auth, status] }, expect: { exit: 0 } }
    guide:
      - { id: login, kind: login, title: "Entrar no GitHub", who: person, needs: [network, browser], command_text: "gh auth login" }
  - type: skill
    id: gh-pr
    path: skills/gh-pr
  - type: workflow
    id: gh-descrever-pr
    path: workflows/gh-descrever-pr.yaml
  - type: role
    id: revisor
    path: roles/revisor.md
  - type: preset
    id: escritor
    agent: codex
    autonomy: full
    path: presets/escritor.md
  - type: template
    id: descrever
    prompt: Descreva o PR {{pr}}
    preset: escritor
  - type: mcp
    id: github
    transport: stdio
    command: { program: github-mcp-server, args: [stdio, --read-only] }
    env:
      GITHUB_PERSONAL_ACCESS_TOKEN: { secret: github_token }
      GH_HOST: github.com
      REPO: { config: repo_padrao }
permissions:
  agents: { default: edit, codex: read-only }
  folders:
    - { path: ".agent-vision/reports/gh-*", why: "relatórios" }
  commands:
    - { program: gh, args_prefix: [pr, view], risk: read }
  network:
    - { host: api.github.com, why: "MCP" }
  mcp:
    - { server: github, access: read }
secrets:
  - id: github_token
    label: Token do GitHub
    used_by: [mcp/github]
    delivery: env
    name: GITHUB_PERSONAL_ACCESS_TOKEN
config:
  - { id: repo_padrao, label: "Repositório padrão", type: string, required: false }
"#;

    fn erros(src: &str) -> Vec<Diagnostic> {
        parse_manifest(src).expect_err("devia recusar")
    }

    fn um_erro(src: &str) -> Diagnostic {
        let ds = erros(src);
        assert_eq!(ds.len(), 1, "{ds:#?}");
        ds.into_iter().next().unwrap()
    }

    fn minimo(items: &str) -> String {
        format!("schema: agent-vision/app@1\nid: x1\nversion: 1.0.0\nname: X\nsummary: s\nitems:\n{items}")
    }

    #[test]
    fn manifesto_valido_passa_com_o_mapeamento() {
        let (m, warnings) = parse_manifest(VALIDO).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!((m.id.as_str(), m.version.as_str()), ("gh", "1.2.0"));
        assert_eq!(m.scope, [InstallScope::Project, InstallScope::User]);
        assert_eq!(m.requires[0].target(), (Some("plataforma"), "base"));
        assert_eq!(m.items.len(), 7);
        let AppItem::Tool(tool) = &m.items[0] else { panic!() };
        assert_eq!(tool.detect.version_args, ["--version"]);
        assert_eq!(tool.install["windows"][0].package.as_deref(), Some("GitHub.cli"));
        assert_eq!(tool.checks[0].program, "gh");
        assert_eq!(m.items[1].path(), Some("skills/gh-pr"));
        let AppItem::Mcp(mcp) = &m.items[6] else { panic!() };
        assert_eq!(mcp.env["GITHUB_PERSONAL_ACCESS_TOKEN"], McpEnv::Secret("github_token".into()));
        assert_eq!(mcp.env["GH_HOST"], McpEnv::Text("github.com".into()));
        assert_eq!(m.ceiling(), Autonomy::Edit);
        // O preset pede `full`, o teto do app é `edit`.
        let AppItem::Preset(preset) = &m.items[4] else { panic!() };
        assert_eq!(m.capped(preset.autonomy), Autonomy::Edit);
        assert_eq!(m.capped(Some(Autonomy::ReadOnly)), Autonomy::ReadOnly);
        assert_eq!(m.capped(Some(Autonomy::Ask)), Autonomy::Edit, "ask conta como full");
        assert_eq!(m.permissions.agents["codex"], Autonomy::ReadOnly);
        assert!(m.supports_os("windows") && !m.supports_os("darwin"));
    }

    #[test]
    fn sem_teto_declarado_e_so_leitura() {
        let (m, _) = parse_manifest(&minimo("  - { type: skill, id: a, path: skills/a }\n")).unwrap();
        assert_eq!(m.ceiling(), Autonomy::ReadOnly);
        assert_eq!(m.capped(Some(Autonomy::Full)), Autonomy::ReadOnly);
        assert_eq!(m.scope, [InstallScope::Project], "o padrão é o projeto");
    }

    #[test]
    fn item_screen_le_o_arquivo_e_tipos_fora_da_v1_sao_recusados() {
        let (m, _) = parse_manifest(&minimo("  - { type: screen, id: painel, path: telas/painel.yaml }\n")).unwrap();
        assert_eq!(m.items[0], AppItem::Screen { id: "painel".into(), path: "telas/painel.yaml".into() });
        let d = um_erro(&minimo("  - { type: screen, id: painel }\n"));
        assert_eq!(d.code, "missing_field");
        let d = um_erro(&minimo("  - { type: adapter, id: a }\n"));
        assert!(d.message.contains("adaptador por configuração"), "{}", d.message);
        let d = um_erro(&minimo("  - { type: connector, id: c, path: c.yaml }\n"));
        assert_eq!(d.code, "unsupported_item");
        let d = um_erro(&minimo("  - { type: skil, id: a, path: a }\n"));
        assert_eq!(d.code, "unknown_value");
        assert!(d.message.contains("`skill`"), "{}", d.message);
    }

    #[test]
    fn semver_invalida_e_recusada() {
        let d = um_erro(&VALIDO.replace("version: 1.2.0\nname", "version: \"1.2\"\nname"));
        assert_eq!(d.code, "invalid_version");
        assert_eq!((d.line, d.col), (3, 10));
        let d = um_erro(&VALIDO.replace("version: \"^1.0\"", "version: \"um\""));
        assert_eq!(d.code, "invalid_range");
    }

    #[test]
    fn caminho_com_ponto_ponto_ou_absoluto_e_recusado() {
        for ruim in ["../fora", "/etc/skill", "skills/../../x", "C:\\\\x", "a//b"] {
            let d = um_erro(&minimo(&format!("  - {{ type: skill, id: a, path: \"{ruim}\" }}\n")));
            assert_eq!(d.code, "unsafe_path", "{ruim}");
            assert_eq!(d.path, "items[0].path");
        }
        let d = um_erro(&minimo("  - { type: skill, id: a, path: a }\nicon: /icon.png\n"));
        assert_eq!(d.code, "unsafe_path");
    }

    #[test]
    fn campo_desconhecido_sugere_e_x_e_livre() {
        let d = um_erro(&VALIDO.replace("summary: Skills", "sumary: Skills").replace("name: GitHub", "summary: x\nname: GitHub"));
        assert_eq!(d.code, "unknown_field");
        assert!(d.message.contains("`summary`"), "{}", d.message);
        let d = um_erro(&VALIDO.replace("  network:", "  x-rede: 1\n  network:"));
        assert_eq!(d.code, "unknown_field", "em permissions nem x- passa");
        let d = um_erro(&VALIDO.replace("scope: [project, user]", "scope: [project]\ntriggers: []"));
        assert_eq!(d.code, "unsupported_field");
    }

    #[test]
    fn sonda_de_versao_so_da_lista_fechada() {
        let d = um_erro(&VALIDO.replace("args: [--version]", "args: [--install]"));
        assert_eq!(d.code, "unsafe_probe");
        let d = um_erro(&VALIDO.replace("program: gh, args: [auth", "program: bash, args: [auth"));
        assert_eq!(d.code, "interpreter_check");
        let d = um_erro(&VALIDO.replace("via: winget", "via: curl"));
        assert_eq!(d.code, "unknown_value");
        let d = um_erro(&VALIDO.replace("url: \"https://github.com", "url: \"http://github.com"));
        assert_eq!(d.code, "insecure_url");
    }

    #[test]
    fn referencias_cruzadas() {
        let d = um_erro(&VALIDO.replace("used_by: [mcp/github]", "used_by: [mcp/gitlab]"));
        assert_eq!(d.code, "unknown_ref");
        let d = um_erro(&VALIDO.replace("{ secret: github_token }", "{ secret: outro }"));
        assert_eq!(d.code, "unknown_ref");
        assert_eq!(d.path, "items[6].env.GITHUB_PERSONAL_ACCESS_TOKEN");
        let d = um_erro(&VALIDO.replace("preset: escritor", "preset: ninguem"));
        assert_eq!(d.code, "unknown_ref");
        let d = um_erro(&VALIDO.replace("id: revisor", "id: gh-pr").replace("type: role", "type: skill").replace("roles/revisor.md", "skills/b"));
        assert_eq!(d.code, "duplicate_item");
        let d = um_erro(&VALIDO.replace("type: string, required", "type: secret, required"));
        assert_eq!(d.code, "secret_in_config");
    }

    #[test]
    fn pacote_so_com_o_bundle() {
        let bundle = "  - type: bundle\n    apps:\n      - { app: plataforma/gh, version: \"^1.2\" }\n      - { app: rtk, optional: true, default: off }\n";
        let (m, _) = parse_manifest(&minimo(bundle)).unwrap();
        assert!(m.is_bundle());
        let AppItem::Bundle { apps, .. } = &m.items[0] else { panic!() };
        assert!(apps[0].default_on && !apps[1].default_on);
        let misturado = format!("{bundle}  - {{ type: skill, id: a, path: a }}\n");
        assert_eq!(um_erro(&minimo(&misturado)).code, "bundle_alone");
    }
}
