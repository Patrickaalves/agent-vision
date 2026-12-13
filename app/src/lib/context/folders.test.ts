import { expect, test } from "vitest";
import { projectFolders } from "./folders";

test("extrai todos os diretórios ancestrais aninhados com barra final em ordem determinística", () => {
  const files = [
    "crates/core/src/git.rs",
    "app/src/lib/context/folders.ts",
    "README.md",
  ];

  expect(projectFolders(files)).toEqual([
    "app/",
    "app/src/",
    "app/src/lib/",
    "app/src/lib/context/",
    "crates/",
    "crates/core/",
    "crates/core/src/",
  ]);
});

test("não gera duplicatas com vários arquivos na mesma árvore ou repetidos no índice", () => {
  const files = [
    "src/lib/a.ts",
    "src/lib/deep/b.ts",
    "src/lib/deep/c.ts",
    "src/lib/a.ts",
    "src/index.ts",
    "src/components/Button.tsx",
  ];

  expect(projectFolders(files)).toEqual([
    "src/",
    "src/components/",
    "src/lib/",
    "src/lib/deep/",
  ]);
});

test("ignora arquivos na raiz e nunca devolve a própria raiz", () => {
  expect(projectFolders([])).toEqual([]);
  expect(projectFolders(["README.md", "Cargo.toml", ".gitignore"])).toEqual([]);
  expect(
    projectFolders(["", "/", "./", "./README.md", "/Cargo.toml", "./src/main.ts", "/docs/guia.md"]),
  ).toEqual(["docs/", "src/"]);
});

test("preserva espaços e pontos nos nomes das pastas", () => {
  const files = [
    "docs/guia rapido/parte 1/intro.md",
    " pasta /sub pasta/arquivo.txt",
    ".github/workflows/ci.yml",
    "packages/app.v2/src/index.ts",
    "v1.0/dir./nota.md",
    "..cache/dados.json",
  ];

  expect(projectFolders(files)).toEqual([
    " pasta /",
    " pasta /sub pasta/",
    "..cache/",
    ".github/",
    ".github/workflows/",
    "docs/",
    "docs/guia rapido/",
    "docs/guia rapido/parte 1/",
    "packages/",
    "packages/app.v2/",
    "packages/app.v2/src/",
    "v1.0/",
    "v1.0/dir./",
  ]);
});

test("usa apenas o separador do índice (/) sem dividir barra invertida", () => {
  expect(projectFolders(["pasta\\arquivo.ts", "src/a\\b/c.ts"])).toEqual([
    "src/",
    "src/a\\b/",
  ]);
});

test("lida com índice grande sem duplicar ancestrais", () => {
  const files: string[] = [];
  for (let i = 0; i < 100; i++) {
    const top = `pkg-${String(i).padStart(3, "0")}`;
    for (let j = 0; j < 10; j++) {
      const sub = `mod-${j}`;
      for (let k = 0; k < 20; k++) {
        files.push(`${top}/${sub}/file-${k}.ts`);
      }
    }
  }

  const folders = projectFolders(files);
  expect(folders).toHaveLength(1100);
  expect(new Set(folders).size).toBe(1100);
  expect(folders[0]).toBe("pkg-000/");
  expect(folders.at(-1)).toBe("pkg-099/mod-9/");
  expect(folders.every((folder) => folder.endsWith("/"))).toBe(true);
});
