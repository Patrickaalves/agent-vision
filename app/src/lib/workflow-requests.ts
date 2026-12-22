// O pedido de workflow de uma conversa (ADR 0063): a pendência com a ação `workflow_run`, que o daemon executa quando a
// pessoa escolhe «Rodar». Aqui só a leitura; a regra (teto, hash, anexos) é do daemon.
import type { Pending, WorkflowRequestRef } from "@/api";

/** O tipo da ação, como `ACTION_KIND` do core. */
export const WORKFLOW_REQUEST = "workflow_run";

/** A letra de «Rodar»: a ação roda com ela. */
export const RUN_OPTION = "A";
export const SKIP_OPTION = "B";

/** O pedido guardado na ação, ou `null` se a pendência não é um pedido de workflow (ou a referência não se lê). */
export function workflowRequestOf(pending: Pick<Pending, "action">): WorkflowRequestRef | null {
  if (pending.action?.kind !== WORKFLOW_REQUEST) return null;
  try {
    const value: unknown = JSON.parse(pending.action.reference);
    return value && typeof value === "object" && "name" in value && "summary" in value ? (value as WorkflowRequestRef) : null;
  } catch {
    return null;
  }
}

/** Os pedidos desta tarefa que ainda esperam a pessoa, do mais velho ao mais novo. */
export function openRequestsOf(list: readonly Pending[], task: string): { pending: Pending; request: WorkflowRequestRef }[] {
  return list
    .filter((p) => p.task_id === task && (p.state === "open" || p.state === "expired"))
    .flatMap((pending) => {
      const request = workflowRequestOf(pending);
      return request ? [{ pending, request }] : [];
    })
    .sort((a, b) => a.pending.seq - b.pending.seq);
}
