//! A proposta de importação de um app no Dify (ADR 0051): a ferramenta `dify_propose_import` confere o DSL, grava o
//! texto em `<dados>/dify/proposals/<nome>-<hash>.yml` e abre uma pendência «Importar este app no Dify?». **A
//! ferramenta nunca fala com o Dify nem importa.**
//!
//! # Regras
//!
//! - **O DSL é dado de fora.** Até [`MAX_DSL_BYTES`], UTF-8, um só documento YAML com `kind: app`, um modo conhecido
//!   ([`MODES`]) e `app.name`; variável de ambiente secreta com valor é recusada (o valor iria parar no Dify e no
//!   arquivo). O resumo que a pessoa lê sai limpo e com teto ([`client::clean`]).
//! - **O arquivo é do daemon**, fora do projeto: a pasta é aberta sem seguir link (`av_core::nofollow`), o nome é
//!   montado aqui (`<nome>-<sha256>.yml`) e a gravação é por arquivo temporário e troca de nome.
//! - **A pendência leva a ação do daemon** ([`KIND`], opção A), posta por `Manager::pending_create_with_action`; o
//!   agent não a escolhe. A mesma proposta aberta (mesmo hash) devolve a pendência que existe.
//! - **Só a resposta A importa** ([`Dify::settle`]): o daemon relê o arquivo, confere o hash pelo nome (arquivo trocado
//!   é recusado), importa pelo console (`/apps/imports`) e grava o resultado na pendência, uma vez. Sem o console, o
//!   resultado diz o que falta. Outra resposta grava «não importado» depois da janela em que a pessoa ainda pode
//!   corrigir (`CORRECT_WINDOW_SECS`); cancelar não grava nada. Corrigir depois de importado não desfaz a importação.
//! - O seguidor ([`spawn_follow`]) acorda com `PendingAnswered` do barramento e, ao subir (ou se o barramento
//!   atrasar), resolve as devidas (`Manager::pending_actions_due`): o que foi respondido com o daemon parado também é
//!   importado.

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use av_core::model::BusMessage;
use av_core::nofollow::{Dir, Kind};
use av_core::pending::{
    CORRECT_WINDOW_SECS, Pending, PendingAction, PendingAnswerForm, PendingInput, PendingOptionInput, PendingState,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::client::clean;
use super::{Dify, DifyError};

/// O tipo da ação da pendência.
pub(crate) const KIND: &str = "dify_import";
/// Maior DSL aceito.
pub(crate) const MAX_DSL_BYTES: usize = 1 << 20;
/// Os modos de app que podem ser propostos.
pub(crate) const MODES: [&str; 5] = ["workflow", "advanced-chat", "chat", "agent-chat", "completion"];
/// Mais itens em cada lista do resumo.
const MAX_LIST: usize = 40;
/// Maior pedaço do nome no arquivo.
const MAX_SLUG: usize = 40;

/// O que a pessoa precisa saber de um DSL para decidir.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub(crate) struct DslSummary {
    pub name: String,
    pub mode: String,
    /// A versão do formato do DSL.
    pub version: Option<String>,
    pub description: Option<String>,
    pub nodes: usize,
    pub node_types: BTreeMap<String, usize>,
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
    /// Algum nó (ou a configuração do app de chat) chama um modelo: gasta a cota do provedor no Dify.
    pub uses_model: bool,
    pub models: Vec<String>,
    /// O que sai do Dify: ferramentas, pedidos HTTP, plugins de que o app depende.
    pub external: Vec<String>,
    pub uses_code: bool,
    pub sha256: String,
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty()).map(clean)
}

fn push(list: &mut Vec<String>, item: String) {
    if list.len() < MAX_LIST && !list.contains(&item) {
        list.push(item);
    }
}

/// Confere o DSL e devolve o resumo. O erro diz o que corrigir.
pub(crate) fn check_dsl(dsl: &str) -> Result<DslSummary, String> {
    if dsl.len() > MAX_DSL_BYTES {
        return Err(format!("o DSL passa de {} KiB", MAX_DSL_BYTES >> 10));
    }
    if dsl.trim().is_empty() {
        return Err("o DSL está vazio".into());
    }
    let root: Value = serde_saphyr::from_str(dsl).map_err(|_| "o DSL não é um YAML válido (um documento só)".to_owned())?;
    if !root.is_object() {
        return Err("o DSL precisa ser um objeto YAML".into());
    }
    if root["kind"].as_str().map(str::trim) != Some("app") {
        return Err("o DSL precisa trazer `kind: app`".into());
    }
    let app = &root["app"];
    let mode = app["mode"].as_str().map(str::trim).unwrap_or_default();
    if !MODES.contains(&mode) {
        return Err(format!("o modo do app (`app.mode`) precisa ser um destes: {}", MODES.join(", ")));
    }
    let name = text(&app["name"]).ok_or("o app precisa de um nome (`app.name`)")?;
    let workflow = &root["workflow"];
    for variable in workflow["environment_variables"].as_array().into_iter().flatten() {
        let secret = variable["value_type"] == "secret";
        if secret && variable["value"].as_str().is_some_and(|v| !v.is_empty()) {
            let which = text(&variable["name"]).unwrap_or_default();
            return Err(format!("a variável de ambiente secreta {which:?} traz valor: tire o valor do DSL (a pessoa preenche no Dify)"));
        }
    }
    let mut summary = DslSummary {
        name,
        mode: mode.to_owned(),
        version: text(&root["version"]),
        description: text(&app["description"]),
        sha256: sha256(dsl.as_bytes()),
        ..Default::default()
    };
    for node in workflow["graph"]["nodes"].as_array().into_iter().flatten() {
        let data = &node["data"];
        let kind = text(&data["type"]).unwrap_or_else(|| "desconhecido".into());
        summary.nodes += 1;
        *summary.node_types.entry(kind.clone()).or_default() += 1;
        match kind.as_str() {
            "start" => data["variables"].as_array().into_iter().flatten().filter_map(|v| text(&v["variable"])).for_each(|v| push(&mut summary.inputs, v)),
            "end" => data["outputs"].as_array().into_iter().flatten().filter_map(|v| text(&v["variable"])).for_each(|v| push(&mut summary.outputs, v)),
            "llm" | "question-classifier" | "parameter-extractor" | "agent" => {
                summary.uses_model = true;
                if let Some(model) = model_name(&data["model"]) {
                    push(&mut summary.models, model);
                }
            }
            "tool" => {
                let tool = [text(&data["provider_id"]), text(&data["tool_name"])].into_iter().flatten().collect::<Vec<_>>().join("/");
                push(&mut summary.external, format!("ferramenta {}", if tool.is_empty() { "sem nome".into() } else { tool }));
            }
            "http-request" => push(&mut summary.external, "pedido HTTP".into()),
            "code" => summary.uses_code = true,
            _ => {}
        }
    }
    if let Some(model) = model_name(&root["model_config"]["model"]) {
        summary.uses_model = true;
        push(&mut summary.models, model);
    }
    for dependency in root["dependencies"].as_array().into_iter().flatten() {
        let value = &dependency["value"];
        if let Some(plugin) = text(&value["plugin_unique_identifier"]).or_else(|| text(&value["marketplace_plugin_unique_identifier"])) {
            push(&mut summary.external, format!("plugin {plugin}"));
        }
    }
    Ok(summary)
}

fn model_name(model: &Value) -> Option<String> {
    let name = text(&model["name"])?;
    Some(match text(&model["provider"]) {
        Some(provider) => format!("{provider}/{name}"),
        None => name,
    })
}

/// O nome do arquivo da proposta: `<nome em [a-z0-9-]>-<sha256>.yml`.
pub(crate) fn file_name(name: &str, sha: &str) -> String {
    let mut slug = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
        if slug.len() >= MAX_SLUG {
            break;
        }
    }
    let slug = slug.trim_matches('-');
    format!("{}-{sha}.yml", if slug.is_empty() { "app" } else { slug })
}

/// O hash do nome de um arquivo de proposta, se o nome é um que o daemon monta.
fn hash_of(file: &str) -> Option<&str> {
    let stem = file.strip_suffix(".yml")?;
    let (slug, sha) = stem.rsplit_once('-')?;
    let slug_ok = !slug.is_empty() && slug.len() <= MAX_SLUG && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    (slug_ok && sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())).then_some(sha)
}

/// Grava o texto na pasta, sem seguir link: temporário e troca de nome. Um arquivo com o mesmo nome (mesmo hash) fica.
fn write_proposal(dir: &Path, file: &str, dsl: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let folder = Dir::open(dir)?;
    match folder.kind(OsStr::new(file)) {
        Ok(Kind::File) => return Ok(()),
        Ok(_) => return Err(std::io::Error::other("já existe algo que não é arquivo com o nome da proposta")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let temp = format!(".{}.tmp", Uuid::new_v4());
    let mut out = folder.create_new(OsStr::new(&temp))?;
    let written = out.write_all(dsl.as_bytes()).and_then(|()| out.sync_all());
    drop(out);
    if let Err(e) = written.and_then(|()| folder.rename(OsStr::new(&temp), OsStr::new(file))) {
        let _ = folder.remove_file(OsStr::new(&temp));
        return Err(e);
    }
    Ok(())
}

/// Relê a proposta sem seguir link e confere o hash do nome.
fn read_proposal(dir: &Path, file: &str) -> Result<String, String> {
    let sha = hash_of(file).ok_or("o nome do arquivo da proposta não é um que o agent-vision grava")?;
    let folder = Dir::open(dir).map_err(|_| "a pasta das propostas não abriu".to_owned())?;
    let handle = folder.open_regular(OsStr::new(file)).map_err(|_| "o arquivo da proposta não abriu".to_owned())?;
    let mut handle = handle.ok_or("o arquivo da proposta não existe mais (ou não é um arquivo comum)")?;
    let mut bytes = Vec::new();
    Read::take(&mut handle, MAX_DSL_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|_| "o arquivo da proposta não pôde ser lido".to_owned())?;
    if bytes.len() > MAX_DSL_BYTES || sha256(&bytes) != sha {
        return Err("o arquivo da proposta mudou depois que a pendência foi criada: nada foi importado".into());
    }
    String::from_utf8(bytes).map_err(|_| "o arquivo da proposta não é UTF-8".into())
}

/// O texto da pendência: o resumo do DSL e o motivo da tarefa.
fn context(summary: &DslSummary, file: &Path, reason: Option<&str>) -> String {
    let yes_no = |b: bool| if b { "sim" } else { "não" };
    let list = |items: &[String]| if items.is_empty() { "nenhuma".to_owned() } else { items.join(", ") };
    let types = summary.node_types.iter().map(|(k, n)| format!("{k} {n}")).collect::<Vec<_>>().join(", ");
    let mut out = format!(
        "Uma tarefa propôs importar este app no Dify. Nada foi importado: só a resposta A faz o agent-vision importar, \
         pelo console do Dify, exatamente o texto conferido (o hash abaixo).\n\n\
         Nome: {}\nModo: {}\n",
        summary.name, summary.mode
    );
    if let Some(description) = &summary.description {
        out.push_str(&format!("Descrição: {description}\n"));
    }
    out.push_str(&format!("Nós: {}{}\n", summary.nodes, if types.is_empty() { String::new() } else { format!(" ({types})") }));
    out.push_str(&format!("Entradas: {}\nSaídas: {}\n", list(&summary.inputs), list(&summary.outputs)));
    let models = if summary.models.is_empty() { String::new() } else { format!(" ({})", summary.models.join(", ")) };
    out.push_str(&format!("Usa modelo: {}{models}\n", yes_no(summary.uses_model)));
    out.push_str(&format!("Sai do Dify: {}\nUsa código: {}\n", list(&summary.external), yes_no(summary.uses_code)));
    out.push_str(&format!("SHA-256: {}\nArquivo: {}\n", summary.sha256, file.display()));
    if let Some(reason) = reason {
        out.push_str(&format!("\nMotivo da tarefa: {reason}\n"));
    }
    out
}

/// O que `dify_propose_import` devolve.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Proposal {
    pub pending: i64,
    pub already_existed: bool,
    pub file: String,
    pub summary: DslSummary,
}

/// Como terminou uma tentativa de resolver a ação de uma pendência.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Settled {
    /// O resultado foi gravado.
    Done(Box<Pending>),
    /// A resposta ainda pode ser corrigida: tente de novo depois disso.
    Wait(Duration),
    /// Nada a fazer (sem ação do Dify, já resolvida, aberta, cancelada ou em curso).
    Skip,
}

impl Dify {
    fn proposals_dir(&self) -> Result<PathBuf, DifyError> {
        self.dir.as_ref().map(|d| d.join("proposals")).ok_or_else(|| DifyError::Console("o daemon roda sem pasta de dados: não há onde gravar a proposta".into()))
    }

    /// `dify_propose_import`: confere o DSL, grava a proposta e abre a pendência da tarefa `task`. Não fala com o Dify.
    pub(crate) async fn propose(&self, task: Uuid, dsl: &str, reason: Option<&str>) -> Result<Proposal, DifyError> {
        let summary = check_dsl(dsl).map_err(|e| DifyError::Console(format!("DSL recusado: {e}")))?;
        let dir = self.proposals_dir()?;
        let file = file_name(&summary.name, &summary.sha256);
        let path = dir.join(&file);
        let reason = reason.map(clean).filter(|r| !r.is_empty());
        let input = PendingInput {
            title: format!("Importar o app «{}» no Dify?", summary.name),
            context: context(&summary, &path, reason.as_deref()),
            options: vec![
                PendingOptionInput {
                    label: "Importar no Dify".into(),
                    detail: Some("O agent-vision relê o arquivo, confere o hash e importa pelo console do Dify. O app nasce sem publicar.".into()),
                    recommended: true,
                },
                PendingOptionInput {
                    label: "Não importar".into(),
                    detail: Some("Nada vai ao Dify; o arquivo da proposta fica na pasta do daemon.".into()),
                    recommended: false,
                },
            ],
            recommendation_reason: Some(reason.clone().unwrap_or_else(|| "A tarefa propôs o app; confira o resumo antes.".into()).chars().take(200).collect()),
            allow_other: Some(false),
            dedupe_key: Some(format!("dify-import-{}", &summary.sha256[..16])),
            ..Default::default()
        };
        let action = PendingAction { kind: KIND.into(), reference: file.clone(), on: "A".into(), result: None };
        let (manager, text, written) = (self.manager.clone(), dsl.to_owned(), file.clone());
        let created = tokio::task::spawn_blocking(move || {
            write_proposal(&dir, &written, &text).map_err(|e| DifyError::Console(format!("a proposta não pôde ser gravada: {e}")))?;
            manager.pending_create_with_action(task, input, action).map_err(|e| DifyError::Console(e.to_string()))
        })
        .await
        .map_err(|e| DifyError::Console(format!("gravação interrompida: {e}")))??;
        Ok(Proposal { pending: created.pending.seq, already_existed: created.already_existed, file: path.display().to_string(), summary })
    }

    /// Resolve a ação de importação da pendência `id`, se for a vez dela (ver o `//!`). `now` é a hora da conferência
    /// da janela de correção.
    pub(crate) async fn settle(&self, id: Uuid, now: DateTime<Utc>) -> Settled {
        let manager = self.manager.clone();
        let Ok(Ok(pending)) = tokio::task::spawn_blocking(move || manager.pending_get(id)).await else { return Settled::Skip };
        let Some(action) = pending.action.as_ref().filter(|a| a.kind == KIND && a.result.is_none()) else { return Settled::Skip };
        let Some(answer) = pending.answer.as_ref().filter(|_| pending.state == PendingState::Answered) else { return Settled::Skip };
        let chosen = answer.form == PendingAnswerForm::Option && answer.option.as_deref().is_some_and(|o| o.eq_ignore_ascii_case(&action.on));
        if !chosen {
            let fixed = answer.at + chrono::Duration::seconds(CORRECT_WINDOW_SECS);
            if fixed > now {
                return Settled::Wait((fixed - now).to_std().unwrap_or_default() + Duration::from_secs(1));
            }
        }
        if !self.settling.lock().unwrap().insert(id) {
            return Settled::Skip;
        }
        let (done, text) = if chosen { self.import(&action.reference).await } else { (false, "Não importado: a resposta não foi a A.".to_owned()) };
        let manager = self.manager.clone();
        let saved = tokio::task::spawn_blocking(move || manager.pending_action_result(id, done, &text)).await;
        self.settling.lock().unwrap().remove(&id);
        match saved {
            Ok(Ok(pending)) => Settled::Done(Box::new(pending)),
            Ok(Err(e)) => {
                tracing::warn!(pending = %id, "o resultado da importação do Dify não foi gravado: {e}");
                Settled::Skip
            }
            Err(e) => {
                tracing::warn!(pending = %id, "o resultado da importação do Dify não foi gravado: {e}");
                Settled::Skip
            }
        }
    }

    /// Relê a proposta, confere o hash e importa pelo console. Devolve se importou e o texto do resultado.
    async fn import(&self, file: &str) -> (bool, String) {
        let dir = match self.proposals_dir() {
            Ok(dir) => dir,
            Err(e) => return (false, format!("Não importado: {e}")),
        };
        let owned = file.to_owned();
        let dsl = match tokio::task::spawn_blocking(move || read_proposal(&dir, &owned)).await {
            Ok(Ok(dsl)) => dsl,
            Ok(Err(e)) => return (false, format!("Não importado: {e}")),
            Err(e) => return (false, format!("Não importado: leitura interrompida ({e})")),
        };
        let result = match self.console().await {
            Ok(mut console) => console.import(&dsl, None).await,
            Err(e) => Err(e),
        };
        match result {
            Ok(outcome) => {
                let app = outcome.app_id.as_deref().unwrap_or("sem id");
                let confirmed = if outcome.confirmed { " (o Dify pediu confirmação da versão do DSL, e o agent-vision confirmou)" } else { "" };
                (true, format!("Importado no Dify: app {app}, estado {}{confirmed}. O app nasce sem publicar.", outcome.status))
            }
            Err(DifyError::NoConsole | DifyError::NotConfigured) => {
                (false, "Não importado: falta ligar o Dify com o login do console (e-mail e senha no cofre) na tela Dify.".into())
            }
            Err(e) => (false, format!("Não importado: {e}")),
        }
    }

    /// Resolve a pendência `id`, esperando a janela de correção quando a resposta não é a A.
    async fn settle_in_time(self: Arc<Self>, id: Uuid) {
        loop {
            match self.settle(id, Utc::now()).await {
                Settled::Wait(wait) => tokio::time::sleep(wait).await,
                Settled::Done(_) | Settled::Skip => return,
            }
        }
    }

    /// As devidas (respondidas sem resultado), cada uma no seu tempo.
    async fn settle_due(self: &Arc<Self>) {
        let manager = self.manager.clone();
        let due = tokio::task::spawn_blocking(move || manager.pending_actions_due(KIND)).await;
        for pending in due.ok().and_then(Result::ok).unwrap_or_default() {
            tokio::spawn(self.clone().settle_in_time(pending.id));
        }
    }
}

/// O seguidor das respostas: acorda com `PendingAnswered` e, ao subir ou se o barramento atrasar, resolve as devidas.
pub(crate) fn spawn_follow(dify: Arc<Dify>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut bus = dify.manager.subscribe();
        dify.settle_due().await;
        loop {
            match bus.recv().await {
                Ok(BusMessage::PendingAnswered(pending)) => {
                    tokio::spawn(dify.clone().settle_in_time(pending.id));
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => dify.settle_due().await,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
            }
        }
    })
}

/// O conjunto das pendências sendo resolvidas agora (uma vez cada).
pub(crate) type Settling = std::sync::Mutex<HashSet<Uuid>>;

#[cfg(test)]
mod tests {
    use av_core::pending::{PendingAnswerInput, PendingFilter};
    use av_core::{AgentKind, Manager, Store, Task};

    use super::super::config::ConsoleLogin;
    use super::super::fake;
    use super::*;

    const DSL: &str = "\
version: 0.3.0
kind: app
app:
  name: Resumo Diário
  mode: workflow
  description: Resume o dia
workflow:
  environment_variables:
    - name: token
      value_type: secret
      value: ''
  graph:
    nodes:
      - data: { type: start, variables: [{ variable: texto }] }
      - data: { type: llm, model: { provider: openai, name: gpt-4o } }
      - data: { type: tool, provider_id: tavily, tool_name: search }
      - data: { type: end, outputs: [{ variable: resumo }] }
";

    #[test]
    fn dify_dsl_conferido_e_resumido() {
        let summary = check_dsl(DSL).unwrap();
        assert_eq!((summary.name.as_str(), summary.mode.as_str(), summary.nodes), ("Resumo Diário", "workflow", 4));
        assert_eq!((summary.inputs.clone(), summary.outputs.clone()), (vec!["texto".to_owned()], vec!["resumo".to_owned()]));
        assert!(summary.uses_model && summary.models == ["openai/gpt-4o"] && !summary.uses_code);
        assert_eq!(summary.external, ["ferramenta tavily/search"]);
        assert_eq!(summary.sha256, sha256(DSL.as_bytes()));
        assert_eq!(file_name(&summary.name, &summary.sha256), format!("resumo-di-rio-{}.yml", summary.sha256));
        assert!(hash_of(&file_name("Ação!", &summary.sha256)).is_some());
        assert!(hash_of("../x-abc.yml").is_none());
    }

    #[test]
    fn dify_dsl_invalido_recusado() {
        let cases = [
            ("", "vazio"),
            ("kind: app\napp: [", "YAML"),
            ("- a\n- b", "objeto"),
            ("kind: workflow\napp: { name: x, mode: workflow }", "kind: app"),
            ("kind: app\napp: { name: x, mode: robo }", "modo"),
            ("kind: app\napp: { mode: chat }", "nome"),
            ("kind: app\napp: { name: x, mode: workflow }\nworkflow: { environment_variables: [{ name: k, value_type: secret, value: abc }] }", "secreta"),
        ];
        for (dsl, expected) in cases {
            let error = check_dsl(dsl).unwrap_err();
            assert!(error.contains(expected), "{dsl:?}: {error}");
        }
        assert!(check_dsl(&format!("kind: app\n# {}", "x".repeat(MAX_DSL_BYTES))).unwrap_err().contains("KiB"));
    }

    /// Um banco com uma tarefa agendada para amanhã (nenhuma CLI roda), só para ser a autora da pendência.
    fn manager_with_task() -> (Manager, Task) {
        let manager = Manager::with_binaries(Store::in_memory().unwrap(), [(AgentKind::ClaudeCode, std::env::current_exe().unwrap())].into()).unwrap();
        let spec = serde_json::from_value(serde_json::json!({
            "agent": "claude_code", "prompt": "proponha", "cwd": std::env::temp_dir(), "autonomy": "edit",
            "start_at": Utc::now() + chrono::Duration::days(1)
        }))
        .unwrap();
        let task = manager.submit(spec).unwrap();
        (manager, task)
    }

    fn answer(letter: &str) -> PendingAnswerInput {
        PendingAnswerInput { attachments: Vec::new(), form: PendingAnswerForm::Option, option: Some(letter.into()), text: None }
    }

    async fn setup() -> (fake::FakeDify, Arc<Dify>, tempfile::TempDir, Task) {
        let server = fake::start().await;
        let mut config = fake::config(&server.url);
        config.console = Some(ConsoleLogin::default());
        let data = tempfile::tempdir().unwrap();
        let (manager, author) = manager_with_task();
        let dify = fake::dify_on(manager, &config, fake::secrets(), Some(data.path().join("dify")));
        (server, dify, data, author)
    }

    #[tokio::test]
    async fn dify_proposta_cria_pendencia_e_a_importa() {
        let (server, dify, data, author) = setup().await;
        let proposal = dify.propose(author.id, DSL, Some("o time pediu um resumo diário")).await.unwrap();
        assert!(!proposal.already_existed);
        let file = data.path().join("dify/proposals").join(file_name("Resumo Diário", &proposal.summary.sha256));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), DSL);
        assert!(server.state.requests.lock().unwrap().is_empty(), "propor não fala com o Dify");

        let pending = dify.manager.pending_find(&proposal.pending.to_string()).unwrap();
        assert_eq!(pending.title, "Importar o app «Resumo Diário» no Dify?");
        assert!(pending.context.contains("SHA-256") && pending.context.contains("openai/gpt-4o"), "{}", pending.context);
        assert_eq!(pending.action.as_ref().unwrap().kind, KIND);
        assert_eq!(pending.recommended().unwrap().0, "A");
        // A mesma proposta aberta devolve a mesma pendência.
        assert!(dify.propose(author.id, DSL, None).await.unwrap().already_existed);

        // Aberta: nada a fazer.
        assert_eq!(dify.settle(pending.id, Utc::now()).await, Settled::Skip);
        dify.manager.pending_answer(pending.id, &answer("A")).unwrap();
        let Settled::Done(done) = dify.settle(pending.id, Utc::now()).await else { panic!("devia importar") };
        let result = done.action.unwrap().result.unwrap();
        assert!(result.done && result.text.contains("app-novo"), "{}", result.text);
        assert_eq!(*server.state.imports.lock().unwrap(), [DSL.to_owned()]);
        // Uma vez só.
        assert_eq!(dify.settle(pending.id, Utc::now()).await, Settled::Skip);
        assert_eq!(server.state.imports.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn dify_resposta_b_nao_importa_e_espera_a_janela() {
        let (server, dify, _data, author) = setup().await;
        let proposal = dify.propose(author.id, DSL, None).await.unwrap();
        let id = dify.manager.pending_find(&proposal.pending.to_string()).unwrap().id;
        dify.manager.pending_answer(id, &answer("B")).unwrap();
        assert!(matches!(dify.settle(id, Utc::now()).await, Settled::Wait(_)), "a pessoa ainda pode corrigir");
        let later = Utc::now() + chrono::Duration::seconds(CORRECT_WINDOW_SECS + 5);
        let Settled::Done(done) = dify.settle(id, later).await else { panic!("devia gravar o resultado") };
        let result = done.action.unwrap().result.unwrap();
        assert!(!result.done && result.text.contains("Não importado"));
        assert!(server.state.imports.lock().unwrap().is_empty());
        assert!(dify.manager.pending_actions_due(KIND).unwrap().is_empty());
    }

    #[tokio::test]
    async fn dify_arquivo_trocado_ou_sem_console_nao_importa() {
        let (server, dify, data, author) = setup().await;
        let proposal = dify.propose(author.id, DSL, None).await.unwrap();
        let id = dify.manager.pending_find(&proposal.pending.to_string()).unwrap().id;
        let file = data.path().join("dify/proposals").join(file_name("Resumo Diário", &proposal.summary.sha256));
        std::fs::write(&file, DSL.replace("gpt-4o", "outro")).unwrap();
        dify.manager.pending_answer(id, &answer("A")).unwrap();
        let Settled::Done(done) = dify.settle(id, Utc::now()).await else { panic!() };
        let result = done.action.unwrap().result.unwrap();
        assert!(!result.done && result.text.contains("mudou"), "{}", result.text);
        assert!(server.state.imports.lock().unwrap().is_empty());

        // Sem o login do console, o resultado diz o que falta.
        let (manager, author) = manager_with_task();
        let no_console = fake::dify_on(manager, &fake::config(&server.url), fake::secrets(), Some(data.path().join("outro")));
        let proposal = no_console.propose(author.id, DSL, None).await.unwrap();
        let id = no_console.manager.pending_find(&proposal.pending.to_string()).unwrap().id;
        no_console.manager.pending_answer(id, &answer("A")).unwrap();
        let Settled::Done(done) = no_console.settle(id, Utc::now()).await else { panic!() };
        let text = done.action.unwrap().result.unwrap().text;
        assert!(text.contains("login do console"), "{text}");
    }

    #[tokio::test]
    async fn dify_seguidor_importa_quando_a_pessoa_responde() {
        let (server, dify, _data, author) = setup().await;
        let follow = spawn_follow(dify.clone());
        let proposal = dify.propose(author.id, DSL, None).await.unwrap();
        let id = dify.manager.pending_find(&proposal.pending.to_string()).unwrap().id;
        tokio::task::yield_now().await;
        dify.manager.pending_answer(id, &answer("a")).unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            while dify.manager.pending_get(id).unwrap().action.unwrap().result.is_none() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("o seguidor não importou");
        assert_eq!(server.state.imports.lock().unwrap().len(), 1);
        let filter = PendingFilter::default();
        assert_eq!(dify.manager.pending_list(&filter).unwrap().len(), 1);
        follow.abort();
    }
}
