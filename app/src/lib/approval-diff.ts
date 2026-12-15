// O que mudou num pedido de aprovação desde a última versão aprovada do mesmo assunto. O daemon guarda, para cada
// conteúdo, o resumo que a pessoa viu (passos, CLIs, autonomia máxima, escritas e segredos pelo nome); a tela compara o
// resumo pendente com o da aprovação mais recente do mesmo `kind`, `repo_key` e `subject`. O conteúdo em si não é
// guardado, então a comparação é do que ele declara, não do texto do arquivo.
import type { Approval, ApprovalStep, ApprovalSummary, Autonomy } from "@/api";

/** O assunto de uma aprovação: o mesmo em todas as versões do conteúdo. */
export const approvalSubject = (a: Approval) => `${a.kind}|${a.repo_key}|${a.subject}`;

/** A aprovação em vigor mais recente do mesmo assunto, ou `undefined` (o pedido é de algo novo). */
export function previousApproval(pending: Approval, list: readonly Approval[]): Approval | undefined {
  const subject = approvalSubject(pending);
  let best: Approval | undefined;
  for (const a of list) {
    if (a.state !== "approved" || a.id === pending.id || approvalSubject(a) !== subject) continue;
    if (!best || (a.approved_at ?? a.requested_at) > (best.approved_at ?? best.requested_at)) best = a;
  }
  return best;
}

/** Uma linha do que mudou: `+` passa a ter, `-` deixa de ter, `~` muda. */
export type DiffLine =
  | { sign: "+" | "-"; what: "step"; step: ApprovalStep }
  | { sign: "~"; what: "step"; step: ApprovalStep; before: ApprovalStep }
  | { sign: "+" | "-"; what: "cli" | "write" | "secret"; value: string }
  | { sign: "~"; what: "autonomy"; before: Autonomy | null; after: Autonomy | null };

/** A ordem de alcance da autonomia (`ask` conta como `full`, como no resumo do daemon). */
const REACH: Record<Autonomy, number> = { read_only: 0, edit: 1, full: 2, ask: 2 };

/** Se a autonomia máxima subiu (o pedido pode fazer mais do que o aprovado). */
export function autonomyRaised(line: DiffLine): boolean {
  if (line.what !== "autonomy") return false;
  const before = line.before ? REACH[line.before] : -1;
  const after = line.after ? REACH[line.after] : -1;
  return after > before;
}

function setDiff(what: "cli" | "write" | "secret", before: readonly string[], after: readonly string[]): DiffLine[] {
  const out: DiffLine[] = [];
  for (const value of after) if (!before.includes(value)) out.push({ sign: "+", what, value });
  for (const value of before) if (!after.includes(value)) out.push({ sign: "-", what, value });
  return out;
}

/**
 * O que mudou de `before` (o resumo aprovado) para `after` (o pendente). Os passos são comparados pelo nome: um passo
 * com o mesmo nome e outra CLI ou outra autonomia é `~`. Sem diferença no que foi declarado, a lista vem vazia (o
 * arquivo mudou em outra coisa, como o texto de um prompt).
 */
export function summaryDiff(before: ApprovalSummary, after: ApprovalSummary): DiffLine[] {
  const out: DiffLine[] = [];
  const old = new Map(before.steps.map((s) => [s.name, s] as const));
  const now = new Map(after.steps.map((s) => [s.name, s] as const));
  for (const step of after.steps) {
    const prev = old.get(step.name);
    if (!prev) out.push({ sign: "+", what: "step", step });
    else if ((prev.cli ?? null) !== (step.cli ?? null) || (prev.autonomy ?? null) !== (step.autonomy ?? null)) {
      out.push({ sign: "~", what: "step", step, before: prev });
    }
  }
  for (const step of before.steps) if (!now.has(step.name)) out.push({ sign: "-", what: "step", step });
  const beforeMax = before.max_autonomy ?? null;
  const afterMax = after.max_autonomy ?? null;
  if (beforeMax !== afterMax) out.push({ sign: "~", what: "autonomy", before: beforeMax, after: afterMax });
  out.push(...setDiff("cli", before.clis, after.clis));
  out.push(...setDiff("write", before.writes, after.writes));
  out.push(...setDiff("secret", before.secrets, after.secrets));
  return out;
}
