// A explicação de um passo em frases curtas, para o inspector do editor: o que ele faz, com quanto poder, de quem
// depende e quando roda. Lida só do YAML (o mesmo `readWorkflowDoc` do canvas); os textos ficam no i18n, aqui só as
// chaves e os valores. Explicar não decide nada: quem diz se o passo vale é a validação do daemon.
import type { WorkflowStepDoc } from "@/lib/workflow-yaml";

export type Sentence = { key: string; values?: Record<string, string | number> };

const text = (step: WorkflowStepDoc, key: string) => step.fields[key]?.text?.trim() || undefined;

function hostOf(url: string): string | undefined {
  const match = /^https?:\/\/([^/:?#{}\s]+)/i.exec(url);
  return match?.[1];
}

/** As frases que explicam o passo `step` dentro de `steps`. */
export function explainStep(step: WorkflowStepDoc, steps: readonly WorkflowStepDoc[]): Sentence[] {
  const out: Sentence[] = [];
  const permission = text(step, "permission");
  switch (step.type) {
    case "agent": {
      const agent = text(step, "agent");
      const preset = text(step, "preset");
      const level = text(step, "level");
      if (level) out.push(level.includes("{{") ? { key: "workflows.explain.levelByItem" } : { key: `workflows.explain.level.${level}` });
      else if (agent) out.push({ key: "workflows.explain.agent", values: { agent } });
      else if (preset) out.push({ key: "workflows.explain.agentPreset", values: { preset } });
      else out.push({ key: "workflows.explain.agentMissing" });
      out.push(permissionSentence(permission));
      if (step.fields.worktree?.text === "true") out.push({ key: "workflows.explain.worktree" });
      break;
    }
    case "confirm": {
      const reviews = text(step, "reviews");
      out.push({ key: "workflows.explain.confirm" });
      if (reviews) out.push({ key: "workflows.explain.reviews", values: { step: reviews } });
      break;
    }
    case "http": {
      const url = text(step, "url") ?? "";
      out.push({ key: "workflows.explain.http", values: { method: text(step, "method") ?? "GET", host: hostOf(url) ?? url } });
      out.push({ key: "workflows.explain.httpEffects" });
      out.push(permissionSentence(permission));
      break;
    }
    case "command": {
      const program = step.fields.run?.list?.[0];
      out.push(program ? { key: "workflows.explain.command", values: { program } } : { key: "workflows.explain.commandMissing" });
      out.push({ key: "workflows.explain.commandNoShell" });
      out.push(permissionSentence(permission));
      break;
    }
    case "dify":
      out.push({ key: "workflows.explain.dify", values: { app: text(step, "app") ?? "?" } });
      break;
    case "reduce":
      out.push({ key: "workflows.explain.reduce", values: { op: text(step, "op") ?? "concat" } });
      break;
    default:
      out.push({ key: "workflows.explain.unknown" });
  }
  const graph = steps.some((s) => s.needs !== undefined);
  const needs = graph ? (step.needs ?? []) : step.index > 0 ? [steps[step.index - 1]!.id] : [];
  out.push(needs.length > 0
    ? { key: "workflows.explain.after", values: { steps: needs.join(", ") } }
    : { key: "workflows.explain.first" });
  const when = text(step, "when");
  if (when) out.push({ key: "workflows.explain.when", values: { when } });
  const timeout = text(step, "timeout");
  if (timeout) out.push({ key: "workflows.explain.timeout", values: { timeout } });
  const onError = text(step, "on_error");
  if (onError === "continue") out.push({ key: "workflows.explain.onErrorContinue" });
  return out;
}

const PERMISSIONS = ["read-only", "edit", "ask", "unattended"];

function permissionSentence(permission: string | undefined): Sentence {
  const value = permission ?? "read-only";
  return PERMISSIONS.includes(value)
    ? { key: `workflows.explain.permission.${value}` }
    : { key: "workflows.explain.permission.other", values: { permission: value } };
}
