//! Blocos de dados, sem código, URLs de ação, HTML ou chamadas arbitrárias.
//! Uma interação volta ao mesmo plugin, ação e tarefa após nova autorização.
use super::extensions::valid_id;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Block {
    Markdown {
        text: String,
    },
    Table {
        columns: Vec<String>,
        rows: Vec<Vec<String>>,
    },
    Chart {
        label: String,
        points: Vec<Point>,
    },
    Form {
        id: String,
        label: String,
        inputs: Vec<Input>,
    },
    Button {
        id: String,
        label: String,
    },
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Point {
    label: String,
    value: f64,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Input {
    id: String,
    label: String,
    #[serde(default)]
    required: bool,
}

fn label(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 128 && !s.chars().any(char::is_control)
}
fn valid(b: &Block) -> bool {
    match b {
        Block::Markdown { text } => text.len() <= 16384,
        Block::Table { columns, rows } => {
            (1..=12).contains(&columns.len())
                && columns.iter().all(|c| label(c))
                && rows.len() <= 100
                && rows
                    .iter()
                    .all(|r| r.len() == columns.len() && r.iter().all(|s| s.len() <= 512))
        }
        Block::Chart { label: l, points } => {
            label(l)
                && (1..=50).contains(&points.len())
                && points
                    .iter()
                    .all(|p| label(&p.label) && p.value.is_finite() && p.value >= 0.0)
        }
        Block::Form {
            id,
            label: l,
            inputs,
        } => {
            let mut ids = HashSet::new();
            valid_id(id)
                && label(l)
                && (1..=16).contains(&inputs.len())
                && inputs
                    .iter()
                    .all(|i| valid_id(&i.id) && ids.insert(&i.id) && label(&i.label))
        }
        Block::Button { id, label: l } => valid_id(id) && label(l),
    }
}

pub fn blocks(value: &Value) -> Option<Value> {
    let mut size = 0;
    let blocks: Vec<_> = value
        .as_array()?
        .iter()
        .take(24)
        .take_while(|v| {
            size += v.to_string().len();
            size <= 65536
        })
        .filter_map(|v| serde_json::from_value::<Block>(v.clone()).ok())
        .filter(valid)
        .collect();
    if blocks.is_empty() {
        None
    } else {
        serde_json::to_value(blocks).ok()
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Interaction {
    id: String,
    #[serde(default)]
    values: BTreeMap<String, String>,
}
impl Interaction {
    pub fn valid(&self) -> bool {
        valid_id(&self.id)
            && self.values.len() <= 16
            && self
                .values
                .iter()
                .all(|(key, value)| valid_id(key) && value.len() <= 4096)
    }
}

#[test]
fn filtra_blocos_externos_e_recusa_acoes_arbitrarias() {
    use serde_json::json;
    let data = json!([{"type":"button","id":"ok","label":"OK","url":"file:///x"},
        {"type":"table","columns":["a"],"rows":[["a","b"]]},
        {"type":"form","id":"f","label":"OK","inputs":[{"id":"a","label":"A"},{"id":"a","label":"B"}]},
        {"type":"chart","label":"Uso","points":[{"label":"a","value":12.0}]}]);
    assert_eq!(blocks(&data), Some(json!([data[3]])));
    assert!(
        !serde_json::from_value::<Interaction>(json!({"id":"../x"}))
            .unwrap()
            .valid()
    );
}
