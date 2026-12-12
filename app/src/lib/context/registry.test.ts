import { expect, test } from "vitest";
import { contextGroups } from "./registry";

test("a busca encontra a pasta exata mesmo entre muitos prefixos mais curtos", () => {
  const folders = ["lib1/", "lib2/", "lib3/", "lib4/", "lib5/", "src/components/lib/"];
  const groups = contextGroups({ files: ["lib.ts"], folders }, "lib");
  expect(groups.map(group => group.id)).toEqual(["folders", "files"]);
  expect(groups[0].items[0].choice).toEqual({ kind: "path", path: "src/components/lib/" });
  expect(groups[1].items[0].choice).toEqual({ kind: "path", path: "lib.ts" });
});

test("a barra final diferencia uma pasta do arquivo com o mesmo nome em outro caminho", () => {
  const groups = contextGroups({ files: ["lib"], folders: ["src/lib/"] }, "lib/");
  expect(groups.map(group => group.id)).toEqual(["folders"]);
});

test("Enter mantém o arquivo à frente de uma pasta que só combina por letras soltas", () => {
  const scope = { files: ["app/src/api.ts"], folders: ["app/src/lib/"] };
  for (const query of ["api", ""]) {
    expect(contextGroups(scope, query)[0].items[0].choice).toEqual({ kind: "path", path: "app/src/api.ts" });
  }
});
