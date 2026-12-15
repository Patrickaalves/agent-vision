import { expect, test } from "vitest";
import { inlineScalar, readWorkflowDoc, renameStep, setStepField, setStepNeeds, stepEdges, stepLevels, stepOfPath } from "./workflow-yaml";

const SOURCE = `version: 3
name: revisar
title: Revisar PR
# os passos
steps:
  - id: ler
    agent: claude
    model: "opus"
    prompt: |
      Leia o diff.

      Liste os arquivos.
  - id: ok
    type: confirm
    message: 'Seguir com {{ steps.ler.output }}?'
  # o último
  - id: corrigir
    agent: codex  # rápido
    permission: edit
    prompt: >-
      Corrija
      tudo.
limits:
  max_parallel: 2
`;

test("lê os passos com o tipo, os campos e as linhas", () => {
  const doc = readWorkflowDoc(SOURCE);
  expect(doc.name).toBe("revisar");
  expect(doc.title).toBe("Revisar PR");
  expect(doc.steps.map((s) => [s.id, s.type, s.line, s.end])).toEqual([
    ["ler", "agent", 6, 12],
    ["ok", "confirm", 13, 15],
    ["corrigir", "agent", 17, 22],
  ]);
  const [ler, ok, corrigir] = doc.steps;
  expect(ler!.fields.model!.text).toBe("opus");
  expect(ler!.fields.prompt!.text).toBe("Leia o diff.\n\nListe os arquivos.");
  expect(ok!.fields.message!.text).toBe("Seguir com {{ steps.ler.output }}?");
  expect(corrigir!.fields.agent!.text).toBe("codex");
  expect(corrigir!.fields.prompt!.text).toBe("Corrija tudo.");
  expect(ler!.needs).toBeUndefined();
});

test("sem needs, cada passo depende do anterior; com needs, só do que cita", () => {
  const sequential = readWorkflowDoc(SOURCE).steps;
  expect(stepEdges(sequential)).toEqual([
    { source: 0, target: 1, implicit: true },
    { source: 1, target: 2, implicit: true },
  ]);
  const graph = readWorkflowDoc("name: x\nsteps:\n- id: a\n  prompt: oi\n- id: b\n  prompt: oi\n- id: c\n  needs:\n    - a\n  prompt: oi\n").steps;
  expect(graph.map((s) => s.needs)).toEqual([undefined, undefined, ["a"]]);
  const edges = stepEdges(graph);
  expect(edges).toEqual([{ source: 0, target: 2, implicit: false }]);
  expect(stepLevels(3, edges)).toEqual([0, 0, 1]);
});

test("um ciclo não trava o desenho", () => {
  expect(stepLevels(2, [{ source: 0, target: 1, implicit: false }, { source: 1, target: 0, implicit: false }])).toHaveLength(2);
});

test("editar um campo troca só as linhas dele", () => {
  const out = setStepField(SOURCE, 1, "message", "Pode seguir?");
  expect(out).toBe(SOURCE.replace("    message: 'Seguir com {{ steps.ler.output }}?'", "    message: Pode seguir?"));
  // Texto de várias linhas vira bloco `|`; o que o YAML leria diferente vai entre aspas.
  const prompt = setStepField(SOURCE, 0, "prompt", "Leia.\nResuma.");
  expect(readWorkflowDoc(prompt).steps[0]!.fields.prompt!.text).toBe("Leia.\nResuma.");
  expect(prompt).toContain("    prompt: |\n      Leia.\n      Resuma.\n  - id: ok");
  const model = setStepField(SOURCE, 0, "model", "true");
  expect(model).toContain('    model: "true"\n');
  expect(readWorkflowDoc(model).steps[0]!.fields.model!.text).toBe("true");
});

test("campo novo entra no fim do passo; vazio tira o campo", () => {
  const added = setStepField(SOURCE, 1, "when", "{{ inputs.ok }}");
  expect(added).toContain(`    message: 'Seguir com {{ steps.ler.output }}?'\n    when: "{{ inputs.ok }}"\n  # o último`);
  expect(setStepField(added, 1, "when", "")).toBe(SOURCE);
});

test("o campo na linha do traço continua no mesmo passo", () => {
  const out = setStepField(SOURCE, 2, "id", "consertar");
  expect(out).toContain("  - id: consertar\n    agent: codex");
  expect(readWorkflowDoc(out).steps[2]!.id).toBe("consertar");
});

test("o primeiro needs escreve a ordem implícita nos outros passos", () => {
  const out = setStepNeeds(SOURCE, 2, ["ler"]);
  const steps = readWorkflowDoc(out).steps;
  expect(steps.map((s) => s.needs)).toEqual([undefined, ["ler"], ["ler"]]);
  expect(stepEdges(steps).map((e) => [e.source, e.target])).toEqual([[0, 1], [0, 2]]);
  // Sem dependência, no grafo, fica `[]`.
  const none = setStepNeeds(out, 1, []);
  expect(readWorkflowDoc(none).steps[1]!.needs).toEqual([]);
});

test("renomear acerta os needs que citavam o passo", () => {
  const graph = setStepNeeds(SOURCE, 2, ["ler", "ok"]);
  const out = renameStep(graph, 0, "leitura");
  expect(readWorkflowDoc(out).steps.map((s) => s.needs)).toEqual([undefined, ["leitura"], ["leitura", "ok"]]);
});

test("aspas só quando o YAML leria outra coisa", () => {
  expect(inlineScalar("claude")).toBe("claude");
  expect(inlineScalar("gpt-5.5")).toBe("gpt-5.5");
  expect(inlineScalar("10")).toBe('"10"');
  expect(inlineScalar("no")).toBe('"no"');
  expect(inlineScalar("a: b")).toBe('"a: b"');
  expect(inlineScalar("{{ x }}")).toBe('"{{ x }}"');
  expect(inlineScalar("a,b", true)).toBe('"a,b"');
});

test("o caminho do diagnóstico aponta o passo", () => {
  expect(stepOfPath("steps[2].prompt")).toBe(2);
  expect(stepOfPath("limits.max_parallel")).toBeUndefined();
});
