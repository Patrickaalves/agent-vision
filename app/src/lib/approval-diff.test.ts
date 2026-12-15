import { expect, test } from "vitest";
import type { Approval, ApprovalSummary } from "@/api";
import { autonomyRaised, previousApproval, summaryDiff } from "@/lib/approval-diff";

const summary = (over: Partial<ApprovalSummary> = {}): ApprovalSummary => ({
  title: "Revisar", steps: [], clis: [], writes: [], secrets: [], ...over,
});

const approval = (id: string, over: Partial<Approval> = {}): Approval => ({
  id,
  kind: "workflow",
  subject: ".agent-vision/workflows/revisar.yaml",
  scope: "repo",
  repo_key: "/src/api",
  project: "p",
  sha256: `sha256:${id.repeat(64).slice(0, 64)}`,
  summary: summary(),
  state: "approved",
  requested_at: "2026-12-01T10:00:00Z",
  approved_at: "2026-12-01T10:00:00Z",
  ...over,
});

test("a versão aprovada de antes é a mais recente do mesmo assunto", () => {
  const pending = approval("p", { state: "pending", approved_at: null });
  const old = approval("a", { approved_at: "2026-12-01T10:00:00Z" });
  const newer = approval("b", { approved_at: "2026-12-05T10:00:00Z" });
  const other = approval("c", { subject: "outro.yaml", approved_at: "2026-12-09T10:00:00Z" });
  const otherRepo = approval("d", { repo_key: "/src/web", approved_at: "2026-12-09T10:00:00Z" });
  expect(previousApproval(pending, [pending, old, newer, other, otherRepo])?.id).toBe("b");
  expect(previousApproval(pending, [pending, other])).toBeUndefined();
});

test("o que mudou no resumo: passos, autonomia, CLIs, escritas e segredos", () => {
  const before = summary({
    steps: [{ name: "ler", cli: "claude", autonomy: "read_only" }, { name: "velho", cli: "codex", autonomy: "edit" }],
    clis: ["claude", "codex"], max_autonomy: "edit", writes: ["src/"], secrets: ["GITHUB_TOKEN"],
  });
  const after = summary({
    steps: [{ name: "ler", cli: "claude", autonomy: "edit" }, { name: "novo", cli: "claude", autonomy: "full" }],
    clis: ["claude"], max_autonomy: "full", writes: ["src/", "docs/"], secrets: [],
  });
  const lines = summaryDiff(before, after);
  expect(lines).toEqual([
    { sign: "~", what: "step", step: after.steps[0], before: before.steps[0] },
    { sign: "+", what: "step", step: after.steps[1] },
    { sign: "-", what: "step", step: before.steps[1] },
    { sign: "~", what: "autonomy", before: "edit", after: "full" },
    { sign: "-", what: "cli", value: "codex" },
    { sign: "+", what: "write", value: "docs/" },
    { sign: "-", what: "secret", value: "GITHUB_TOKEN" },
  ]);
  expect(lines.filter(autonomyRaised)).toHaveLength(1);
  expect(autonomyRaised({ sign: "~", what: "autonomy", before: "full", after: "edit" })).toBe(false);
  expect(autonomyRaised({ sign: "~", what: "autonomy", before: "full", after: "ask" })).toBe(false);
  // Sem nada declarado de diferente (mudou só o texto de um prompt, por exemplo), a lista vem vazia.
  expect(summaryDiff(before, before)).toEqual([]);
});
