// A lista da tela Decisões, sem React: filtros (tipo, estado, projeto e tarefa que pediu), as contagens dos filtros,
// os cartões dos grupos em série e o que fica de fora de «Seguir as recomendações». A ordem é a do daemon.
import type { Pending } from "@/api";
import { canFollow, isWaiting, recommendedOption } from "@/lib/daemon/pending";

export const KIND_FILTERS = ["all", "question", "design"] as const;
export const STATE_FILTERS = ["open", "answered", "cancelled"] as const;
export type KindFilter = (typeof KIND_FILTERS)[number];
export type StateFilter = (typeof STATE_FILTERS)[number];

/** Todos os projetos ou tarefas; `NO_PROJECT` é a decisão pedida fora de um projeto cadastrado. */
export const ALL = "all";
export const NO_PROJECT = "none";

/** A origem: de que projeto e de que tarefa veio a decisão. */
export type OriginFilter = { project: string; task: string };
export const ANY_ORIGIN: OriginFilter = { project: ALL, task: ALL };

const inState = (p: Pending, state: StateFilter) => (state === "open" ? isWaiting(p) : p.state === state);
const projectKey = (p: Pending) => p.project_id ?? NO_PROJECT;

/** Bate com a origem escolhida. */
export function fromOrigin(p: Pending, origin: OriginFilter) {
  return (origin.project === ALL || projectKey(p) === origin.project) && (origin.task === ALL || p.task_id === origin.task);
}

/** As pendências que os filtros mostram; «Abertas» inclui as vencidas. */
export function filterPending(list: readonly Pending[], kind: KindFilter, state: StateFilter, origin: OriginFilter = ANY_ORIGIN) {
  return list.filter((p) => (kind === "all" || p.kind === kind) && inState(p, state) && fromOrigin(p, origin));
}

/** Quantas de cada tipo no estado e na origem escolhidos: os números ao lado de Tudo, Perguntas e Desenhos. */
export function kindCounts(list: readonly Pending[], state: StateFilter, origin: OriginFilter = ANY_ORIGIN): Record<KindFilter, number> {
  const shown = list.filter((p) => inState(p, state) && fromOrigin(p, origin));
  return {
    all: shown.length,
    question: shown.filter((p) => p.kind === "question").length,
    design: shown.filter((p) => p.kind === "design").length,
  };
}

/** Os projetos e as tarefas que aparecem nas decisões do estado escolhido, para os filtros de origem. */
export function origins(list: readonly Pending[], state: StateFilter) {
  const shown = list.filter((p) => inState(p, state));
  return {
    projects: [...new Set(shown.map(projectKey))],
    tasks: [...new Set(shown.map((p) => p.task_id))],
  };
}

/** Uma linha da lista: a decisão solta ou o cartão de uma série com duas ou mais à vista. */
export type PendingRow =
  | { kind: "single"; pending: Pending }
  | { kind: "group"; key: string; title: string; items: Pending[] };

const byOrder = (a: Pending, b: Pending) => (a.group?.order ?? 0) - (b.group?.order ?? 0) || a.seq - b.seq;

/**
 * Junta as decisões do mesmo grupo num cartão só, no lugar da primeira delas; uma sozinha continua sendo a linha
 * comum, com o nome da série. A chave do grupo vale dentro do projeto.
 */
export function buildRows(shown: readonly Pending[]): PendingRow[] {
  const id = (p: Pending) => `${p.project_id ?? ""}\u0000${p.group?.key ?? ""}`;
  const sizes = new Map<string, number>();
  for (const p of shown) if (p.group) sizes.set(id(p), (sizes.get(id(p)) ?? 0) + 1);
  const rows: PendingRow[] = [];
  const emitted = new Set<string>();
  for (const p of shown) {
    if (!p.group || (sizes.get(id(p)) ?? 0) < 2) {
      rows.push({ kind: "single", pending: p });
      continue;
    }
    if (emitted.has(id(p))) continue;
    emitted.add(id(p));
    const items = shown.filter((q) => q.group && id(q) === id(p)).sort(byOrder);
    rows.push({ kind: "group", key: p.group.key, title: items.find((q) => q.group?.title)?.group?.title ?? p.group.key, items });
  }
  return rows;
}

/** Por que uma decisão aberta não entra em «Seguir as recomendações». */
export type FollowExclusion = "design" | "noRecommendation" | "skipped";

/** O que entra (com a letra) e o que fica de fora (com o motivo), entre as abertas da lista. */
export function followPlan(list: readonly Pending[], skipped: readonly number[] = []) {
  const items: { pending: Pending; letter: string; label: string }[] = [];
  const excluded: { pending: Pending; reason: FollowExclusion }[] = [];
  for (const p of list) {
    if (!isWaiting(p)) continue;
    if (skipped.includes(p.seq)) excluded.push({ pending: p, reason: "skipped" });
    else if (p.kind === "design") excluded.push({ pending: p, reason: "design" });
    else if (!canFollow(p)) excluded.push({ pending: p, reason: "noRecommendation" });
    else {
      const recommended = recommendedOption(p)!;
      items.push({ pending: p, letter: recommended.letter, label: recommended.option.label });
    }
  }
  return { items, excluded };
}

/** «escolheu B · Postgres», «Outra» ou «pediu ajuste»: a resposta numa linha, para a lista. */
export function answerChoice(p: Pending): { form: "option" | "other" | "adjust"; letter: string | null; label: string | null } | null {
  if (!p.answer) return null;
  const letter = p.answer.option;
  const label = letter ? p.options[letter.charCodeAt(0) - 65]?.label ?? null : null;
  return { form: p.answer.form, letter, label };
}
