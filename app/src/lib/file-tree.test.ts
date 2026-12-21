import { treeFromPaths } from "@ui-sdk/react/tree";
import { expect, test } from "vitest";
import { ancestors, filterPaths } from "./file-tree";

const paths = ["src/main.rs", "src/lib/git.rs", "docs/README.md", "Cargo.toml"];

test("as pastas de um caminho vêm da raiz para dentro", () => {
  expect(ancestors("a/b/c.ts")).toEqual(["a", "a/b"]);
  expect(ancestors("raiz.md")).toEqual([]);
  expect(ancestors("a//b.ts")).toEqual(["a"]);
});

test("busca vazia devolve tudo sem abrir pastas", () => {
  expect(filterPaths(paths, "  ")).toEqual({ paths, open: [], more: 0 });
});

test("a busca casa todos os termos, sem diferença de maiúsculas, e abre as pastas dos achados", () => {
  expect(filterPaths(paths, "GIT")).toEqual({ paths: ["src/lib/git.rs"], open: ["src", "src/lib"], more: 0 });
  expect(filterPaths(paths, "src rs")).toEqual({ paths: ["src/main.rs", "src/lib/git.rs"], open: ["src", "src/lib"], more: 0 });
  expect(filterPaths(paths, "nada")).toEqual({ paths: [], open: [], more: 0 });
});

test("o limite corta os achados e conta o resto", () => {
  expect(filterPaths(paths, ".", 2)).toEqual({ paths: ["src/main.rs", "src/lib/git.rs"], open: ["src", "src/lib"], more: 2 });
});

test("a árvore do ui-sdk usa as pastas sem barra no fim, como as que abrimos", () => {
  const tree = treeFromPaths(filterPaths(paths, "git").paths);
  expect(tree[0]?.value).toBe("src");
  expect(tree[0]?.children?.[0]?.value).toBe("src/lib");
  expect(tree[0]?.children?.[0]?.children?.[0]?.value).toBe("src/lib/git.rs");
});
