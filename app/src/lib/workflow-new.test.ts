import { expect, test } from "vitest";
import type { WorkflowEntry } from "@/api";
import { newStepFields } from "@/components/workflows/AddStepMenu";
import { explainStep } from "./workflow-explain";
import { copyName, filterLibrary, nameProblem, namesIn, suggestName } from "./workflow-new";
import { appendStep, freeStepId, readWorkflowDoc, removeStep } from "./workflow-yaml";

const hash = `sha256:${"ab".repeat(32)}`;
const entry = (over: Partial<WorkflowEntry>): WorkflowEntry => ({
  name: "x", scope: "project", inputs: [], steps: 1, errors: [], approval: { state: "approved", hash }, ...over,
});

test("o nome segue a regra do daemon e não repete um que existe", () => {
  expect(nameProblem("")).toBe("empty");
  expect(nameProblem("Revisar")).toBe("invalid");
  expect(nameProblem("-x")).toBe("invalid");
  expect(nameProblem("a".repeat(65))).toBe("invalid");
  expect(nameProblem("revisar-pr", ["revisar-pr"])).toBe("taken");
  expect(nameProblem("revisar-pr", ["outro"])).toBeNull();
});

test("o nome sugerido sai do texto livre, sem acento", () => {
  expect(suggestName("Revisão do diff com o Codex!")).toBe("revisao-do-diff-com-o-codex");
  expect(suggestName("   ")).toBe("");
  expect(suggestName("x".repeat(80)).length).toBe(40);
  expect(suggestName("Um modelo forte planeja a correção e eu confirmo")).toBe("um-modelo-forte-planeja-a-correcao-e-eu");
});

test("a cópia ganha um nome livre", () => {
  expect(copyName("revisar", [])).toBe("revisar-copia");
  expect(copyName("revisar", ["revisar-copia", "revisar-copia-2"])).toBe("revisar-copia-3");
  expect(namesIn([entry({ name: "a" }), entry({ name: "b", scope: "global" })], "global")).toEqual(["b"]);
});

test("a biblioteca filtra por busca, origem e situação", () => {
  const list = [
    entry({ name: "revisar", title: "Revisão de PR" }),
    entry({ name: "geral", scope: "global", description: "Chama a API" }),
    entry({ name: "novo", approval: { state: "needs_approval", hash } }),
    entry({ name: "quebrado", errors: [{ code: "x", severity: "error", message: "m", fix: "", path: "", line: 1, col: 1 }] }),
  ];
  const names = (filter: Parameters<typeof filterLibrary>[1]) => filterLibrary(list, filter).map((e) => e.name);
  expect(names({ query: "revisao", origin: "all", situation: "all" })).toEqual(["revisar"]);
  expect(names({ query: "api", origin: "all", situation: "all" })).toEqual(["geral"]);
  expect(names({ query: "", origin: "global", situation: "all" })).toEqual(["geral"]);
  expect(names({ query: "", origin: "all", situation: "approval" })).toEqual(["novo"]);
  expect(names({ query: "", origin: "all", situation: "problems" })).toEqual(["quebrado"]);
  expect(names({ query: "", origin: "project", situation: "ready" })).toEqual(["revisar"]);
});

const SOURCE = `version: 3
name: fluxo
steps:
  - id: ler
    agent: claude
    prompt: leia
  - id: ok
    type: confirm
    message: Seguir?
`;

test("acrescentar um passo segue o recuo e cria um id livre", () => {
  const steps = readWorkflowDoc(SOURCE).steps;
  expect(freeStepId(steps, "ler")).toBe("ler_2");
  const fields = newStepFields("http", steps, { name: "Chamada", prompt: "p", message: "m" });
  const out = appendStep(SOURCE, fields);
  const added = readWorkflowDoc(out).steps[2]!;
  expect(added.type).toBe("http");
  expect(added.id).toBe("http");
  expect(added.fields.effects?.line).toBeGreaterThan(added.line);
  expect(out).toContain("    effects: { network: [api.example.com] }");
  expect(out.startsWith(SOURCE.trimEnd())).toBe(true);

  const command = appendStep(SOURCE, newStepFields("command", steps, { name: "c", prompt: "p", message: "m" }));
  const run = readWorkflowDoc(command).steps[2]!;
  expect([run.type, run.fields.run?.list]).toEqual(["command", ["git", "status", "--short"]]);

  // Sem passos, nasce a lista.
  const empty = appendStep("version: 3\nname: x\nsteps: []\n", newStepFields("agent", [], { name: "A", prompt: "faça", message: "m" }));
  expect(readWorkflowDoc(empty).steps.map((s) => [s.id, s.type])).toEqual([["agente", "agent"]]);
  // Num grafo, o passo novo depende do último.
  const graph = appendStep(SOURCE.replace("    message: Seguir?", "    message: Seguir?\n    needs: [ler]"),
    newStepFields("dify", steps, { name: "D", prompt: "p", message: "m" }));
  expect(readWorkflowDoc(graph).steps[2]!.needs).toEqual(["ok"]);
});

test("tirar um passo tira também o nome dele dos needs", () => {
  const source = SOURCE.replace("    message: Seguir?", "    message: Seguir?\n    needs: [ler]");
  const out = removeStep(source, 0);
  const steps = readWorkflowDoc(out).steps;
  expect(steps.map((s) => s.id)).toEqual(["ok"]);
  expect(steps[0]!.needs).toEqual([]);
  expect(removeStep("version: 3\nsteps:\n  - id: a\n    agent: claude\n", 0)).toBe("version: 3\nsteps: []\n");
});

test("a explicação diz o que o passo faz, com quanto poder e depois de quem", () => {
  const source = `version: 3
steps:
  - id: api
    type: http
    method: POST
    url: "https://api.github.com/repos/x"
    permission: edit
  - id: rodar
    run: [git, log]
    when: "{{ inputs.x }}"
`;
  const steps = readWorkflowDoc(source).steps;
  expect(explainStep(steps[0]!, steps)).toEqual([
    { key: "workflows.explain.http", values: { method: "POST", host: "api.github.com" } },
    { key: "workflows.explain.httpEffects" },
    { key: "workflows.explain.permission.edit" },
    { key: "workflows.explain.first" },
  ]);
  const keys = explainStep(steps[1]!, steps).map((s) => s.key);
  expect(keys).toEqual([
    "workflows.explain.command", "workflows.explain.commandNoShell", "workflows.explain.permission.read-only",
    "workflows.explain.after", "workflows.explain.when",
  ]);
});
