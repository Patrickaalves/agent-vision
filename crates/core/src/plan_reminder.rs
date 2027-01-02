//! O lembrete do plano (ADR 0030): o agent cria os passos e esquece de marcá-los. Com passo aberto e várias ferramentas
//! concluídas desde a última atualização, uma linha chega ao modelo junto de uma das próximas.
//!
//! - **Não custa uma rodada**: o texto entra numa chamada ao modelo que já ia acontecer, e o resultado da ferramenta fica como
//!   está. No Claude Code, pelo gancho `PostToolUse` do `--settings` da tarefa; no Oh My Pi, pelo evento `tool_result` da
//!   extensão; no Antigravity, pelo gancho `PreInvocation` da pasta do MCP, que chama o `av plan-hook`.
//! - **O daemon conta e decide**: conta pelos eventos da conversa ([`Idle`]), e o gancho só pergunta
//!   ([`Manager::plan_reminder`](crate::manager::Manager::plan_reminder)). O log só é lido ao chegar ao limite.
//! - **Não supõe andamento**: diz há quantas ferramentas o plano está parado e nunca qual passo acabou.
//! - **O Codex fica sem**: ele só roda um gancho que o usuário aprovou na configuração dele.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::model::{AgentKind, Autonomy, EventKind, PlanItem, PlanStatus, TaskSpec};
use crate::orchestration::{UPDATE_PLAN, update_plan};

/// Variável que liga o lembrete na extensão do Oh My Pi.
pub const OMP_ENV: &str = "AV_PLAN_REMINDER";

/// O que o gancho do Claude Code conta da ferramenta que acabou e interessa aqui. As outras CLIs filtram na ponta delas.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct HookCall {
    #[serde(default)]
    tool_use_id: Option<String>,
    /// Só na chamada de um subagent: o plano da conversa não é dele.
    #[serde(default)]
    agent_id: Option<String>,
}

impl HookCall {
    /// Quem vai ler a resposta é o agent da conversa. Numa chamada de dentro de um script (Code Mode), o modelo só lê o
    /// resultado do script.
    pub(crate) fn reaches_agent(&self) -> bool {
        self.agent_id.is_none() && !self.tool_use_id.as_deref().is_some_and(|id| id.starts_with("toolu_cc_"))
    }
}

/// As ferramentas de plano das outras CLIs.
const OMP_TOOL: &str = "todo";
const AGY_TOOL: &str = "update_steps";

/// A `update_plan` do daemon, com o nome que o Claude Code dá a ela.
pub(crate) fn av_tool() -> String {
    format!("mcp__{}__{}", crate::adapters::MCP_SERVER, UPDATE_PLAN.name)
}

/// As ferramentas que o agent da conversa concluiu desde a última atualização do plano.
#[derive(Debug, Default)]
pub(crate) struct Idle {
    done: u32,
    /// As chamadas dele ainda sem resultado: o resultado não diz de quem é.
    open: HashSet<String>,
}

impl Idle {
    /// A falha não conta, e a chamada de um subagent ou de um script também não.
    pub(crate) fn note(&mut self, event: &EventKind) {
        match event {
            EventKind::Plan { .. } => self.done = 0,
            EventKind::ToolCall { name, parent: None, .. } if [OMP_TOOL, AGY_TOOL].contains(&name.as_str()) || *name == av_tool() => self.done = 0,
            EventKind::ToolCall { id: Some(id), parent: None, script: None, .. } => {
                self.open.insert(id.clone());
            }
            EventKind::ToolResult { id: Some(id), is_error, .. } if self.open.remove(id) && !is_error => self.done += 1,
            EventKind::Result { .. } => self.open.clear(),
            _ => {}
        }
    }

    /// Chegou a hora de ver o plano; a contagem recomeça.
    pub(crate) fn due(&mut self, every: u32) -> bool {
        let due = self.done >= every;
        if due {
            self.done = 0;
        }
        due
    }
}

/// O que liga e desliga o plano e o lembrete no daemon.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Switches {
    pub agent_plan: bool,
    pub claude_plan_tools: bool,
    pub every: u32,
}

impl Switches {
    pub(crate) fn current() -> Self {
        use crate::adapters::{agent_plan, claude_plan_tools, plan_reminder_tools};
        Self { agent_plan: agent_plan(), claude_plan_tools: claude_plan_tools(), every: plan_reminder_tools() }
    }

    pub(crate) fn on(self) -> bool {
        self.agent_plan && self.every > 0
    }

    /// A cada quantas ferramentas lembrar esta tarefa; `None`: nunca.
    pub(crate) fn every_for(self, spec: &TaskSpec) -> Option<u32> {
        let covered = match spec.agent {
            AgentKind::ClaudeCode => self.claude_plan_tools,
            AgentKind::Omp | AgentKind::Agy => true,
            AgentKind::Codex => false,
        };
        (covered && self.on() && spec.autonomy == Autonomy::Full).then_some(self.every)
    }
}

/// O texto do lembrete. Diz fatos, e não dá ordens: a CLI o entrega como contexto de um gancho, e uma ordem ali pode passar por
/// instrução plantada.
pub(crate) fn text(agent: AgentKind, open: usize, every: u32) -> String {
    let tool = match agent {
        AgentKind::Omp => OMP_TOOL,
        AgentKind::Agy => AGY_TOOL,
        AgentKind::ClaudeCode | AgentKind::Codex => UPDATE_PLAN.name,
    };
    let steps = if open == 1 { "1 passo aberto".to_owned() } else { format!("{open} passos abertos") };
    format!(
        "Plano à vista do usuário: {steps}, sem atualização nas últimas {every} ferramentas. O que já terminou se marca com `{tool}`, \
         na mesma mensagem da próxima ferramenta; se nada terminou, o plano está em dia."
    )
}

/// A resposta do gancho `PostToolUse`, que a extensão do Oh My Pi também lê.
pub fn hook_output(text: &str) -> Value {
    json!({ "hookSpecificOutput": { "hookEventName": "PostToolUse", "additionalContext": text } })
}

/// Os passos ainda abertos do plano, pelos eventos do log ([`crate::store::Store::plan_events`]); 0 sem plano, com ele completo
/// ou velho. Segue as regras da tela (`lib/plan.ts` do app): o turno que acaba bem fecha o último passo em andamento, e o segundo
/// que acaba bem sem mexer no plano o deixa velho.
pub(crate) fn open_steps<'a>(events: impl IntoIterator<Item = &'a EventKind>) -> usize {
    let tool = av_tool();
    let mut plan: Option<Plan> = None;
    let mut calls: Vec<(&str, &Value)> = Vec::new();
    let (mut moved, mut ended) = (false, 0);
    for event in events {
        match event {
            EventKind::Plan { items } => {
                // A CLI pode mandar de novo a mesma lista sem o agent ter pedido.
                if !matches!(&plan, Some(Plan::Listed(before)) if before == items) {
                    ended = 0;
                }
                plan = Some(Plan::Listed(items.clone()));
            }
            EventKind::ToolCall { id: Some(id), name, input, parent: None, .. } if *name == tool => calls.push((id, input)),
            EventKind::ToolResult { id: Some(id), is_error, .. } => {
                let Some(at) = calls.iter().position(|(call, _)| call == id) else { continue };
                let (_, input) = calls.remove(at);
                if !is_error && update_plan(input).is_ok() {
                    plan = placed(plan, input);
                    (moved, ended) = (true, 0);
                }
            }
            EventKind::Result { is_error, stop, .. } => {
                calls.clear();
                if !is_error && stop.is_none() {
                    ended += 1;
                    if let Some(Plan::Placed { total, current }) = &mut plan && moved && current == total {
                        *current += 1;
                    }
                }
                moved = false;
            }
            _ => {}
        }
    }
    if ended >= 2 {
        return 0;
    }
    match plan {
        None => 0,
        Some(Plan::Listed(items)) => items.iter().filter(|item| item.status != PlanStatus::Completed).count(),
        Some(Plan::Placed { total, current }) => (total + 1).saturating_sub(current),
    }
}

enum Plan {
    /// A lista inteira, como a CLI a mandou.
    Listed(Vec<PlanItem>),
    /// O plano da `update_plan`: os passos antes de `current` (a partir de 1) estão feitos.
    Placed { total: usize, current: usize },
}

/// O plano depois de uma chamada aceita da `update_plan`.
fn placed(plan: Option<Plan>, input: &Value) -> Option<Plan> {
    let wanted = input["current"].as_u64().map(|n| n as usize);
    if let Some(steps) = input["steps"].as_array() {
        return Some(Plan::Placed { total: steps.len(), current: wanted.unwrap_or(1) });
    }
    let Some(Plan::Placed { total, current }) = plan else { return plan };
    let current = match wanted {
        Some(n) if n <= total => n,
        Some(_) => current,
        None => (current + 1).min(total + 1),
    };
    Some(Plan::Placed { total, current })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(id: &str, input: Value) -> [EventKind; 2] {
        [tool_call(id, input, None), tool_result(id, false)]
    }

    fn tool_call(id: &str, input: Value, parent: Option<&str>) -> EventKind {
        serde_json::from_value(json!({ "type": "tool_call", "id": id, "name": av_tool(), "input": input, "parent": parent })).unwrap()
    }

    fn tool_result(id: &str, is_error: bool) -> EventKind {
        serde_json::from_value(json!({ "type": "tool_result", "id": id, "output": "ok", "is_error": is_error })).unwrap()
    }

    fn end(is_error: bool) -> EventKind {
        serde_json::from_value(json!({ "type": "result", "text": "", "is_error": is_error, "cost_usd": null, "duration_ms": null })).unwrap()
    }

    fn listed(statuses: &[PlanStatus]) -> EventKind {
        EventKind::Plan { items: statuses.iter().enumerate().map(|(i, status)| PlanItem { text: format!("passo {i}"), status: *status }).collect() }
    }

    #[test]
    fn a_contagem_so_soma_o_que_o_agent_da_conversa_concluiu() {
        let used = |id: &str, name: &str, parent: Option<&str>| -> EventKind {
            serde_json::from_value(json!({ "type": "tool_call", "id": id, "name": name, "input": {}, "parent": parent })).unwrap()
        };
        let mut idle = Idle::default();
        for event in [
            used("a", "Bash", None), used("b", "Bash", Some("agente")), used("c", "Bash", None), used("d", "Bash", None),
            tool_result("a", false), tool_result("b", false), tool_result("c", true), tool_result("sem-chamada", false),
        ] {
            idle.note(&event);
        }
        assert_eq!(idle.done, 1, "sem a falha e sem a do subagent; `d` ainda roda");
        assert!(!idle.due(2));
        idle.note(&tool_result("d", false));
        assert!(idle.due(2));
        assert!(!idle.due(2), "só de novo depois de outras tantas");

        for name in [av_tool().as_str(), OMP_TOOL, AGY_TOOL] {
            idle.done = 7;
            for event in [used("p", name, None), tool_result("p", false)] {
                idle.note(&event);
            }
            assert_eq!(idle.done, 0, "{name}");
        }
        idle.done = 7;
        idle.note(&used("p", "todo", Some("agente")));
        assert_eq!(idle.done, 7, "o plano de um subagent é outro");
        idle.note(&listed(&[PlanStatus::Pending]));
        assert_eq!(idle.done, 0);
    }

    #[test]
    fn o_gancho_so_responde_ao_agent_da_conversa() {
        let call = |body: Value| serde_json::from_value::<HookCall>(body).unwrap().reaches_agent();
        assert!(call(json!({})));
        assert!(call(json!({ "tool_name": "Bash", "tool_use_id": "toolu_01", "tool_response": { "stdout": "x" } })));
        assert!(!call(json!({ "tool_use_id": "toolu_01", "agent_id": "a1", "agent_type": "Explore" })));
        assert!(!call(json!({ "tool_use_id": "toolu_cc_01" })));
    }

    #[test]
    fn os_passos_abertos_saem_das_chamadas_aceitas() {
        let steps = call("a", json!({ "steps": ["ler", "mudar", "testar"] }));
        let mut log = steps.to_vec();
        assert_eq!(open_steps(&log), 3);
        log.extend(call("b", json!({ "advance": true })));
        assert_eq!(open_steps(&log), 2);
        // A recusada, a de um subagent, a inválida e a que aponta para fora da lista não mexem nele.
        log.extend([tool_call("c", json!({ "advance": true }), None), tool_result("c", true)]);
        log.extend([tool_call("d", json!({ "advance": true }), Some("agente")), tool_result("d", false)]);
        log.extend(call("e", json!({})));
        log.extend(call("f", json!({ "current": 9 })));
        assert_eq!(open_steps(&log), 2);
        log.extend(call("g", json!({ "current": 3 })));
        assert_eq!(open_steps(&log), 1);
        log.extend(call("h", json!({ "advance": true })));
        assert_eq!(open_steps(&log), 0, "completo");
        assert_eq!(open_steps(&[] as &[EventKind]), 0, "sem plano");
        assert_eq!(open_steps(&call("a", json!({ "advance": true }))), 0, "avanço sem plano");
    }

    #[test]
    fn o_fim_dos_turnos_fecha_o_ultimo_passo_e_deixa_o_plano_velho() {
        let mut last = call("a", json!({ "steps": ["ler", "mudar"], "current": 2 })).to_vec();
        last.push(end(false));
        assert_eq!(open_steps(&last), 0, "o último passo fechou com o turno");

        let mut log = call("a", json!({ "steps": ["ler", "mudar"] })).to_vec();
        log.extend([end(true), end(true), end(false)]);
        assert_eq!(open_steps(&log), 2, "falha não envelhece, e um turno só ainda não");
        log.push(end(false));
        assert_eq!(open_steps(&log), 0, "velho");
        log.extend(call("b", json!({ "advance": true })));
        assert_eq!(open_steps(&log), 1, "o agent voltou a ele");
    }

    #[test]
    fn o_plano_da_cli_vale_pela_ultima_lista() {
        use PlanStatus::*;
        let mut log = vec![listed(&[Completed, InProgress, Pending])];
        assert_eq!(open_steps(&log), 2);
        log.extend([end(false), listed(&[Completed, InProgress, Pending]), end(false)]);
        assert_eq!(open_steps(&log), 0, "a mesma lista de novo não o traz de volta");
        log.push(listed(&[Completed, Completed, InProgress]));
        assert_eq!(open_steps(&log), 1);
        log.push(listed(&[Completed, Completed, Completed]));
        assert_eq!(open_steps(&log), 0);
    }

    #[test]
    fn so_lembra_onde_ha_plano_e_gancho() {
        let on = Switches { agent_plan: true, claude_plan_tools: true, every: 8 };
        let spec = |agent, autonomy| TaskSpec { agent, autonomy, ..serde_json::from_value(json!({ "agent": "omp", "prompt": "x", "cwd": "/tmp" })).unwrap() };
        let (claude, omp) = (spec(AgentKind::ClaudeCode, Autonomy::Full), spec(AgentKind::Omp, Autonomy::Full));
        for spec in [&claude, &omp, &spec(AgentKind::Agy, Autonomy::Full)] {
            assert_eq!(on.every_for(spec), Some(8), "{:?}", spec.agent);
        }
        for spec in [spec(AgentKind::ClaudeCode, Autonomy::ReadOnly), spec(AgentKind::Omp, Autonomy::ReadOnly), spec(AgentKind::Agy, Autonomy::ReadOnly), spec(AgentKind::Codex, Autonomy::Full)] {
            assert_eq!(on.every_for(&spec), None, "{:?} {:?}", spec.agent, spec.autonomy);
        }
        for off in [Switches { agent_plan: false, ..on }, Switches { every: 0, ..on }] {
            assert_eq!((off.every_for(&claude), off.every_for(&omp)), (None, None), "{off:?}");
        }
        let claude_off = Switches { claude_plan_tools: false, ..on };
        assert_eq!((claude_off.every_for(&claude), claude_off.every_for(&omp)), (None, Some(8)), "`AV_CLAUDE_PLAN_TOOLS` é só do Claude Code");
    }

    #[test]
    fn o_texto_usa_a_ferramenta_da_cli() {
        let claude = text(AgentKind::ClaudeCode, 1, 8);
        assert!(claude.contains("1 passo aberto,") && claude.contains("últimas 8 ferramentas") && claude.contains("`update_plan`"));
        let omp = text(AgentKind::Omp, 3, 8);
        assert!(omp.contains("3 passos abertos,") && omp.contains("`todo`"));
        assert!(text(AgentKind::Agy, 3, 8).contains("`update_steps`"));
    }
}
