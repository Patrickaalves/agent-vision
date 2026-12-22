import { describe, expect, it } from "vitest";
import type { Pending } from "@/api";
import { openRequestsOf, workflowRequestOf } from "./workflow-requests";

const reference = JSON.stringify({
  project: "p", name: "analisar", hash: "h", inputs: { alvo: "x" }, attachments: [], storage: "s",
  ceiling: "edit", wanted: "full", summary: { steps: [], clis: [], max_autonomy: "full", writes: [], secrets: [] },
});

const pending = (over: Partial<Pending>): Pending => ({
  seq: 1, id: "1", task_id: "t", state: "open", action: { kind: "workflow_run", reference, on: "A" }, ...over,
}) as Pending;

describe("pedidos de workflow", () => {
  it("lê o pedido só da ação workflow_run com referência válida", () => {
    expect(workflowRequestOf(pending({}))?.name).toBe("analisar");
    expect(workflowRequestOf(pending({ action: { kind: "dify_import", reference, on: "A" } }))).toBeNull();
    expect(workflowRequestOf(pending({ action: { kind: "workflow_run", reference: "{", on: "A" } }))).toBeNull();
    expect(workflowRequestOf(pending({ action: null }))).toBeNull();
  });

  it("lista só os abertos da tarefa, do mais velho ao mais novo", () => {
    const list = [
      pending({ seq: 3, id: "3" }),
      pending({ seq: 2, id: "2", state: "answered" }),
      pending({ seq: 1, id: "1", state: "expired" }),
      pending({ seq: 4, id: "4", task_id: "outra" }),
    ];
    expect(openRequestsOf(list, "t").map((r) => r.pending.id)).toEqual(["1", "3"]);
  });
});
