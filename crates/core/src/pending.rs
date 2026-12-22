//! Pendências: decisões duráveis que um agent pede à pessoa, fora do turno (a tela «Decisões» do app).
//!
//! Diferente de `Autonomy::Ask` e da pergunta no fim do turno, que acontecem com a tarefa ao vivo, a pendência
//! fica guardada: a tarefa segue ou termina, e a resposta volta a ela depois, como mensagem
//! (`manager/pending.rs`). Regras:
//!
//! - **Corta e avisa, não recusa.** Texto longo é cortado, opção a mais fica de fora e a falta de recomendação
//!   vira aviso em [`Pending::warnings`], com o que fazer. Só recusam o título ou o contexto vazios, o pedido
//!   acima de [`MAX_REQUEST_BYTES`] e os limites contra enchente ([`MAX_OPEN_PER_TASK`] abertas por tarefa e
//!   [`MAX_CREATED_PER_HOUR`] criações por hora no projeto), sempre com a frase do que fazer.
//! - **Texto do agent é dado.** Sai daqui sem caracteres de controle, marcas de direção e invisíveis, e com no
//!   máximo uma linha em branco seguida; o app o mostra como texto puro. Os avisos são frases fixas: do agent
//!   só entra o nome do campo ou a letra da opção.
//! - **A recomendação é esperada, mas não obrigatória:** exatamente uma opção marcada na pergunta (ou o motivo
//!   no desenho). Sem ela, a pendência nasce «sem recomendação» e o aviso manda usar `pending_recommend`.
//! - **Vencida é calculada na leitura** ([`Pending::settle`]): aberta e parada há [`STALE_DAYS`] dias, ou com
//!   `due_at` no passado. O banco guarda só aberta, respondida ou cancelada.
//! - As letras A–H são do daemon, pela posição da opção; o agent não as escolhe.
//! - **Uma ação do daemon** ([`PendingAction`]) pode vir presa à pendência, posta só pelo daemon: a resposta com a
//!   letra dela dispara o trabalho (importar no Dify), e o resultado fica gravado nela, uma vez.

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Maior título, em caracteres.
pub const MAX_TITLE: usize = 120;
/// Maior contexto, em caracteres.
pub const MAX_CONTEXT: usize = 4_000;
/// Mais opções que uma pendência leva (A–H).
pub const MAX_OPTIONS: usize = 8;
/// Maior rótulo de opção.
pub const MAX_OPTION_LABEL: usize = 120;
/// Maior detalhe de opção.
pub const MAX_OPTION_DETAIL: usize = 600;
/// Maior motivo da recomendação.
pub const MAX_REASON: usize = 200;
/// Mais imagens anexadas.
pub const MAX_ATTACHMENTS: usize = 8;
/// Maior legenda de anexo.
pub const MAX_CAPTION: usize = 120;
/// Maior imagem anexada.
pub const MAX_ATTACHMENT_BYTES: u64 = 5 << 20;
/// Soma das imagens de uma pendência.
pub const MAX_ATTACHMENTS_TOTAL: u64 = 20 << 20;
/// Maior chave de grupo (`[a-z0-9-]`).
pub const MAX_GROUP_KEY: usize = 64;
/// Maior título de grupo.
pub const MAX_GROUP_TITLE: usize = 80;
/// Maior chave de deduplicação.
pub const MAX_DEDUPE_KEY: usize = 120;
/// Maior texto livre da resposta da pessoa.
pub const MAX_ANSWER_TEXT: usize = 4_000;
/// Maior pedido de criação, serializado.
pub const MAX_REQUEST_BYTES: usize = 256 << 10;
/// Pendências abertas (ou vencidas) por tarefa.
pub const MAX_OPEN_PER_TASK: usize = 20;
/// Criações por hora no mesmo projeto.
pub const MAX_CREATED_PER_HOUR: usize = 30;
/// Dias parada (sem resposta e sem `due_at`) até vencer.
pub const STALE_DAYS: i64 = 3;
/// Dias que uma pendência fechada fica guardada.
pub const KEEP_CLOSED_DAYS: i64 = 90;
/// Segundos em que a pessoa ainda pode corrigir a resposta.
pub const CORRECT_WINDOW_SECS: i64 = 120;

/// O que a pendência pede.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum PendingKind {
    /// Uma pergunta com opções (e, se aceita, «Outra» em texto livre).
    #[default]
    Question,
    /// Um desenho para aprovar ou pedir ajuste, com as imagens anexadas.
    Design,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum PendingState {
    Open,
    Answered,
    Cancelled,
    /// Aberta e vencida; só existe na leitura ([`Pending::settle`]).
    Expired,
}

impl PendingState {
    /// Aberta ou vencida: ainda espera a pessoa.
    pub fn is_waiting(self) -> bool {
        matches!(self, PendingState::Open | PendingState::Expired)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            PendingState::Open => "open",
            PendingState::Answered => "answered",
            PendingState::Cancelled => "cancelled",
            PendingState::Expired => "expired",
        }
    }
}

impl PendingKind {
    pub fn as_str(self) -> &'static str {
        match self {
            PendingKind::Question => "question",
            PendingKind::Design => "design",
        }
    }
}

/// Uma opção; a letra é a posição (A é a primeira).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingOption {
    pub label: String,
    /// O efeito da opção, para a pessoa decidir.
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub recommended: bool,
}

/// A cópia de uma imagem anexada, guardada pelo daemon como `<n>.png` na pasta da pendência.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingAttachment {
    /// O caminho de origem, como o agent mandou: só informa a pessoa, nunca é aberto de novo.
    pub source: String,
    #[serde(default)]
    pub caption: Option<String>,
    /// SHA-256 da cópia, em hexadecimal.
    pub sha256: String,
    pub bytes: u64,
}

/// O rótulo que junta várias pendências do mesmo assunto, para a pessoa responder em série.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingGroup {
    /// `[a-z0-9-]`, até [`MAX_GROUP_KEY`].
    pub key: String,
    /// Vale o título da primeira pendência do grupo.
    pub title: String,
    /// A posição na série; empate se resolve pelo número (`seq`).
    #[serde(default)]
    pub order: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum PendingAnswerForm {
    /// Uma das opções, pela letra.
    Option,
    /// «Outra», em texto livre.
    Other,
    /// Pedido de ajuste num desenho, com o comentário.
    Adjust,
}

/// A resposta da pessoa.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingAnswer {
    pub form: PendingAnswerForm,
    /// A letra, na forma `option`.
    #[serde(default)]
    pub option: Option<String>,
    /// O texto livre de `other` e `adjust`, ou o comentário que acompanha a opção.
    #[serde(default)]
    pub text: Option<String>,
    /// Por onde a pessoa respondeu (`app`).
    pub by: String,
    pub at: DateTime<Utc>,
    /// Imagens e arquivos que vieram com a resposta, na pasta de anexos da tarefa (ou da execução, na confirmação de
    /// um workflow): seguem com a mensagem à tarefa ou com o passo refeito.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub attachments: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum PendingActor {
    /// A tarefa que criou.
    Agent,
    /// A pessoa, pelo app.
    User,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingCancel {
    pub by: PendingActor,
    #[serde(default)]
    pub reason: Option<String>,
    pub at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum PendingDeliveryOutcome {
    /// Abriu um turno na tarefa com a resposta.
    Sent,
    /// A tarefa estava rodando: a resposta entrou na fila da conversa.
    Queued,
    /// Não deu para levar à tarefa (apagada, sem sessão, worktree encerrada...); o motivo vai junto.
    Failed,
}

/// Como a resposta chegou à tarefa que perguntou.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingDelivery {
    pub outcome: PendingDeliveryOutcome,
    #[serde(default)]
    pub reason: Option<String>,
    pub at: DateTime<Utc>,
}

/// Uma ação do daemon presa à pendência: o que ele faz quando a pessoa escolhe a opção [`PendingAction::on`] (por
/// exemplo, importar um app no Dify). Nasce só pelo daemon ([`crate::Manager::pending_create_with_action`]); o agent
/// não a escolhe, e a resposta da pessoa é que a dispara.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingAction {
    /// O tipo, que diz quem a executa (`dify_import`).
    pub kind: String,
    /// O que o executor precisa para achar o trabalho (o arquivo da proposta...); nunca um segredo.
    pub reference: String,
    /// A letra que dispara a ação; qualquer outra resposta, ou o cancelamento, não faz nada.
    pub on: String,
    /// O que aconteceu, gravado uma vez pelo executor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<PendingActionResult>,
}

/// O resultado de uma [`PendingAction`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingActionResult {
    /// A ação foi feita (`false`: falhou ou não era para fazer, com o motivo em `text`).
    pub done: bool,
    pub text: String,
    pub at: DateTime<Utc>,
}

/// Uma decisão pedida à pessoa.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct Pending {
    /// O número mostrado como `#12`, crescente; vem da coluna do banco.
    #[serde(default)]
    pub seq: i64,
    pub id: Uuid,
    /// O projeto da pasta da tarefa que criou (`None`: fora de projetos).
    #[serde(default)]
    pub project_id: Option<Uuid>,
    /// A tarefa que criou, provada pelo token dela.
    pub task_id: Uuid,
    pub kind: PendingKind,
    pub state: PendingState,
    pub title: String,
    pub context: String,
    #[serde(default)]
    pub options: Vec<PendingOption>,
    #[serde(default)]
    pub recommendation_reason: Option<String>,
    /// A pergunta aceita «Outra» em texto livre.
    #[serde(default)]
    pub allow_other: bool,
    #[serde(default)]
    pub attachments: Vec<PendingAttachment>,
    /// Prazo do agent; passado, a pendência vence.
    #[serde(default)]
    pub due_at: Option<DateTime<Utc>>,
    /// Idempotência: com a mesma chave aberta no projeto, criar devolve a existente.
    #[serde(default)]
    pub dedupe_key: Option<String>,
    /// O número da rodada anterior (já fechada) que esta substitui.
    #[serde(default)]
    pub replaces: Option<i64>,
    #[serde(default)]
    pub group: Option<PendingGroup>,
    #[serde(default)]
    pub answer: Option<PendingAnswer>,
    /// Calculado pelo daemon ao gravar a resposta, nunca aceito do cliente.
    #[serde(default)]
    pub followed_recommendation: Option<bool>,
    /// As respostas anteriores, quando a pessoa corrige.
    #[serde(default)]
    pub answer_history: Vec<PendingAnswer>,
    /// O que a criação cortou, deixou de fora ou acha que falta, cada um com o que fazer.
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default)]
    pub cancelled: Option<PendingCancel>,
    #[serde(default)]
    pub delivery: Option<PendingDelivery>,
    /// A primeira vez que a tarefa leu a resposta (`pending_status`).
    #[serde(default)]
    pub read_at: Option<DateTime<Utc>>,
    /// O que o daemon faz quando a pessoa responde (importar um app no Dify...). Só o daemon põe, nunca o agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<PendingAction>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// O que a tela mostra no contador e no cartão «Precisa de você».
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingCount {
    /// Abertas, contando as vencidas.
    pub open: u32,
    pub expired: u32,
    pub questions: u32,
    pub designs: u32,
}

/// Filtros da listagem (`GET /api/pending`).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct PendingFilter {
    #[serde(default)]
    pub state: Option<PendingState>,
    #[serde(default)]
    pub kind: Option<PendingKind>,
    #[serde(default)]
    pub project: Option<Uuid>,
    #[serde(default)]
    pub task: Option<Uuid>,
    #[serde(default)]
    pub group: Option<String>,
    /// Até quantas; padrão [`DEFAULT_LIST`], no máximo [`MAX_LIST`].
    #[serde(default)]
    pub limit: Option<usize>,
}

/// A pendência citada num aviso do barramento: só os números, o cliente relê.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingRef {
    pub id: Uuid,
    pub seq: i64,
    pub task_id: Uuid,
}

impl From<&Pending> for PendingRef {
    fn from(p: &Pending) -> Self {
        PendingRef { id: p.id, seq: p.seq, task_id: p.task_id }
    }
}

/// A resposta como a pessoa manda (`POST /api/pending/{id}/answer` e `/correct`). Quem responde e se seguiu a
/// recomendação o daemon calcula.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingAnswerInput {
    pub form: PendingAnswerForm,
    #[serde(default)]
    pub option: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    /// Nomes de `POST /api/attachments` (colar, arrastar, clipe); só na primeira resposta.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub attachments: Vec<String>,
}

/// Um item de «Seguir todas as recomendações»: a letra que a tela mostrou, para o daemon conferir.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingFollowItem {
    pub id: Uuid,
    pub option: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum PendingFollowOutcome {
    Answered,
    /// Já estava respondida ou cancelada.
    AlreadyClosed,
    /// Não tem opção recomendada (ou é um desenho).
    NoRecommendation,
    /// A letra mandada não é mais a recomendada: nada foi gravado.
    RecommendationChanged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct PendingFollowResult {
    pub id: Uuid,
    pub outcome: PendingFollowOutcome,
}

/// Mais itens num «Seguir todas as recomendações».
pub const MAX_FOLLOW: usize = 50;

pub const DEFAULT_LIST: usize = 200;
pub const MAX_LIST: usize = 500;

/// Uma opção como o agent manda.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingOptionInput {
    pub label: String,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub recommended: bool,
}

/// Um anexo como o agent manda: o caminho de um PNG na pasta da tarefa.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingAttachmentInput {
    pub path: String,
    #[serde(default)]
    pub caption: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingGroupInput {
    pub key: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub order: Option<i64>,
}

/// O pedido de criação, como chega do agent (`pending_create`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingInput {
    #[serde(default)]
    pub kind: PendingKind,
    pub title: String,
    pub context: String,
    #[serde(default)]
    pub options: Vec<PendingOptionInput>,
    #[serde(default)]
    pub recommendation_reason: Option<String>,
    /// Padrão: sim na pergunta; o desenho nunca aceita (tem o ajuste).
    #[serde(default)]
    pub allow_other: Option<bool>,
    #[serde(default)]
    pub attachments: Vec<PendingAttachmentInput>,
    #[serde(default)]
    pub due_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub dedupe_key: Option<String>,
    #[serde(default)]
    pub replaces: Option<i64>,
    #[serde(default)]
    pub group: Option<PendingGroupInput>,
}

/// A letra da opção na posição `index` (A é 0).
pub fn letter(index: usize) -> String {
    char::from(b'A' + index.min(25) as u8).to_string()
}

/// A posição da opção pela letra (`a` ou `A`).
pub fn option_index(letter: &str) -> Option<usize> {
    let mut chars = letter.trim().chars();
    let ch = chars.next()?.to_ascii_uppercase();
    (chars.next().is_none() && ch.is_ascii_uppercase()).then(|| (ch as u8 - b'A') as usize)
}

/// Caracteres que não aparecem e mudam a leitura: marcas de direção, largura zero e afins.
fn invisible(ch: char) -> bool {
    matches!(ch, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}' | '\u{00AD}')
}

/// Limpa um texto do agent: sem controle e invisíveis, quebras só com `multiline` (no máximo uma linha em
/// branco seguida), sem espaço nas pontas e com até `max` caracteres. Devolve o texto e se foi cortado.
pub fn clean_text(text: &str, max: usize, multiline: bool) -> (String, bool) {
    let mut out = String::with_capacity(text.len().min(max * 4));
    let mut newlines = 0;
    for ch in text.chars() {
        if ch == '\n' && multiline {
            newlines += 1;
            if newlines <= 2 {
                out.push('\n');
            }
            continue;
        }
        if ch == '\n' || ch == '\t' {
            out.push(' ');
        } else if ch.is_control() || invisible(ch) {
            continue;
        } else {
            out.push(ch);
        }
        if !ch.is_whitespace() {
            newlines = 0;
        }
    }
    let trimmed = out.trim();
    if trimmed.chars().count() <= max {
        return (trimmed.to_owned(), false);
    }
    let mut cut: String = trimmed.chars().take(max.saturating_sub(1)).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    (cut, true)
}

/// Texto opcional limpo: vazio vira `None`.
fn clean_optional(text: Option<&str>, max: usize, multiline: bool) -> (Option<String>, bool) {
    let (text, cut) = clean_text(text.unwrap_or_default(), max, multiline);
    ((!text.is_empty()).then_some(text), cut)
}

/// A chave de grupo no formato `[a-z0-9-]`: minúsculas, o resto vira hífen, sem hífen repetido nem nas pontas.
pub fn normalize_group_key(key: &str) -> String {
    let mut out = String::new();
    for ch in key.trim().chars().flat_map(char::to_lowercase) {
        let ch = if ch.is_ascii_lowercase() || ch.is_ascii_digit() { ch } else { '-' };
        if ch == '-' && (out.is_empty() || out.ends_with('-')) {
            continue;
        }
        out.push(ch);
    }
    let mut out: String = out.trim_end_matches('-').chars().take(MAX_GROUP_KEY).collect();
    out.truncate(out.trim_end_matches('-').len());
    out
}

/// Aviso de corte de um campo.
fn cut_warning(field: &str, max: usize) -> String {
    format!("`{field}` passou de {max} caracteres e foi cortado; mande o essencial")
}

/// O texto quando falta a recomendação.
pub const NO_RECOMMENDATION: &str =
    "nenhuma opção veio marcada como recomendada: a pendência ficou sem recomendação; use `pending_recommend` com a letra e o motivo";
/// O texto quando vem mais de uma recomendada.
pub const MANY_RECOMMENDED: &str =
    "mais de uma opção veio marcada como recomendada: a pendência ficou sem recomendação; use `pending_recommend` com uma letra só";
/// O texto quando falta o motivo da recomendação.
pub const NO_REASON: &str = "falta o motivo da recomendação: use `pending_recommend` com uma frase sobre por que";

/// O tamanho do pedido, como o agent mandou, serializado.
pub fn request_size(input: &PendingInput) -> usize {
    serde_json::to_vec(input).map_or(usize::MAX, |b| b.len())
}

/// Monta a pendência a partir do pedido do agent: limpa, corta e avisa ([`Pending::warnings`]). Recusa só o
/// título ou o contexto vazios e o pedido grande demais, com a frase do que fazer. Os anexos, o grupo
/// gravado e a rodada anterior ficam com o `Manager`, que conhece a pasta da tarefa e o banco.
pub fn build(input: &PendingInput, task_id: Uuid, project_id: Option<Uuid>, now: DateTime<Utc>) -> Result<Pending, String> {
    if request_size(input) > MAX_REQUEST_BYTES {
        return Err(format!("o pedido passa de {} KiB: resuma o contexto e as opções", MAX_REQUEST_BYTES >> 10));
    }
    let mut warnings = Vec::new();
    let (title, cut) = clean_text(&input.title, MAX_TITLE, false);
    if title.is_empty() {
        return Err("o título está vazio: diga em uma linha o que a pessoa decide".into());
    }
    if cut {
        warnings.push(cut_warning("title", MAX_TITLE));
    }
    let (context, cut) = clean_text(&input.context, MAX_CONTEXT, true);
    if context.is_empty() {
        return Err("o contexto está vazio: explique o que muda e por que a pessoa decide".into());
    }
    if cut {
        warnings.push(cut_warning("context", MAX_CONTEXT));
    }

    let mut options = Vec::new();
    let mut empty = 0;
    for option in &input.options {
        let (label, label_cut) = clean_text(&option.label, MAX_OPTION_LABEL, false);
        if label.is_empty() {
            empty += 1;
            continue;
        }
        if options.len() == MAX_OPTIONS {
            warnings.push(format!("havia mais de {MAX_OPTIONS} opções: só as {MAX_OPTIONS} primeiras entraram"));
            break;
        }
        let at = letter(options.len());
        if label_cut {
            warnings.push(format!("o rótulo da opção {at} passou de {MAX_OPTION_LABEL} caracteres e foi cortado"));
        }
        let (detail, detail_cut) = clean_optional(option.detail.as_deref(), MAX_OPTION_DETAIL, true);
        if detail_cut {
            warnings.push(format!("o detalhe da opção {at} passou de {MAX_OPTION_DETAIL} caracteres e foi cortado"));
        }
        options.push(PendingOption { label, detail, recommended: option.recommended });
    }
    if empty > 0 {
        warnings.push("opção sem rótulo ficou de fora".into());
    }

    let (reason, cut) = clean_optional(input.recommendation_reason.as_deref(), MAX_REASON, false);
    if cut {
        warnings.push(cut_warning("recommendation_reason", MAX_REASON));
    }
    let allow_other = match input.kind {
        PendingKind::Question => input.allow_other.unwrap_or(true),
        PendingKind::Design => false,
    };
    match input.kind {
        PendingKind::Question => {
            if options.is_empty() && !allow_other {
                return Err("a pergunta não tem opções nem aceita «Outra»: mande as opções (de 2 a 8)".into());
            }
            if options.is_empty() {
                warnings.push("a pergunta veio sem opções: a pessoa só responde em texto livre".into());
            }
        }
        // O desenho sem opções ganha «Aprovar», a recomendada quando há motivo; pedir ajuste é a forma `adjust`.
        PendingKind::Design if options.is_empty() => {
            options = vec![PendingOption { label: "Aprovar".into(), detail: None, recommended: reason.is_some() }];
        }
        PendingKind::Design => {}
    }
    match options.iter().filter(|o| o.recommended).count() {
        0 if !options.is_empty() => warnings.push(NO_RECOMMENDATION.into()),
        0 | 1 => {}
        _ => {
            warnings.push(MANY_RECOMMENDED.into());
            options.iter_mut().for_each(|o| o.recommended = false);
        }
    }
    if reason.is_none() && options.iter().any(|o| o.recommended) {
        warnings.push(NO_REASON.into());
    }
    if input.kind == PendingKind::Design && reason.is_none() {
        warnings.push(NO_REASON.into());
    }

    let due_at = match input.due_at {
        Some(due) if due <= now => {
            warnings.push("o prazo (`due_at`) já passou e foi ignorado".into());
            None
        }
        due => due,
    };
    let (dedupe_key, cut) = clean_optional(input.dedupe_key.as_deref(), MAX_DEDUPE_KEY, false);
    if cut {
        warnings.push(cut_warning("dedupe_key", MAX_DEDUPE_KEY));
    }
    let group = match &input.group {
        None => None,
        Some(group) => {
            let key = normalize_group_key(&group.key);
            if key.is_empty() {
                warnings.push("a chave do grupo ficou vazia depois de normalizada: a pendência ficou solta".into());
                None
            } else {
                if key != group.key {
                    warnings.push(format!("a chave do grupo foi normalizada para `{key}`"));
                }
                let (title, cut) = clean_text(group.title.as_deref().unwrap_or_default(), MAX_GROUP_TITLE, false);
                if cut {
                    warnings.push(cut_warning("group.title", MAX_GROUP_TITLE));
                }
                Some(PendingGroup { title: if title.is_empty() { key.clone() } else { title }, key, order: group.order.unwrap_or(0) })
            }
        }
    };

    Ok(Pending {
        seq: 0,
        id: Uuid::new_v4(),
        project_id,
        task_id,
        kind: input.kind,
        state: PendingState::Open,
        title,
        context,
        options,
        recommendation_reason: reason,
        allow_other,
        attachments: Vec::new(),
        due_at,
        dedupe_key,
        replaces: input.replaces,
        group,
        answer: None,
        followed_recommendation: None,
        answer_history: Vec::new(),
        warnings,
        cancelled: None,
        delivery: None,
        read_at: None,
        action: None,
        created_at: now,
        updated_at: now,
    })
}

impl Pending {
    /// Marca como vencida a aberta parada há [`STALE_DAYS`] dias (sem `due_at`) ou com o prazo vencido.
    pub fn settle(mut self, now: DateTime<Utc>) -> Self {
        if self.state == PendingState::Open && self.is_overdue(now) {
            self.state = PendingState::Expired;
        }
        self
    }

    fn is_overdue(&self, now: DateTime<Utc>) -> bool {
        match self.due_at {
            Some(due) => due <= now,
            None => self.updated_at + Duration::days(STALE_DAYS) <= now,
        }
    }

    /// A opção recomendada e a letra dela, se há exatamente uma.
    pub fn recommended(&self) -> Option<(String, &PendingOption)> {
        let mut marked = self.options.iter().enumerate().filter(|(_, o)| o.recommended);
        let (index, option) = marked.next()?;
        marked.next().is_none().then(|| (letter(index), option))
    }

    /// Tem recomendação: a opção marcada (na pergunta) ou o motivo (no desenho).
    pub fn has_recommendation(&self) -> bool {
        match self.kind {
            PendingKind::Question => self.recommended().is_some(),
            PendingKind::Design => self.recommendation_reason.is_some(),
        }
    }

    /// A opção pela letra.
    pub fn option(&self, letter: &str) -> Option<&PendingOption> {
        self.options.get(option_index(letter)?)
    }

    /// Quando fechou (respondida ou cancelada).
    pub fn closed_at(&self) -> Option<DateTime<Utc>> {
        match self.state {
            PendingState::Answered => self.answer.as_ref().map(|a| a.at),
            PendingState::Cancelled => self.cancelled.as_ref().map(|c| c.at),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> PendingInput {
        PendingInput {
            title: "Qual banco usar?".into(),
            context: "O cache precisa de um lugar para morar.".into(),
            options: vec![
                PendingOptionInput { label: "SQLite".into(), detail: Some("Sem servidor.".into()), recommended: true },
                PendingOptionInput { label: "Postgres".into(), detail: None, recommended: false },
            ],
            recommendation_reason: Some("Já é o banco do daemon.".into()),
            ..Default::default()
        }
    }

    fn build_ok(input: &PendingInput) -> Pending {
        build(input, Uuid::new_v4(), None, Utc::now()).unwrap()
    }

    #[test]
    fn pedido_completo_nasce_aberto_sem_aviso_e_com_a_recomendacao() {
        let p = build_ok(&input());
        assert_eq!(p.state, PendingState::Open);
        assert!(p.warnings.is_empty(), "{:?}", p.warnings);
        assert!(p.allow_other);
        let (letter, option) = p.recommended().unwrap();
        assert_eq!((letter.as_str(), option.label.as_str()), ("A", "SQLite"));
        assert!(p.has_recommendation());
    }

    #[test]
    fn texto_longo_corta_e_avisa_sem_recusar() {
        let mut long = input();
        long.title = "t".repeat(300);
        long.context = "c".repeat(5_000);
        long.options[1].label = "o".repeat(200);
        let p = build_ok(&long);
        assert_eq!(p.title.chars().count(), MAX_TITLE);
        assert!(p.title.ends_with('…'));
        assert_eq!(p.context.chars().count(), MAX_CONTEXT);
        assert_eq!(p.options[1].label.chars().count(), MAX_OPTION_LABEL);
        assert_eq!(p.warnings.len(), 3, "{:?}", p.warnings);
        assert!(p.warnings.iter().any(|w| w.contains("opção B")));
    }

    #[test]
    fn opcoes_a_mais_ficam_de_fora_com_aviso() {
        let mut many = input();
        many.options = (0..10).map(|i| PendingOptionInput { label: format!("op {i}"), ..Default::default() }).collect();
        many.options[0].recommended = true;
        let p = build_ok(&many);
        assert_eq!(p.options.len(), MAX_OPTIONS);
        assert!(p.warnings.iter().any(|w| w.contains("só as 8 primeiras")));
    }

    #[test]
    fn falta_de_recomendacao_vira_aviso() {
        let mut none = input();
        none.options[0].recommended = false;
        none.recommendation_reason = None;
        let p = build_ok(&none);
        assert!(!p.has_recommendation());
        assert_eq!(p.warnings, [NO_RECOMMENDATION]);

        let mut two = input();
        two.options[1].recommended = true;
        let p = build_ok(&two);
        assert!(!p.has_recommendation());
        assert!(p.options.iter().all(|o| !o.recommended));
        assert_eq!(p.warnings, [MANY_RECOMMENDED]);

        let mut no_reason = input();
        no_reason.recommendation_reason = Some("  ".into());
        let p = build_ok(&no_reason);
        assert!(p.has_recommendation());
        assert_eq!(p.warnings, [NO_REASON]);
    }

    #[test]
    fn recusa_titulo_contexto_vazios_e_pedido_grande() {
        let mut empty = input();
        empty.title = " \u{200B} ".into();
        assert!(build(&empty, Uuid::new_v4(), None, Utc::now()).unwrap_err().contains("título"));
        let mut empty = input();
        empty.context = "\n\n".into();
        assert!(build(&empty, Uuid::new_v4(), None, Utc::now()).unwrap_err().contains("contexto"));
        let mut big = input();
        big.context = "x".repeat(MAX_REQUEST_BYTES + 1);
        assert!(build(&big, Uuid::new_v4(), None, Utc::now()).unwrap_err().contains("256 KiB"));
    }

    #[test]
    fn texto_sai_sem_controle_nem_marcas_de_direcao() {
        let (text, cut) = clean_text("a\u{202E}b\u{0007}c\n\n\n\nd\u{FEFF}", 100, true);
        assert_eq!((text.as_str(), cut), ("abc\n\nd", false));
        assert_eq!(clean_text("um\ndois", 100, false).0, "um dois");
    }

    #[test]
    fn desenho_ganha_aprovar_e_nunca_aceita_outra() {
        let design = PendingInput {
            kind: PendingKind::Design,
            options: Vec::new(),
            allow_other: Some(true),
            ..input()
        };
        let p = build_ok(&design);
        assert_eq!(p.options.len(), 1);
        assert!(p.options[0].recommended && !p.allow_other);
        assert!(p.has_recommendation());
    }

    #[test]
    fn chave_do_grupo_normalizada_com_aviso() {
        assert_eq!(normalize_group_key("  DeepSeek Harness!! "), "deepseek-harness");
        let grouped = PendingInput {
            group: Some(PendingGroupInput { key: "Cache Novo".into(), title: None, order: Some(2) }),
            ..input()
        };
        let p = build_ok(&grouped);
        let group = p.group.unwrap();
        assert_eq!((group.key.as_str(), group.title.as_str(), group.order), ("cache-novo", "cache-novo", 2));
        assert!(p.warnings.iter().any(|w| w.contains("normalizada")));
    }

    #[test]
    fn vence_parada_ou_pelo_prazo() {
        let p = build_ok(&input());
        let now = p.updated_at;
        assert_eq!(p.clone().settle(now).state, PendingState::Open);
        assert_eq!(p.clone().settle(now + Duration::days(STALE_DAYS)).state, PendingState::Expired);
        let due = Pending { due_at: Some(now + Duration::hours(1)), ..p };
        assert_eq!(due.clone().settle(now + Duration::days(STALE_DAYS)).state, PendingState::Expired);
        assert_eq!(due.clone().settle(now + Duration::minutes(30)).state, PendingState::Open);
        let answered = Pending { state: PendingState::Answered, ..due };
        assert_eq!(answered.settle(now + Duration::days(30)).state, PendingState::Answered);
    }

    #[test]
    fn letras_vao_de_a_a_h() {
        assert_eq!(letter(0), "A");
        assert_eq!(letter(7), "H");
        assert_eq!(option_index("b"), Some(1));
        assert_eq!(option_index("AB"), None);
        assert_eq!(option_index("1"), None);
    }
}
