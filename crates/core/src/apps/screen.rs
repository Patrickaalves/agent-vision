//! A tela declarativa de um app (`agent-vision/screen@1`, item `screen` do manifesto): o que o app mostra na área
//! «Telas de apps», desenhado pelo app do agent-vision a partir de um vocabulário fechado de componentes.
//!
//! ```yaml
//! schema: agent-vision/screen@1
//! id: painel
//! title: Painel do GitHub
//! summary: O que o app instalou e como usar
//! order: 10
//! data:
//!   repos: [{ nome: api, url: https://github.com/acme/api }]
//! body:
//!   - notice: { tone: info, text: "Versão {{app.version}} instalada." }
//!   - table: { rows: data.repos, columns: [{ title: Repositório, value: "{{row.nome}}" }] }
//!   - link: { label: Abrir o GitHub, url: https://github.com/acme }
//! ```
//!
//! # Regras
//!
//! - **A tela não executa nada.** Nenhum componente roda comando, lê arquivo ou chama a rede: os dados são os
//!   valores escritos no próprio documento (`data`), o registro do app instalado (`app`), os valores de `config`
//!   informados na instalação (`config`) e, numa tabela, a linha (`row`). As ações são fechadas: copiar um texto,
//!   abrir um objeto que o próprio app criou ([`ScreenNode::Open`]) e abrir um link.
//! - **Sem HTML, sem script, sem estilo.** Todo texto é texto puro; o app desenha como nó de texto. Interpolação só
//!   por `{{caminho}}` ([`check_template`]), sem expressão; condição só por `caminho`, `!caminho`, `caminho == 'x'`
//!   e `caminho != 'x'` ([`check_when`]).
//! - **Link só `https://`, sem usuário e senha, para um host que o app declarou em `permissions.network`**
//!   ([`ScreenRules::link`]), com o endereço escrito por inteiro (sem `{{`). O app confere de novo antes de abrir.
//! - **Vocabulário fechado:** componente ou campo desconhecido recusa a tela inteira, com o motivo; a tela nunca
//!   aparece pela metade. Tetos de tamanho, de profundidade e de quantidade de componentes.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::index::{EMPTY_FILE, FILE_TOO_BIG, INVALID_ID, TOO_MANY, finish};
use super::manifest::{AppItem, AppManifest};
use super::valid_item_id;
use crate::workflows::parse::{Fields, Item, Node, Parser, Shape, TreeLimits, describe, join, pos, read_tree};
use crate::workflows::{Diagnostic, Pos, Rule};

/// O `schema` aceito.
pub const SCREEN_SCHEMA: &str = "agent-vision/screen@1";
/// Maior arquivo de tela aceito.
pub const MAX_SCREEN_BYTES: usize = 128 * 1024;
/// Níveis de componentes aninhados (seção dentro de aba dentro de seção...).
pub const MAX_COMPONENT_DEPTH: usize = 6;
/// Componentes numa tela.
pub const MAX_COMPONENTS: usize = 400;
/// Caracteres de um texto da tela.
pub const MAX_TEXT_CHARS: usize = 4000;
/// Linhas que uma tabela mostra por página (o teto do `page_size`).
pub const MAX_PAGE_SIZE: u32 = 100;
/// Telas num app.
pub const MAX_SCREENS: usize = 20;

const SCREEN_LIMITS: TreeLimits = TreeLimits { bytes: MAX_SCREEN_BYTES, depth: 40, nodes: 20_000 };

const UNSUPPORTED_SCHEMA: Rule = Rule::error("unsupported_schema", "Use `schema: agent-vision/screen@1`.");
const UNKNOWN_COMPONENT: Rule = Rule::error(
    "unknown_component",
    "Use um dos componentes aceitos: section, tabs, notice, text, steps, kv, table, copy, link, open, items, config.",
);
const BAD_TEMPLATE: Rule = Rule::error("bad_template", "Use `{{caminho}}` com data, app, config ou row, sem expressão.");
const BAD_WHEN: Rule = Rule::error("bad_when", "Use `caminho`, `!caminho`, `caminho == 'valor'` ou `caminho != 'valor'`.");
const LINK_REFUSED: Rule =
    Rule::error("link_refused", "Use um endereço `https://` cujo host esteja em `permissions.network` do app.");
const UNKNOWN_REF: Rule = Rule::error("unknown_ref", "Aponte para um item do app (`preset/revisor`, `workflow/relatorio`).");
const TOO_LONG: Rule = Rule::error("too_long", "Encurte o texto.");
const TOO_DEEP: Rule = Rule::error("too_deep", "Diminua os níveis de seções e abas.");
const MISSING_FIELD: Rule = Rule::error("missing_field", "Acrescente o campo que falta.");
const UNKNOWN_VALUE: Rule = Rule::error("unknown_value", "Use um dos valores aceitos.");
const BAD_DATA: Rule = Rule::error("bad_data", "Use nomes com letras, dígitos, _ e -, começando por letra.");

const TOP_FIELDS: &[&str] = &["schema", "id", "title", "summary", "order", "data", "body"];
const COMPONENTS: &[&str] = &["section", "tabs", "notice", "text", "steps", "kv", "table", "copy", "link", "open", "items", "config"];
/// Componentes do formato completo de outras ferramentas que esta versão não desenha, com o motivo.
const REFUSED_COMPONENTS: &[(&str, &str)] = &[
    ("html", "HTML cru não é aceito"),
    ("script", "script não é aceito"),
    ("iframe", "página de fora não é aceita"),
    ("image", "imagem não é aceita nesta versão"),
    ("button", "botão que chama ação do app não é aceito; use `copy`, `open` ou `link`"),
    ("input", "campo que grava não é aceito; a tela só mostra"),
    ("save", "campo que grava não é aceito; a tela só mostra"),
    ("switch", "campo que grava não é aceito; a tela só mostra"),
    ("number", "campo que grava não é aceito; a tela só mostra"),
    ("select", "campo que grava não é aceito; a tela só mostra"),
    ("secret", "campo que grava não é aceito; a tela só mostra"),
    ("preview", "comando gerado não é aceito; use `copy`"),
];
const SECTION_FIELDS: &[&str] = &["title", "description", "collapsed", "when", "body"];
const TABS_FIELDS: &[&str] = &["tabs"];
const TAB_FIELDS: &[&str] = &["id", "title", "body"];
const NOTICE_FIELDS: &[&str] = &["tone", "title", "text", "when"];
const TEXT_FIELDS: &[&str] = &["value", "when"];
const STEPS_FIELDS: &[&str] = &["title", "items", "when"];
const STEP_FIELDS: &[&str] = &["text", "copy", "when"];
const KV_FIELDS: &[&str] = &["rows", "when"];
const KV_ROW_FIELDS: &[&str] = &["label", "value", "when"];
const TABLE_FIELDS: &[&str] = &["title", "rows", "columns", "empty", "page_size", "when"];
const COLUMN_FIELDS: &[&str] = &["title", "value"];
const COPY_FIELDS: &[&str] = &["label", "text", "when"];
const LINK_FIELDS: &[&str] = &["label", "url", "when"];
const OPEN_FIELDS: &[&str] = &["label", "item", "when"];
const ITEMS_FIELDS: &[&str] = &["title", "when"];
const CONFIG_FIELDS: &[&str] = &["title", "when"];

const TONES: &[(&str, Tone)] = &[("info", Tone::Info), ("ok", Tone::Ok), ("warn", Tone::Warn), ("error", Tone::Error)];
/// Os tipos de item que `open` abre: os que viram um objeto aqui.
const OPENABLE: &[&str] = &["skill", "preset", "role", "template", "mcp", "workflow"];
/// As raízes de um caminho: `row` só dentro das colunas de uma tabela.
const ROOTS: &[&str] = &["data", "app", "config"];

// ------------------------------------------------------------------------------------------------- tipos

/// O tom de um aviso.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(rename_all = "snake_case")]
pub enum Tone {
    #[default]
    Info,
    Ok,
    Warn,
    Error,
}

/// A tela lida e conferida. O app desenha só isto.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ScreenDoc {
    pub schema: String,
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub summary: Option<String>,
    /// A posição entre as telas do app (menor primeiro).
    #[serde(default)]
    pub order: i64,
    /// Valores escritos no documento (texto, número, verdadeiro/falso, listas e mapas).
    #[serde(default)]
    #[ts(type = "Record<string, unknown>")]
    pub data: serde_json::Map<String, serde_json::Value>,
    pub body: Vec<ScreenNode>,
}

/// Um componente da tela.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScreenNode {
    /// Um grupo com título; pode começar recolhido.
    Section {
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        description: Option<String>,
        #[serde(default)]
        collapsed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
        body: Vec<ScreenNode>,
    },
    Tabs { tabs: Vec<ScreenTab> },
    Notice {
        tone: Tone,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// Um parágrafo de texto puro (quebras de linha são mantidas).
    Text {
        value: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// Uma lista numerada de passos, cada um com um texto para copiar opcional.
    Steps {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        items: Vec<ScreenStep>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// Pares rótulo e valor.
    Kv {
        rows: Vec<KvRow>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// Uma tabela só de leitura sobre uma lista (`rows` é o caminho dela, como `data.repos`).
    Table {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        rows: String,
        columns: Vec<TableColumn>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        empty: Option<String>,
        page_size: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// Um texto pronto para copiar (um comando, um endereço).
    Copy {
        label: String,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// Um link para fora, só para um host que o app declarou.
    Link {
        label: String,
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// Abre o objeto que o app criou (`preset/revisor`).
    Open {
        label: String,
        item: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// O que o app instalou e como cada coisa chegou.
    Items {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
    /// Os valores de `config` informados na instalação.
    Config {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        when: Option<String>,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ScreenTab {
    pub id: String,
    pub title: String,
    pub body: Vec<ScreenNode>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct ScreenStep {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub copy: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub when: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct KvRow {
    pub label: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub when: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "core.ts")]
pub struct TableColumn {
    pub title: String,
    pub value: String,
}

// ------------------------------------------------------------------------------------------------- regras do app

/// O que a tela pode citar: os hosts que o app declarou (para os links) e os itens dele (para o `open`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScreenRules {
    /// Os hosts de `permissions.network`, em minúsculas; `*.exemplo.com` vale para os subdomínios.
    pub hosts: Vec<String>,
    /// `<tipo>/<id>` dos itens que viram um objeto aqui.
    pub items: Vec<String>,
}

impl ScreenRules {
    pub fn from_manifest(m: &AppManifest) -> Self {
        ScreenRules {
            hosts: m.permissions.network.iter().map(|h| h.host.trim().to_ascii_lowercase()).filter(|h| !h.is_empty()).collect(),
            items: m.items.iter().filter(|i| OPENABLE.contains(&i.kind())).map(AppItem::reference).collect(),
        }
    }

    /// Confere um link: `https://`, sem usuário e senha, sem `{{` e com o host declarado. O erro diz o motivo.
    pub fn link(&self, url: &str) -> Result<(), String> {
        link_allowed(url, &self.hosts)
    }
}

/// A regra do link, também usada por quem desenha: `https://` sem credencial, host num dos `hosts` (exato, ou
/// subdomínio de um `*.host`).
pub fn link_allowed(url: &str, hosts: &[String]) -> Result<(), String> {
    if url.contains("{{") {
        return Err("o endereço do link precisa ser escrito por inteiro, sem `{{`".into());
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("o endereço tem espaço ou caractere de controle".into());
    }
    let Some(rest) = url.strip_prefix("https://") else {
        return Err("só endereço `https://`".into());
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.contains('@') {
        return Err("o endereço não pode levar usuário ou senha".into());
    }
    let host = match authority.rsplit_once(':') {
        Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => host,
        _ => authority,
    }
    .to_ascii_lowercase();
    let valid_host = !host.is_empty()
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && !host.starts_with('.')
        && !host.ends_with('.');
    if !valid_host {
        return Err(format!("host inválido `{host}`"));
    }
    let declared = hosts.iter().any(|grant| {
        let grant = grant.split(':').next().unwrap_or_default();
        match grant.strip_prefix("*.") {
            Some(base) => host.ends_with(&format!(".{base}")),
            None => host == grant,
        }
    });
    if declared { Ok(()) } else { Err(format!("o host `{host}` não está em `permissions.network` do app")) }
}

// ------------------------------------------------------------------------------------------------- caminhos e textos

/// Um caminho de dado: `raiz.parte.parte`, com raiz em [`ROOTS`] (e `row` dentro de tabela). Cada parte tem letras,
/// dígitos, `_` e `-`, ou é um índice.
fn check_path(path: &str, row: bool) -> Result<(), String> {
    let mut parts = path.split('.');
    let root = parts.next().unwrap_or_default();
    if !(ROOTS.contains(&root) || (row && root == "row")) {
        let accepted = if row { "data, app, config ou row" } else { "data, app ou config" };
        return Err(format!("o caminho `{path}` precisa começar por {accepted}"));
    }
    for part in parts {
        let ok = !part.is_empty() && part.len() <= 64 && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if !ok {
            return Err(format!("parte inválida no caminho `{path}`"));
        }
    }
    Ok(())
}

/// Confere um texto com `{{caminho}}`: chaves fechadas, só caminho dentro.
pub fn check_template(text: &str, row: bool) -> Result<(), String> {
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else { return Err("`{{` sem o `}}` que fecha".into()) };
        check_path(after[..end].trim(), row)?;
        rest = &after[end + 2..];
    }
    if rest.contains("}}") {
        return Err("`}}` sem o `{{` que abre".into());
    }
    Ok(())
}

/// Confere uma condição: `caminho`, `!caminho`, `caminho == 'x'` ou `caminho != 'x'` (aspas simples ou duplas).
pub fn check_when(text: &str) -> Result<(), String> {
    let text = text.trim();
    for op in ["==", "!="] {
        if let Some((left, right)) = text.split_once(op) {
            check_path(left.trim(), false)?;
            let right = right.trim();
            let quoted = right.len() >= 2
                && ((right.starts_with('\'') && right.ends_with('\'')) || (right.starts_with('"') && right.ends_with('"')));
            if !quoted && !matches!(right, "true" | "false") && right.parse::<f64>().is_err() {
                return Err(format!("o valor `{right}` precisa de aspas"));
            }
            return Ok(());
        }
    }
    check_path(text.strip_prefix('!').unwrap_or(text).trim(), false)
}

// ------------------------------------------------------------------------------------------------- leitura

/// Lê e confere a tela contra as regras do app. `Ok` traz a tela e os avisos; `Err`, todos os problemas.
pub fn parse_screen(src: &str, rules: &ScreenRules) -> Result<(ScreenDoc, Vec<Diagnostic>), Vec<Diagnostic>> {
    if src.len() > MAX_SCREEN_BYTES {
        let message = format!("tela grande demais ({} bytes; o limite é {} KiB)", src.len(), MAX_SCREEN_BYTES >> 10);
        return Err(vec![FILE_TOO_BIG.at(Pos::NONE, "", message)]);
    }
    let src = src.strip_prefix('\u{feff}').unwrap_or(src);
    let root = read_tree(src, SCREEN_LIMITS).map_err(|d| vec![d])?;
    let mut r = Reader { p: Parser::default(), rules, count: 0 };
    let doc = r.doc(&root);
    finish(r.p, doc)
}

struct Reader<'a> {
    p: Parser,
    rules: &'a ScreenRules,
    count: usize,
}

fn shape(accepted: &'static [&'static str]) -> Shape<'static> {
    Shape { accepted, unsupported: &[], foreign: &[], extensions: true }
}

impl Reader<'_> {
    fn doc(&mut self, root: &Item) -> ScreenDoc {
        let mut doc = ScreenDoc::default();
        if matches!(root.value, Node::Null) {
            self.p.err(EMPTY_FILE, Pos::NONE, "", "a tela está vazia");
            return doc;
        }
        let Some(f) = self.p.fields(root, "", &shape(TOP_FIELDS)) else { return doc };
        self.p.require(&f, "", &["schema", "id", "title", "body"]);
        if let Some(v) = f.get("schema")
            && let Some(schema) = self.p.text(v, "schema")
        {
            if schema != SCREEN_SCHEMA {
                self.p.err(UNSUPPORTED_SCHEMA, pos(v), "schema", format!("esquema `{schema}` não suportado (aceito: {SCREEN_SCHEMA})"));
            }
            doc.schema = schema;
        }
        if let Some(v) = f.get("id")
            && let Some(id) = self.p.text(v, "id")
        {
            if !valid_item_id(&id) {
                self.p.err(INVALID_ID, pos(v), "id", format!("id inválido `{id}` (de 1 a 64 minúsculas, dígitos, _ e -)"));
            }
            doc.id = id;
        }
        doc.title = self.plain(&f, "", "title").unwrap_or_default();
        doc.summary = self.plain(&f, "", "summary");
        if let Some(v) = f.get("order") {
            doc.order = self.p.integer(v, "order").unwrap_or_default();
        }
        if let Some(v) = f.get("data") {
            match &v.value {
                Node::Map(entries) => {
                    for (key, value) in entries {
                        let at = join("data", &key.value);
                        if !data_key(&key.value) {
                            self.p.err(BAD_DATA, pos(value), &at, format!("nome de dado inválido `{}`", key.value));
                            continue;
                        }
                        if let Some(json) = self.value(value, &at) {
                            doc.data.insert(key.value.clone(), json);
                        }
                    }
                }
                other => self.p.err(crate::apps::manifest::NOT_A_MAP, pos(v), "data", format!("precisa ser um mapa, e é {}", describe(other))),
            }
        }
        if let Some(v) = f.get("body") {
            doc.body = self.body(v, "body", 1);
        }
        doc
    }

    /// Um valor estático de `data`, como JSON. Texto longo demais é recusado; chave de mapa segue a regra dos nomes.
    fn value(&mut self, item: &Item, path: &str) -> Option<serde_json::Value> {
        use serde_json::Value;
        Some(match &item.value {
            Node::Null => Value::Null,
            Node::Bool(b) => Value::Bool(*b),
            Node::Int(n) => Value::from(*n),
            Node::Float(x) => serde_json::Number::from_f64(*x).map_or(Value::Null, Value::Number),
            Node::Text(s) => {
                if s.chars().count() > MAX_TEXT_CHARS {
                    self.p.err(TOO_LONG, pos(item), path, format!("texto com mais de {MAX_TEXT_CHARS} caracteres"));
                    return None;
                }
                Value::String(s.clone())
            }
            Node::List(items) => {
                let mut out = Vec::with_capacity(items.len());
                for (i, it) in items.iter().enumerate() {
                    out.push(self.value(it, &format!("{path}[{i}]"))?);
                }
                Value::Array(out)
            }
            Node::Map(entries) => {
                let mut out = serde_json::Map::new();
                for (key, value) in entries {
                    let at = join(path, &key.value);
                    if !data_key(&key.value) {
                        self.p.err(BAD_DATA, pos(value), &at, format!("nome de dado inválido `{}`", key.value));
                        return None;
                    }
                    out.insert(key.value.clone(), self.value(value, &at)?);
                }
                Value::Object(out)
            }
        })
    }

    fn body(&mut self, item: &Item, path: &str, depth: usize) -> Vec<ScreenNode> {
        if depth > MAX_COMPONENT_DEPTH {
            self.p.err(TOO_DEEP, pos(item), path, format!("mais de {MAX_COMPONENT_DEPTH} níveis de componentes"));
            return Vec::new();
        }
        let Node::List(items) = &item.value else {
            self.p.list(item, path, |_, _, _| None::<()>);
            return Vec::new();
        };
        let mut out = Vec::with_capacity(items.len());
        for (i, it) in items.iter().enumerate() {
            if let Some(node) = self.node(it, &format!("{path}[{i}]"), depth) {
                out.push(node);
            }
        }
        out
    }

    fn node(&mut self, item: &Item, path: &str, depth: usize) -> Option<ScreenNode> {
        self.count += 1;
        if self.count > MAX_COMPONENTS {
            if self.count == MAX_COMPONENTS + 1 {
                self.p.err(TOO_MANY, pos(item), path, format!("componentes demais (o limite é {MAX_COMPONENTS})"));
            }
            return None;
        }
        let Node::Map(entries) = &item.value else {
            self.p.err(UNKNOWN_COMPONENT, pos(item), path, format!("o componente precisa ser `nome: {{...}}`, e é {}", describe(&item.value)));
            return None;
        };
        let [(key, value)] = entries.as_slice() else {
            self.p.err(UNKNOWN_COMPONENT, pos(item), path, "cada componente é um mapa com uma chave só (o nome do componente)");
            return None;
        };
        let kind = key.value.as_str();
        let at = join(path, kind);
        if let Some((_, why)) = REFUSED_COMPONENTS.iter().find(|(name, _)| *name == kind) {
            self.p.err(UNKNOWN_COMPONENT, pos(item), &at, format!("componente `{kind}` recusado: {why}"));
            return None;
        }
        if !COMPONENTS.contains(&kind) {
            self.p.err(UNKNOWN_COMPONENT, pos(item), &at, format!("componente desconhecido `{kind}`"));
            return None;
        }
        let accepted = match kind {
            "section" => SECTION_FIELDS,
            "tabs" => TABS_FIELDS,
            "notice" => NOTICE_FIELDS,
            "text" => TEXT_FIELDS,
            "steps" => STEPS_FIELDS,
            "kv" => KV_FIELDS,
            "table" => TABLE_FIELDS,
            "copy" => COPY_FIELDS,
            "link" => LINK_FIELDS,
            "open" => OPEN_FIELDS,
            "items" => ITEMS_FIELDS,
            _ => CONFIG_FIELDS,
        };
        // `items: {}` e `config: {}` podem vir vazios (`items:` sem nada).
        if matches!(value.value, Node::Null) && matches!(kind, "items" | "config") {
            return Some(if kind == "items" { ScreenNode::Items { title: None, when: None } } else { ScreenNode::Config { title: None, when: None } });
        }
        let f = self.p.fields(value, &at, &shape(accepted))?;
        let when = self.when(&f, &at);
        Some(match kind {
            "section" => {
                self.p.require(&f, &at, &["title", "body"]);
                ScreenNode::Section {
                    title: self.template(&f, &at, "title", false).unwrap_or_default(),
                    description: self.template(&f, &at, "description", false),
                    collapsed: f.get("collapsed").and_then(|v| self.p.boolean(v, &join(&at, "collapsed"))).unwrap_or_default(),
                    when,
                    body: f.get("body").map(|v| self.body(v, &join(&at, "body"), depth + 1)).unwrap_or_default(),
                }
            }
            "tabs" => {
                self.p.require(&f, &at, &["tabs"]);
                let mut ids = HashSet::new();
                let tabs = f
                    .get("tabs")
                    .map(|v| {
                        let list_at = join(&at, "tabs");
                        let Node::List(items) = &v.value else {
                            self.p.list(v, &list_at, |_, _, _| None::<()>);
                            return Vec::new();
                        };
                        let mut out = Vec::new();
                        for (i, it) in items.iter().enumerate() {
                            let tab_at = format!("{list_at}[{i}]");
                            let Some(tf) = self.p.fields(it, &tab_at, &shape(TAB_FIELDS)) else { continue };
                            self.p.require(&tf, &tab_at, &["id", "title", "body"]);
                            let id = self.p.field_text(&tf, &tab_at, "id").unwrap_or_default();
                            if !id.is_empty() && (!valid_item_id(&id) || !ids.insert(id.clone())) {
                                self.p.err(INVALID_ID, pos(it), &join(&tab_at, "id"), format!("id de aba inválido ou repetido `{id}`"));
                            }
                            let title = self.template(&tf, &tab_at, "title", false).unwrap_or_default();
                            let body = tf.get("body").map(|b| self.body(b, &join(&tab_at, "body"), depth + 1)).unwrap_or_default();
                            out.push(ScreenTab { id, title, body });
                        }
                        out
                    })
                    .unwrap_or_default();
                ScreenNode::Tabs { tabs }
            }
            "notice" => {
                self.p.require(&f, &at, &["text"]);
                let tone = match f.get("tone") {
                    Some(v) => self.p.word(v, &join(&at, "tone"), TONES, &[], UNKNOWN_VALUE).unwrap_or_default(),
                    None => Tone::Info,
                };
                ScreenNode::Notice {
                    tone,
                    title: self.template(&f, &at, "title", false),
                    text: self.template(&f, &at, "text", false).unwrap_or_default(),
                    when,
                }
            }
            "text" => {
                self.p.require(&f, &at, &["value"]);
                ScreenNode::Text { value: self.template(&f, &at, "value", false).unwrap_or_default(), when }
            }
            "steps" => {
                self.p.require(&f, &at, &["items"]);
                let items = f
                    .get("items")
                    .map(|v| {
                        self.list_of(v, &join(&at, "items"), STEP_FIELDS, |r, sf, step_at| {
                            r.p.require(sf, step_at, &["text"]);
                            Some(ScreenStep {
                                text: r.template(sf, step_at, "text", false).unwrap_or_default(),
                                copy: r.template(sf, step_at, "copy", false),
                                when: r.when(sf, step_at),
                            })
                        })
                    })
                    .unwrap_or_default();
                ScreenNode::Steps { title: self.template(&f, &at, "title", false), items, when }
            }
            "kv" => {
                self.p.require(&f, &at, &["rows"]);
                let rows = f
                    .get("rows")
                    .map(|v| {
                        self.list_of(v, &join(&at, "rows"), KV_ROW_FIELDS, |r, rf, row_at| {
                            r.p.require(rf, row_at, &["label", "value"]);
                            Some(KvRow {
                                label: r.template(rf, row_at, "label", false).unwrap_or_default(),
                                value: r.template(rf, row_at, "value", false).unwrap_or_default(),
                                when: r.when(rf, row_at),
                            })
                        })
                    })
                    .unwrap_or_default();
                ScreenNode::Kv { rows, when }
            }
            "table" => {
                self.p.require(&f, &at, &["rows", "columns"]);
                let rows = f
                    .get("rows")
                    .and_then(|v| {
                        let rows_at = join(&at, "rows");
                        let text = self.p.text(v, &rows_at)?;
                        match check_path(text.trim(), false) {
                            Ok(()) => Some(text.trim().to_owned()),
                            Err(why) => {
                                self.p.err(BAD_TEMPLATE, pos(v), &rows_at, why);
                                None
                            }
                        }
                    })
                    .unwrap_or_default();
                let columns = f
                    .get("columns")
                    .map(|v| {
                        self.list_of(v, &join(&at, "columns"), COLUMN_FIELDS, |r, cf, col_at| {
                            r.p.require(cf, col_at, &["title", "value"]);
                            Some(TableColumn {
                                title: r.template(cf, col_at, "title", false).unwrap_or_default(),
                                value: r.template(cf, col_at, "value", true).unwrap_or_default(),
                            })
                        })
                    })
                    .unwrap_or_default();
                if columns.is_empty() && f.has("columns") {
                    self.p.err(MISSING_FIELD, f.at, &join(&at, "columns"), "a tabela precisa de ao menos uma coluna");
                }
                let page_size = match f.get("page_size") {
                    Some(v) => match self.p.integer(v, &join(&at, "page_size")) {
                        Some(n) if (1..=i64::from(MAX_PAGE_SIZE)).contains(&n) => u32::try_from(n).unwrap_or(MAX_PAGE_SIZE),
                        Some(n) => {
                            self.p.err(UNKNOWN_VALUE, pos(v), &join(&at, "page_size"), format!("`{n}` fora de 1 a {MAX_PAGE_SIZE}"));
                            20
                        }
                        None => 20,
                    },
                    None => 20,
                };
                ScreenNode::Table {
                    title: self.template(&f, &at, "title", false),
                    rows,
                    columns,
                    empty: self.template(&f, &at, "empty", false),
                    page_size,
                    when,
                }
            }
            "copy" => {
                self.p.require(&f, &at, &["label", "text"]);
                ScreenNode::Copy {
                    label: self.template(&f, &at, "label", false).unwrap_or_default(),
                    text: self.template(&f, &at, "text", false).unwrap_or_default(),
                    when,
                }
            }
            "link" => {
                self.p.require(&f, &at, &["label", "url"]);
                let url = f
                    .get("url")
                    .and_then(|v| {
                        let url_at = join(&at, "url");
                        let url = self.p.text(v, &url_at)?;
                        match self.rules.link(&url) {
                            Ok(()) => Some(url),
                            Err(why) => {
                                self.p.err(LINK_REFUSED, pos(v), &url_at, format!("link recusado: {why}"));
                                None
                            }
                        }
                    })
                    .unwrap_or_default();
                ScreenNode::Link { label: self.template(&f, &at, "label", false).unwrap_or_default(), url, when }
            }
            "open" => {
                self.p.require(&f, &at, &["label", "item"]);
                let target = f
                    .get("item")
                    .and_then(|v| {
                        let item_at = join(&at, "item");
                        let target = self.p.text(v, &item_at)?;
                        if self.rules.items.contains(&target) {
                            Some(target)
                        } else {
                            self.p.err(UNKNOWN_REF, pos(v), &item_at, format!("`{target}` não é um item do app que vira objeto aqui"));
                            None
                        }
                    })
                    .unwrap_or_default();
                ScreenNode::Open { label: self.template(&f, &at, "label", false).unwrap_or_default(), item: target, when }
            }
            "items" => ScreenNode::Items { title: self.template(&f, &at, "title", false), when },
            _ => ScreenNode::Config { title: self.template(&f, &at, "title", false), when },
        })
    }

    /// Uma lista de mapas com os campos `accepted`, cada um lido por `read`.
    fn list_of<T>(
        &mut self,
        item: &Item,
        path: &str,
        accepted: &'static [&'static str],
        mut read: impl FnMut(&mut Self, &Fields, &str) -> Option<T>,
    ) -> Vec<T> {
        let Node::List(items) = &item.value else {
            self.p.list(item, path, |_, _, _| None::<()>);
            return Vec::new();
        };
        let mut out = Vec::with_capacity(items.len());
        for (i, it) in items.iter().enumerate() {
            let at = format!("{path}[{i}]");
            self.count += 1;
            if self.count > MAX_COMPONENTS {
                if self.count == MAX_COMPONENTS + 1 {
                    self.p.err(TOO_MANY, pos(it), &at, format!("componentes demais (o limite é {MAX_COMPONENTS})"));
                }
                return out;
            }
            let Some(f) = self.p.fields(it, &at, &shape(accepted)) else { continue };
            if let Some(value) = read(self, &f, &at) {
                out.push(value);
            }
        }
        out
    }

    /// Um texto sem interpolação (título da tela, resumo).
    fn plain(&mut self, f: &Fields, path: &str, key: &str) -> Option<String> {
        let item = f.get(key)?;
        let at = join(path, key);
        let text = self.p.text(item, &at)?;
        if text.chars().count() > MAX_TEXT_CHARS {
            self.p.err(TOO_LONG, pos(item), &at, format!("texto com mais de {MAX_TEXT_CHARS} caracteres"));
            return None;
        }
        Some(text)
    }

    /// Um texto com `{{caminho}}` conferido.
    fn template(&mut self, f: &Fields, path: &str, key: &str, row: bool) -> Option<String> {
        let item = f.get(key)?;
        let at = join(path, key);
        let text = self.plain(f, path, key)?;
        if let Err(why) = check_template(&text, row) {
            self.p.err(BAD_TEMPLATE, pos(item), &at, why);
            return None;
        }
        Some(text)
    }

    fn when(&mut self, f: &Fields, path: &str) -> Option<String> {
        let item = f.get("when")?;
        let at = join(path, "when");
        let text = self.p.text(item, &at)?;
        if let Err(why) = check_when(&text) {
            self.p.err(BAD_WHEN, pos(item), &at, why);
            return None;
        }
        Some(text)
    }
}

/// O nome de um dado: letra, depois letras, dígitos, `_` e `-`, até 64.
fn data_key(key: &str) -> bool {
    let b = key.as_bytes();
    !b.is_empty() && b.len() <= 64 && b[0].is_ascii_alphabetic() && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> ScreenRules {
        ScreenRules { hosts: vec!["github.com".into(), "*.exemplo.com".into()], items: vec!["preset/revisor".into()] }
    }

    fn tela(body: &str) -> String {
        format!("schema: agent-vision/screen@1\nid: painel\ntitle: Painel\nbody:\n{body}")
    }

    fn ok(src: &str) -> ScreenDoc {
        match parse_screen(src, &rules()) {
            Ok((doc, _)) => doc,
            Err(ds) => panic!("esperava tela válida: {ds:#?}"),
        }
    }

    fn erros(src: &str) -> Vec<Diagnostic> {
        parse_screen(src, &rules()).expect_err("esperava erro")
    }

    fn tem(ds: &[Diagnostic], code: &str) -> bool {
        ds.iter().any(|d| d.code == code)
    }

    #[test]
    fn tela_completa_e_lida_com_todos_os_componentes() {
        let doc = ok(&tela(concat!(
            "  - notice: { tone: warn, title: Atenção, text: 'Versão {{app.version}}' }\n",
            "  - section:\n      title: Grupo\n      collapsed: true\n      body:\n        - text: { value: Olá }\n",
            "  - tabs: { tabs: [{ id: a, title: A, body: [{ items: {} }] }, { id: b, title: B, body: [{ config: }] }] }\n",
            "  - steps: { title: Passos, items: [{ text: Instale, copy: 'gh auth login' }] }\n",
            "  - kv: { rows: [{ label: Versão, value: '{{app.version}}', when: app.version }] }\n",
            "  - table: { rows: data.repos, columns: [{ title: Nome, value: '{{row.nome}}' }], page_size: 5 }\n",
            "  - copy: { label: Comando, text: 'gh pr list' }\n",
            "  - link: { label: GitHub, url: 'https://github.com/acme' }\n",
            "  - link: { label: Docs, url: 'https://docs.exemplo.com/guia' }\n",
            "  - open: { label: Abrir o revisor, item: preset/revisor }\n",
            "data:\n  repos: [{ nome: api }, { nome: web }]\n",
        )));
        assert_eq!(doc.body.len(), 10);
        assert_eq!(doc.data["repos"][1]["nome"], "web");
        assert!(matches!(&doc.body[5], ScreenNode::Table { page_size: 5, .. }));
    }

    #[test]
    fn tela_recusa_html_script_e_componente_desconhecido() {
        assert!(tem(&erros(&tela("  - html: { value: '<b>x</b>' }\n")), "unknown_component"));
        assert!(tem(&erros(&tela("  - script: { src: 'https://github.com/x.js' }\n")), "unknown_component"));
        assert!(tem(&erros(&tela("  - iframe: { url: 'https://github.com' }\n")), "unknown_component"));
        assert!(tem(&erros(&tela("  - botao: {}\n")), "unknown_component"));
        assert!(tem(&erros(&tela("  - { text: { value: a }, notice: { text: b } }\n")), "unknown_component"));
        assert!(tem(&erros(&tela("  - text: { value: a, onclick: 'alert(1)' }\n")), "unknown_field"));
    }

    #[test]
    fn tela_recusa_link_fora_das_regras_do_app() {
        for url in [
            "javascript:alert(1)",
            "http://github.com",
            "https://evil.com/github.com",
            "https://github.com.evil.com",
            "https://user:pw@github.com",
            "https://github.com@evil.com",
            "data:text/html,<script>alert(1)</script>",
            "https://{{data.host}}/x",
            "https://exemplo.com",
            "//github.com",
            "https://git hub.com",
        ] {
            let ds = erros(&tela(&format!("  - link: {{ label: x, url: '{url}' }}\n")));
            assert!(tem(&ds, "link_refused"), "deveria recusar {url}: {ds:#?}");
        }
        ok(&tela("  - link: { label: x, url: 'https://GitHub.com:443/acme?x=1#y' }\n"));
    }

    #[test]
    fn tela_recusa_interpolacao_que_nao_e_caminho() {
        for value in ["{{ constructor.prototype }}", "{{data.a + 1}}", "{{ data.a", "fim }}", "{{row.x}}", "{{ process.env.X }}", "{{}}"] {
            let ds = erros(&tela(&format!("  - text: {{ value: '{value}' }}\n")));
            assert!(tem(&ds, "bad_template"), "deveria recusar {value}");
        }
        for when in ["data.a && data.b", "alert(1)", "data.a == x", "data.(a)"] {
            let ds = erros(&tela(&format!("  - text: {{ value: a, when: '{when}' }}\n")));
            assert!(tem(&ds, "bad_when"), "deveria recusar {when}");
        }
        ok(&tela("  - text: { value: a, when: \"data.a != 'x'\" }\n"));
        ok(&tela("  - text: { value: a, when: '!config.ligado' }\n"));
    }

    #[test]
    fn tela_open_so_aponta_para_item_do_app() {
        assert!(tem(&erros(&tela("  - open: { label: x, item: preset/outro }\n")), "unknown_ref"));
        assert!(tem(&erros(&tela("  - open: { label: x, item: 'tool/gh' }\n")), "unknown_ref"));
    }

    #[test]
    fn tela_tem_tetos_de_profundidade_quantidade_e_tamanho() {
        let mut fundo = String::from("  - text: { value: fim }\n");
        for _ in 0..MAX_COMPONENT_DEPTH + 1 {
            let indented: String = fundo.lines().map(|l| format!("        {l}\n")).collect();
            fundo = format!("  - section:\n      title: s\n      body:\n{indented}");
        }
        assert!(tem(&erros(&tela(&fundo)), "too_deep"));
        let muitos: String = (0..=MAX_COMPONENTS).map(|_| "  - text: { value: a }\n").collect();
        assert!(tem(&erros(&tela(&muitos)), "too_many"));
        let grande = tela(&format!("  - text: {{ value: '{}' }}\n", "a".repeat(MAX_SCREEN_BYTES)));
        assert!(tem(&erros(&grande), "file_too_big"));
    }

    #[test]
    fn tela_confere_esquema_id_e_nomes_de_dados() {
        let ds = erros("schema: agents-hub/screen@1\nid: Painel\ntitle: x\nbody: []\n");
        assert!(tem(&ds, "unsupported_schema") && tem(&ds, "invalid_id"));
        assert!(tem(&erros(&format!("{}data:\n  '__proto__': 1\n", tela("  - text: { value: a }\n"))), "bad_data"));
    }

    #[test]
    fn texto_com_marcacao_fica_como_texto() {
        let doc = ok(&tela("  - text: { value: '<script>alert(1)</script><img src=x onerror=alert(1)>' }\n"));
        assert!(matches!(&doc.body[0], ScreenNode::Text { value, .. } if value.starts_with("<script>")));
    }

    #[test]
    fn regras_do_app_saem_do_manifesto() {
        let m = AppManifest {
            items: vec![
                AppItem::Workflow { id: "w".into(), path: "w.yaml".into() },
                AppItem::Plugin { id: "p".into() },
            ],
            permissions: super::super::manifest::Permissions {
                network: vec![super::super::manifest::HostGrant { host: "API.GitHub.com".into(), why: String::new() }],
                ..Default::default()
            },
            ..AppManifest::default()
        };
        let r = ScreenRules::from_manifest(&m);
        assert_eq!(r.items, vec!["workflow/w".to_owned()]);
        assert!(r.link("https://api.github.com/x").is_ok());
    }
}
