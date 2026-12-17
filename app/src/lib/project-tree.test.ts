import { expect, test } from "vitest";
import { folderItems, folderTree, type FolderNode } from "./project-tree";

const tree = (...paths: string[]) =>
  folderTree(paths.map((path) => ({ item: path, path, name: path.split(/[\\/]/).pop()! })), "pt-BR");

/** A árvore em texto: pasta com `/`, a própria pasta com `=`, dois espaços por nível. */
function draw(node: FolderNode<string>, pad = ""): string[] {
  const last = (path: string) => path.split(/[\\/]/).pop()!;
  return [
    ...node.own.map((p) => `${pad}=${last(p)}`),
    ...node.folders.flatMap((f) => [`${pad}${f.name}/`, ...draw(f, `${pad}  `)]),
    ...node.items.map((p) => pad + last(p)),
  ];
}

test("projetos na mesma pasta são uma lista", () => {
  expect(draw(tree("/home/eu/b", "/home/eu/a"))).toEqual(["a", "b"]);
  expect(draw(tree("/home/eu/a"))).toEqual(["a"]);
  expect(draw(tree())).toEqual([]);
});

test("muitas camadas viram pastas, e o caminho de uma pasta só vira uma linha", () => {
  const root = tree(
    "/d/trabalho/azure/pedidos/backend/events",
    "/d/trabalho/azure/pedidos/backend/api-hub",
    "/d/trabalho/azure/pedidos/frontend/events",
    "/d/trabalho/azure/devops/k8s/manifests",
    "/d/pessoal/agent-vision",
  );
  expect(root.path).toBe("/d");
  expect(draw(root)).toEqual([
    "pessoal/",
    "  agent-vision",
    "trabalho / azure/",
    "  devops / k8s/",
    "    manifests",
    "  pedidos/",
    "    backend/",
    "      api-hub",
    "      events",
    "    frontend/",
    "      events",
  ]);
  expect(root.folders[1].path).toBe("/d/trabalho/azure");
  expect(folderItems(root.folders[1])).toHaveLength(4);
});

test("o projeto que contém outros fica no começo da própria pasta", () => {
  expect(draw(tree("/home/Documentos", "/home/Documentos/a/x", "/home/Documentos/b/y"))).toEqual([
    "=Documentos", "a/", "  x", "b/", "  y",
  ]);
  expect(draw(tree("/d/mono", "/d/mono/api", "/d/outro"))).toEqual(["mono/", "  =mono", "  api", "outro"]);
});

test("nomes parecidos não se misturam, e no Windows maiúsculas não separam pastas", () => {
  expect(draw(tree("/d/ab/x", "/d/a/y"))).toEqual(["a/", "  y", "ab/", "  x"]);
  expect(draw(tree("C:\\Dev\\web\\x", "c:\\dev\\Web\\y", "C:\\dev\\api\\z"))).toEqual(["api/", "  z", "web/", "  x", "  y"]);
  expect(tree("C:\\dev\\web\\x", "C:\\dev\\api\\z").folders[0].path).toBe("c:\\dev\\api");
});
