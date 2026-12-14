//! Validação de um workflow já lido: as regras que cruzam campos.
//!
//! - nomes e ids no formato, ids únicos, teto de passos e de entradas;
//! - `needs` só com passos que existem, sem o próprio passo e sem ciclo ([`Graph`]);
//! - os textos (`prompt`, `message`) escritos certo, citando só entradas declaradas e só passos que rodam **antes**
//!   no grafo (dependência direta ou indireta); `steps.x.json` só de passo com `output.format: json`;
//! - entradas coerentes (`choice` com opções, padrão entre elas) e `limits.max_parallel` de 1 a [`MAX_PARALLEL`].
//!
//! Cada problema sai com código estável, gravidade, conserto, linha e coluna. [`check_inputs`] confere as entradas
//! de uma execução contra o que o workflow declara e aplica os padrões.

use std::collections::{HashMap, HashSet};

use super::interp::{Expr, Ref, Template};
use super::parse::suggest;
use super::spec::*;
use super::{Diagnostic, Rule};
use crate::model::valid_effort;

/// Passos num workflow.
pub const MAX_STEPS: usize = 50;
/// Entradas num workflow.
pub const MAX_INPUTS: usize = 50;

const INVALID_NAME: Rule =
    Rule::error("invalid_name", "Use só letras minúsculas, dígitos e hífen, começando por letra ou dígito (até 64).");
const INVALID_ID: Rule =
    Rule::error("invalid_id", "Use só letras minúsculas, dígitos e `_`, começando por letra (até 40).");
const DUPLICATE_ID: Rule = Rule::error("duplicate_id", "Dê a cada passo um id diferente.");
const DUPLICATE_INPUT: Rule = Rule::error("duplicate_input", "Dê a cada entrada um id diferente.");
const NO_STEPS: Rule = Rule::error("no_steps", "Acrescente ao menos um passo em `steps`.");
const TOO_MANY_STEPS: Rule = Rule::error("too_many_steps", "Divida o workflow em outros menores.");
const TOO_MANY_INPUTS: Rule = Rule::error("too_many_inputs", "Junte entradas ou divida o workflow.");
const UNKNOWN_NEED: Rule = Rule::error("unknown_need", "Cite em `needs` só ids de passos deste workflow.");
const SELF_NEED: Rule = Rule::error("self_need", "Tire o próprio passo de `needs`.");
const DUPLICATE_NEED: Rule = Rule::warning("duplicate_need", "Deixe cada passo uma vez só em `needs`.");
const CYCLE: Rule = Rule::error("cycle", "Quebre o ciclo tirando uma das dependências de `needs`.");
const MAX_PARALLEL_RANGE: Rule = Rule::error("max_parallel_range", "Use um número de 1 a 4.");
const PARALLEL_WITHOUT_NEEDS: Rule =
    Rule::hint("parallel_without_needs", "Sem `needs`, os passos rodam um por vez: tire `max_parallel` ou use `needs`.");
const MISSING_AGENT: Rule = Rule::error("missing_agent", "Diga a CLI em `agent:` ou o preset em `preset:`.");
const INVALID_EFFORT: Rule = Rule::error("invalid_effort", "Use uma palavra curta, como `low`, `medium` ou `high`.");
const SCHEMA_WITHOUT_JSON: Rule =
    Rule::warning("schema_without_json", "Use `format: json` para a saída ser conferida contra o schema.");
const TEMPLATE_INVALID: Rule = Rule::error("template_invalid", "Confira as chaves `{{ }}` da referência indicada.");
const UNKNOWN_INPUT: Rule = Rule::error("unknown_input", "Declare a entrada em `inputs` ou corrija o nome.");
const UNKNOWN_STEP: Rule = Rule::error("unknown_step", "Cite só ids de passos deste workflow.");
const STEP_NOT_BEFORE: Rule =
    Rule::error("step_not_before", "Ponha o passo citado em `needs` (ou antes, num workflow sem `needs`).");
const NO_JSON: Rule = Rule::error("no_json", "Use `output.format: json` no passo citado ou cite `.output`.");
const NO_OUTPUT: Rule = Rule::error("no_output", "Cite a saída de um passo de agent.");
const UNKNOWN_REVIEWS: Rule = Rule::error("unknown_reviews", "Cite em `reviews` um passo de agent que roda antes.");
const CHOICE_WITHOUT_CHOICES: Rule = Rule::error("choice_without_choices", "Liste as opções em `choices`.");
const CHOICES_UNUSED: Rule = Rule::warning("choices_unused", "Use `type: choice` ou tire `choices`.");
const INVALID_DEFAULT: Rule = Rule::error("invalid_default", "Use como padrão um valor que a entrada aceita.");
const REQUIRED_WITH_DEFAULT: Rule =
    Rule::warning("required_with_default", "Com padrão, a entrada nunca falta: tire `required` ou o `default`.");
const INPUT_MISSING: Rule = Rule::error("input_missing", "Preencha a entrada obrigatória.");
const INPUT_UNKNOWN: Rule = Rule::error("input_unknown", "Envie só as entradas que o workflow declara.");
const INPUT_INVALID: Rule = Rule::error("input_invalid", "Envie um valor que a entrada aceita.");

/// As regras que cruzam campos. Não repete o que o parser já garante.
pub fn validate(w: &Workflow) -> Vec<Diagnostic> {
    let mut v = Validator { w, ds: Vec::new() };
    v.top();
    v.inputs();
    let graph = Graph::build(w);
    v.steps(&graph);
    super::sort(&mut v.ds);
    v.ds
}

/// Confere as entradas de uma execução: as obrigatórias vêm, as que não existem são recusadas, `choice` e `bool`
/// só com valores aceitos. Devolve todas as entradas declaradas que têm valor, com os padrões aplicados.
pub fn check_inputs(w: &Workflow, given: &HashMap<String, String>) -> Result<HashMap<String, String>, Vec<Diagnostic>> {
    let mut ds = Vec::new();
    let mut out = HashMap::new();
    for (i, input) in w.inputs.iter().enumerate() {
        let path = format!("inputs[{i}]");
        let value = given.get(&input.id).filter(|v| !v.is_empty()).or(input.default.as_ref());
        let Some(value) = value else {
            if input.required {
                ds.push(INPUT_MISSING.at(w.pos(&path), &path, format!("falta a entrada obrigatória `{}`", input.id)));
            }
            continue;
        };
        if let Some(problem) = bad_value(input, value) {
            ds.push(INPUT_INVALID.at(w.pos(&path), &path, format!("entrada `{}`: {problem}", input.id)));
        }
        out.insert(input.id.clone(), value.clone());
    }
    let mut unknown: Vec<&String> = given.keys().filter(|k| w.input(k).is_none()).collect();
    unknown.sort();
    for id in unknown {
        ds.push(INPUT_UNKNOWN.at(Pos::NONE, "", format!("o workflow não tem a entrada `{id}`")));
    }
    if ds.is_empty() { Ok(out) } else { Err(ds) }
}

/// O que há de errado com `value` para a entrada, se houver.
fn bad_value(input: &Input, value: &str) -> Option<String> {
    match input.kind {
        InputKind::Choice if !input.choices.iter().any(|c| c == value) => {
            Some(format!("`{value}` não é uma das opções ({})", input.choices.join(", ")))
        }
        InputKind::Bool if value != "true" && value != "false" => Some(format!("`{value}` não é `true` nem `false`")),
        _ => None,
    }
}

fn valid_name(name: &str) -> bool {
    let b = name.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 40
        && b[0].is_ascii_lowercase()
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'_')
}

/// A posição do byte `offset` de um texto cujo valor começa em `base`. A coluna só é dada na primeira linha do
/// valor; nas outras, o recuo do YAML não está no texto.
fn offset_pos(base: Pos, text: &str, offset: usize) -> Pos {
    if base.line == 0 {
        return base;
    }
    let before = &text[..offset.min(text.len())];
    let lines = before.matches('\n').count() as u32;
    if lines == 0 {
        Pos { line: base.line, col: base.col + before.chars().count() as u32 }
    } else {
        Pos { line: base.line + lines, col: 0 }
    }
}

struct Validator<'a> {
    w: &'a Workflow,
    ds: Vec<Diagnostic>,
}

impl Validator<'_> {
    fn push(&mut self, rule: Rule, path: &str, message: impl Into<String>) {
        let diagnostic = rule.at(self.w.pos(path), path, message);
        self.ds.push(diagnostic);
    }

    fn top(&mut self) {
        let w = self.w;
        if !valid_name(&w.name) {
            self.push(INVALID_NAME, "name", format!("nome inválido `{}`", w.name));
        }
        if w.steps.is_empty() {
            self.push(NO_STEPS, "steps", "o workflow não tem passos");
        }
        if w.steps.len() > MAX_STEPS {
            self.push(TOO_MANY_STEPS, "steps", format!("{} passos; o limite é {MAX_STEPS}", w.steps.len()));
        }
        if let Some(n) = w.limits.max_parallel
            && !(1..=MAX_PARALLEL as i64).contains(&n)
        {
            self.push(MAX_PARALLEL_RANGE, "limits.max_parallel", format!("`max_parallel` é {n}; use de 1 a {MAX_PARALLEL}"));
        }
        if w.limits.max_parallel.is_some() && w.steps.iter().all(|s| s.needs.is_none()) {
            self.push(PARALLEL_WITHOUT_NEEDS, "limits.max_parallel", "`max_parallel` sem `needs` não tem efeito");
        }
    }

    fn inputs(&mut self) {
        let w = self.w;
        if w.inputs.len() > MAX_INPUTS {
            self.push(TOO_MANY_INPUTS, "inputs", format!("{} entradas; o limite é {MAX_INPUTS}", w.inputs.len()));
        }
        let mut seen = HashSet::new();
        for (i, input) in w.inputs.iter().enumerate() {
            let path = format!("inputs[{i}]");
            if !valid_id(&input.id) {
                self.push(INVALID_ID, &format!("{path}.id"), format!("id de entrada inválido `{}`", input.id));
            } else if !seen.insert(input.id.as_str()) {
                self.push(DUPLICATE_INPUT, &format!("{path}.id"), format!("a entrada `{}` aparece duas vezes", input.id));
            }
            match input.kind {
                InputKind::Choice if input.choices.is_empty() => {
                    self.push(CHOICE_WITHOUT_CHOICES, &path, format!("a entrada `{}` é `choice` sem opções", input.id));
                }
                InputKind::Choice => {}
                _ if !input.choices.is_empty() => {
                    self.push(CHOICES_UNUSED, &format!("{path}.choices"), "`choices` só vale em `type: choice`");
                }
                _ => {}
            }
            if let Some(default) = &input.default {
                let unchecked = input.kind == InputKind::Choice && input.choices.is_empty();
                if let Some(problem) = bad_value(input, default).filter(|_| !unchecked) {
                    self.push(INVALID_DEFAULT, &format!("{path}.default"), format!("padrão inválido: {problem}"));
                }
                if input.required {
                    self.push(REQUIRED_WITH_DEFAULT, &format!("{path}.required"), "entrada obrigatória com padrão");
                }
            }
        }
    }

    fn steps(&mut self, graph: &Graph) {
        let w = self.w;
        let mut seen = HashSet::new();
        for (i, step) in w.steps.iter().enumerate() {
            let path = format!("steps[{i}]");
            if !valid_id(&step.id) {
                self.push(INVALID_ID, &format!("{path}.id"), format!("id de passo inválido `{}`", step.id));
            } else if !seen.insert(step.id.as_str()) {
                self.push(DUPLICATE_ID, &format!("{path}.id"), format!("o id `{}` aparece em mais de um passo", step.id));
            }
            self.needs(step, &path);
            match &step.kind {
                StepKind::Agent(agent) => {
                    if agent.agent.is_none() && agent.preset.is_none() {
                        self.push(MISSING_AGENT, &path, format!("o passo `{}` não diz a CLI nem o preset", step.id));
                    }
                    if let Some(effort) = &agent.effort
                        && !valid_effort(effort)
                    {
                        self.push(INVALID_EFFORT, &format!("{path}.effort"), format!("esforço inválido `{effort}`"));
                    }
                    if agent.output.schema.is_some() && agent.output.format != OutputFormat::Json {
                        let message = "`output.schema` só é conferido com `format: json`";
                        self.push(SCHEMA_WITHOUT_JSON, &format!("{path}.output.schema"), message);
                    }
                    self.template(graph, i, &format!("{path}.prompt"), &agent.prompt);
                }
                StepKind::Confirm(confirm) => {
                    if let Some(reviews) = &confirm.reviews {
                        let ok = w.step_index(reviews).is_some_and(|j| graph.depends_on(i, j) && w.steps[j].agent().is_some());
                        if !ok {
                            let message = format!("`reviews` cita `{reviews}`, que não é um passo de agent que roda antes");
                            self.push(UNKNOWN_REVIEWS, &format!("{path}.reviews"), message);
                        }
                    }
                    self.template(graph, i, &format!("{path}.message"), &confirm.message);
                }
            }
        }
        if let Some(first) = graph.cycle().first() {
            let mut ids: Vec<&str> = graph.cycle().iter().map(|j| w.steps[*j].id.as_str()).collect();
            ids.push(&w.steps[*first].id);
            let path = format!("steps[{first}].needs");
            self.push(CYCLE, &path, format!("ciclo de dependências: {}", ids.join(" → ")));
        }
    }

    fn needs(&mut self, step: &Step, path: &str) {
        let w = self.w;
        let ids: Vec<&str> = w.steps.iter().map(|s| s.id.as_str()).collect();
        let mut seen = HashSet::new();
        for (k, need) in step.needs.iter().flatten().enumerate() {
            let at = format!("{path}.needs[{k}]");
            if *need == step.id {
                self.push(SELF_NEED, &at, format!("o passo `{need}` depende de si mesmo"));
            } else if w.step_index(need).is_none() {
                let mut d = UNKNOWN_NEED.at(w.pos(&at), &at, format!("o passo `{need}` não existe"));
                if let Some(meant) = suggest(need, &ids) {
                    d = d.with_fix(format!("Troque por `{meant}`."));
                }
                self.ds.push(d);
            } else if !seen.insert(need.as_str()) {
                self.push(DUPLICATE_NEED, &at, format!("`{need}` aparece duas vezes em `needs`"));
            }
        }
    }

    /// Confere um texto com referências do passo `i`.
    fn template(&mut self, graph: &Graph, i: usize, path: &str, text: &str) {
        let w = self.w;
        let base = w.pos(path);
        let template = match Template::parse(text) {
            Ok(t) => t,
            Err(err) => {
                let d = TEMPLATE_INVALID.at(offset_pos(base, text, err.offset), path, err.message);
                self.ds.push(d);
                return;
            }
        };
        for expr in template.exprs() {
            let at = offset_pos(base, text, expr.offset);
            let problem = match &expr.reference {
                Ref::Input(id) if w.input(id).is_none() => {
                    let ids: Vec<&str> = w.inputs.iter().map(|i| i.id.as_str()).collect();
                    let d = UNKNOWN_INPUT.at(at, path, format!("`{{{{ {} }}}}`: a entrada `{id}` não está em `inputs`", expr.raw));
                    Some(match suggest(id, &ids) {
                        Some(meant) => d.with_fix(format!("Troque por `{meant}`.")),
                        None => d,
                    })
                }
                reference => reference.step().and_then(|id| self.step_ref(graph, i, id, expr, at, path)),
            };
            self.ds.extend(problem);
        }
    }

    /// O problema de uma referência do passo `i` ao passo `id`, se houver.
    fn step_ref(&self, graph: &Graph, i: usize, id: &str, expr: &Expr, at: Pos, path: &str) -> Option<Diagnostic> {
        let w = self.w;
        let shown = format!("`{{{{ {} }}}}`", expr.raw);
        let Some(j) = w.step_index(id) else {
            return Some(UNKNOWN_STEP.at(at, path, format!("{shown}: o passo `{id}` não existe")));
        };
        if !graph.depends_on(i, j) {
            let why = if j >= i { "vem depois deste" } else { "não é dependência deste" };
            return Some(STEP_NOT_BEFORE.at(at, path, format!("{shown}: o passo `{id}` {why}")));
        }
        let Some(agent) = w.steps[j].agent() else {
            return Some(NO_OUTPUT.at(at, path, format!("{shown}: o passo `{id}` é uma confirmação e não tem saída")));
        };
        if matches!(expr.reference, Ref::StepJson { .. }) && agent.output.format != OutputFormat::Json {
            return Some(NO_JSON.at(at, path, format!("{shown}: o passo `{id}` não tem `output.format: json`")));
        }
        None
    }
}

/// O grafo de dependências e as ondas de execução, calculados só de `needs`.
///
/// Sem `needs` em nenhum passo, cada passo depende do anterior (uma onda por passo, na ordem do arquivo). Com
/// `needs` em algum, o passo sem `needs` não depende de ninguém. Onda 1: quem não depende de ninguém; onda N: quem
/// depende só das anteriores; dentro da onda, a ordem do arquivo. Tolerante: id inexistente, repetido ou o próprio
/// passo em `needs` são ignorados aqui (a validação aponta).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Graph {
    parallel: bool,
    deps: Vec<Vec<usize>>,
    waves: Vec<Vec<usize>>,
    closure: Vec<Vec<bool>>,
    cycle: Vec<usize>,
}

impl Graph {
    pub fn build(w: &Workflow) -> Graph {
        let n = w.steps.len();
        let parallel = w.steps.iter().any(|s| s.needs.is_some());
        let mut index = HashMap::new();
        for (i, s) in w.steps.iter().enumerate() {
            index.entry(s.id.as_str()).or_insert(i);
        }
        let deps: Vec<Vec<usize>> = (0..n)
            .map(|i| {
                if !parallel {
                    return if i > 0 { vec![i - 1] } else { Vec::new() };
                }
                let mut d: Vec<usize> = w.steps[i]
                    .needs
                    .iter()
                    .flatten()
                    .filter_map(|id| index.get(id.as_str()).copied())
                    .filter(|j| *j != i)
                    .collect();
                d.sort_unstable();
                d.dedup();
                d
            })
            .collect();
        let mut wave: Vec<Option<usize>> = vec![None; n];
        let mut waves = Vec::new();
        loop {
            let ready: Vec<usize> =
                (0..n).filter(|i| wave[*i].is_none() && deps[*i].iter().all(|d| wave[*d].is_some())).collect();
            if ready.is_empty() {
                break;
            }
            for i in &ready {
                wave[*i] = Some(waves.len());
            }
            waves.push(ready);
        }
        let closure = (0..n)
            .map(|i| {
                let mut reach = vec![false; n];
                let mut stack = deps[i].clone();
                while let Some(d) = stack.pop() {
                    if !std::mem::replace(&mut reach[d], true) {
                        stack.extend(&deps[d]);
                    }
                }
                reach
            })
            .collect();
        let cycle = find_cycle(&deps, &wave);
        Graph { parallel, deps, waves, closure, cycle }
    }

    /// Se algum passo escreveu `needs` (o workflow é um grafo).
    pub fn is_parallel(&self) -> bool {
        self.parallel
    }

    /// As ondas, com os índices dos passos. Com ciclo, só as dos passos que não dependem dele.
    pub fn waves(&self) -> &[Vec<usize>] {
        &self.waves
    }

    /// De quem o passo `i` depende diretamente, em ordem.
    pub fn deps(&self, i: usize) -> &[usize] {
        &self.deps[i]
    }

    /// Se o passo `i` depende do `j`, direta ou indiretamente.
    pub fn depends_on(&self, i: usize, j: usize) -> bool {
        self.closure.get(i).and_then(|r| r.get(j)).copied().unwrap_or(false)
    }

    /// Um ciclo (índices, começando pelo passo mais antigo do arquivo; cada um depende do seguinte), ou vazio.
    pub fn cycle(&self) -> &[usize] {
        &self.cycle
    }
}

/// Anda pelas dependências dos passos sem onda até repetir um: é o ciclo, girado para começar pelo menor índice.
fn find_cycle(deps: &[Vec<usize>], wave: &[Option<usize>]) -> Vec<usize> {
    let Some(start) = wave.iter().position(Option::is_none) else {
        return Vec::new();
    };
    let mut path: Vec<usize> = Vec::new();
    let mut cur = start;
    loop {
        if let Some(at) = path.iter().position(|p| *p == cur) {
            let mut cycle = path[at..].to_vec();
            let low = cycle.iter().enumerate().min_by_key(|(_, v)| **v).map(|(k, _)| k).unwrap_or(0);
            cycle.rotate_left(low);
            return cycle;
        }
        path.push(cur);
        match deps[cur].iter().find(|d| wave[**d].is_none()) {
            Some(next) => cur = *next,
            None => return Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflows::parse;

    fn codes(src: &str) -> Vec<(&'static str, u32)> {
        validate(&parse(src).unwrap()).iter().map(|d| (d.code, d.line)).collect()
    }

    const BASE: &str = "version: 3\nname: teste\n";

    #[test]
    fn workflow_certo_nao_tem_problemas() {
        let src = format!(
            "{BASE}inputs:\n  - id: alvo\n    required: true\nsteps:\n  - id: a\n    agent: codex\n    prompt: \"{{{{ inputs.alvo }}}}\"\n    output:\n      format: json\n  - id: b\n    agent: claude\n    needs: [a]\n    prompt: \"{{{{ steps.a.json.x }}}} {{{{ steps.a.output }}}}\"\n  - id: ok\n    type: confirm\n    message: Pode?\n    reviews: b\n    needs: [b]\n"
        );
        assert_eq!(codes(&src), []);
    }

    #[test]
    fn ciclo_e_detectado_com_os_ids() {
        let src = format!(
            "{BASE}steps:\n  - id: a\n    agent: codex\n    prompt: oi\n  - id: b\n    agent: codex\n    needs: [a, c]\n    prompt: oi\n  - id: c\n    agent: codex\n    needs: [b]\n    prompt: oi\n"
        );
        let w = parse(&src).unwrap();
        let ds = validate(&w);
        let cycle: Vec<_> = ds.iter().filter(|d| d.code == "cycle").collect();
        assert_eq!(cycle.len(), 1, "{ds:#?}");
        assert_eq!(cycle[0].message, "ciclo de dependências: b → c → b");
        assert_eq!(cycle[0].line, 9, "aponta o needs de b");
        assert_eq!(Graph::build(&w).waves(), [vec![0]]);
    }

    #[test]
    fn referencia_a_passo_posterior_e_recusada() {
        let src = format!(
            "{BASE}steps:\n  - id: a\n    agent: codex\n    prompt: \"use {{{{ steps.b.output }}}}\"\n  - id: b\n    agent: codex\n    prompt: oi\n"
        );
        let ds = validate(&parse(&src).unwrap());
        assert_eq!(ds.len(), 1, "{ds:#?}");
        assert_eq!(ds[0].code, "step_not_before");
        assert_eq!((ds[0].line, ds[0].col), (6, 17), "aponta o {{{{ dentro do texto");
        assert!(ds[0].message.contains("vem depois"), "{}", ds[0].message);

        // Num grafo, passo anterior no arquivo mas sem dependência também não vale.
        let src = format!(
            "{BASE}steps:\n  - id: a\n    agent: codex\n    prompt: oi\n  - id: b\n    agent: codex\n    needs: []\n    prompt: |\n      linha\n      {{{{ steps.a.output }}}}\n"
        );
        assert_eq!(codes(&src), [("step_not_before", 12)]);
    }

    #[test]
    fn referencias_e_needs_com_problema() {
        let src = format!(
            "{BASE}inputs:\n  - id: alvo\nsteps:\n  - id: a\n    agent: codex\n    prompt: \"{{{{ inputs.alvi }}}} {{{{ steps.z.output }}}}\"\n  - id: b\n    agent: codex\n    needs: [a, a, b, x]\n    prompt: \"{{{{ steps.a.json.k }}}} {{{{ steps.a.output | upper }}}}\"\n"
        );
        let ds = validate(&parse(&src).unwrap());
        let got: Vec<_> = ds.iter().map(|d| d.code).collect();
        assert_eq!(got, ["unknown_input", "unknown_step", "duplicate_need", "self_need", "unknown_need", "template_invalid"], "{ds:#?}");
        assert_eq!(ds[0].fix, "Troque por `alvo`.");

        let src = format!(
            "{BASE}steps:\n  - id: a\n    agent: codex\n    prompt: oi\n  - id: b\n    agent: codex\n    prompt: \"{{{{ steps.a.json.k }}}}\"\n"
        );
        assert_eq!(codes(&src), [("no_json", 9)]);
    }

    #[test]
    fn regras_dos_campos() {
        let src = "version: 3\nname: Errado\nlimits:\n  max_parallel: 9\ninputs:\n  - id: modo\n    type: choice\n  - id: modo\n    type: bool\n    default: talvez\nsteps:\n  - id: A\n    model: x\n    prompt: oi\n    effort: \"muito alto\"\n  - id: c\n    type: confirm\n    message: ok?\n    reviews: c\n";
        let got = codes(src);
        assert_eq!(
            got,
            [
                ("invalid_name", 2),
                ("max_parallel_range", 4),
                ("parallel_without_needs", 4),
                ("choice_without_choices", 6),
                ("duplicate_input", 8),
                ("invalid_default", 10),
                ("missing_agent", 12),
                ("invalid_id", 12),
                ("invalid_effort", 15),
                ("unknown_reviews", 19),
            ]
        );
    }

    #[test]
    fn grafo_sem_needs_e_sequencial_e_com_needs_tem_ondas() {
        let seq = parse(&format!("{BASE}steps:\n  - {{id: a, agent: codex, prompt: x}}\n  - {{id: b, agent: codex, prompt: x}}\n")).unwrap();
        let g = Graph::build(&seq);
        assert!(!g.is_parallel());
        assert_eq!(g.waves(), [vec![0], vec![1]]);
        assert!(g.depends_on(1, 0));

        let dag = parse(&format!(
            "{BASE}steps:\n  - {{id: a, agent: codex, prompt: x}}\n  - {{id: b, agent: codex, prompt: x, needs: []}}\n  - {{id: c, agent: codex, prompt: x, needs: [a, b]}}\n"
        ))
        .unwrap();
        let g = Graph::build(&dag);
        assert_eq!(g.waves(), [vec![0, 1], vec![2]]);
        assert_eq!(g.deps(2), [0, 1]);
        assert!(!g.depends_on(1, 0));
        assert!(g.cycle().is_empty());
    }

    #[test]
    fn entradas_da_execucao() {
        let w = parse(&format!(
            "{BASE}inputs:\n  - id: alvo\n    required: true\n  - id: modo\n    type: choice\n    choices: [rapido, lento]\n    default: rapido\n  - id: seco\n    type: bool\nsteps:\n  - {{id: a, agent: codex, prompt: x}}\n"
        ))
        .unwrap();
        let given = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let ok = check_inputs(&w, &given(&[("alvo", "src")])).unwrap();
        assert_eq!(ok.get("modo").map(String::as_str), Some("rapido"), "padrão aplicado");
        assert!(!ok.contains_key("seco"));

        let err = check_inputs(&w, &given(&[("modo", "medio"), ("seco", "sim"), ("extra", "1")])).unwrap_err();
        let got: Vec<_> = err.iter().map(|d| d.code).collect();
        assert_eq!(got, ["input_missing", "input_invalid", "input_invalid", "input_unknown"]);
    }
}
