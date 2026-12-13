import { expect, test } from "vitest";
import { insertReference, rankFiles, typedMention } from "@/lib/file-match";

const files = ["src/components/Board.tsx", "src/lib/board.ts", "README.md", "app/src/deep/x/boards.css", "docs/guia.md"];

test("ranqueia pelo nome antes do caminho e aceita letras na ordem", () => {
  expect(rankFiles(files, "board")).toEqual(["src/lib/board.ts", "src/components/Board.tsx", "app/src/deep/x/boards.css"]);
  expect(rankFiles(files, "gmd")).toEqual(["docs/guia.md"]);
  expect(rankFiles(files, "", 2)).toEqual(["README.md", "docs/guia.md"]);
});

test("@ digitado depois de espaço vira menção; no meio de palavra, não", () => {
  expect(typedMention("veja ", "veja @")).toBe(5);
  expect(typedMention("", "@")).toBe(0);
  expect(typedMention("email", "email@")).toBeNull();
  expect(typedMention("ab", "abc")).toBeNull();
});

test("insere a referência no lugar do @ ou no cursor", () => {
  expect(insertReference("veja @ agora", "src/a.ts", { mention: 5 })).toEqual({ text: "veja @src/a.ts  agora", caret: 15 });
  expect(insertReference("veja", "b.md", { caret: 4 })).toEqual({ text: "veja @b.md ", caret: 11 });
});

test("uma correspondência exata no fim do índice desloca o último resultado do menu", () => {
  const paths = ["abc.ts", "aba.ts", "abb.ts", "ab"];
  expect(rankFiles(paths, "ab", 2)).toEqual(["ab", "aba.ts"]);
  expect(rankFiles(paths, "", 0)).toEqual([]);
});
