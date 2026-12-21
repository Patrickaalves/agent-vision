import { expect, test } from "vitest";
import { fillPrompt, folderSlug, knownInputs, linkedItem, parseLinks } from "./cases";
import type { CaseView } from "@/api";

test("lê números soltos, com prefixo e endereços, sem repetir", () => {
  expect(parseLinks("12, AB#34 #56\nhttps://dev.azure.com/o/p/_workitems/edit/78 12 texto v2")).toEqual([
    { provider: null, id: "12", url: "" },
    { provider: null, id: "34", url: "" },
    { provider: null, id: "56", url: "" },
    { provider: null, id: "78", url: "https://dev.azure.com/o/p/_workitems/edit/78" },
  ]);
});

test("o mesmo número em outro repositório não conta como trazido", () => {
  const cases = [{ links: [{ provider: "github", id: "1", url: "https://github.com/a/b/issues/1" }] }] as CaseView[];
  expect(linkedItem(cases, "github", "1", "https://github.com/a/b/issues/1")).toBeDefined();
  expect(linkedItem(cases, "github", "1", "https://github.com/a/c/issues/1")).toBeUndefined();
});

const item = (patch: Partial<CaseView>) => ({ title: "PoC de cache", goal: "", details: [], path: null, links: [], ...patch }) as CaseView;

test("o pedido sugerido não deixa sobra do que o chamado não tem", () => {
  const prompt = "Analise {title} ({items}). {goal} Grave em {folder}/resumo.md.";
  expect(fillPrompt(prompt, item({}), "1-analise")).toBe("Analise PoC de cache. Grave em resumo.md.");
  expect(fillPrompt(prompt, item({ path: "/c/1", goal: "Cabe?", links: [{ provider: null, id: "1", url: "" }] }), ""))
    .toBe("Analise PoC de cache (#1). Cabe? Grave em /c/1/resumo.md.");
});

test("entradas são reconhecidas pelo nome, com ou sem acento", () => {
  const known = knownInputs(item({ path: "/c/1" }), "histórico");
  expect(["Título", "pasta", "contexto", "outra", "objetivo"].map(known)).toEqual(["PoC de cache", "/c/1", "histórico", undefined, undefined]);
  expect(folderSlug("  Análise: cache & sessão ")).toBe("analise-cache-sessao");
});
