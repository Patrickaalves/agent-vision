import { expect, test } from "vitest";
import { languageOf, parseAssociations, type LanguagePoint } from "./file-language";

// Um recorte do registro do Monaco, na ordem dele.
const registered: LanguagePoint[] = [
  { id: "plaintext", extensions: [".txt"] },
  { id: "json", extensions: [".json"] },
  { id: "java", extensions: [".java"] },
  { id: "dockerfile", extensions: [".dockerfile"], filenames: ["Dockerfile"] },
  { id: "html", extensions: [".html"] },
  { id: "liquid", extensions: [".liquid", ".html.liquid"] },
  { id: "ini", extensions: [".ini"], filenames: [".editorconfig"] },
  { id: "php", extensions: [".php"] },
  { id: "shell", extensions: [".sh"] },
  { id: "python", extensions: [".py"], firstLine: "^#!/.*\\bpython[0-9.-]*\\b" },
];
const of = (path: string, first = "", associations = "") => languageOf(path, first, registered, associations);

test("nome exato, padrão de nome e a extensão mais longa, sem diferenciar maiúsculas", () => {
  expect(of("a/Dockerfile")).toBe("dockerfile");
  expect(of("Dockerfile.dev")).toBe("dockerfile");
  expect(of("src/Main.JAVA")).toBe("java");
  expect(of("tema.html.liquid")).toBe("liquid");
  expect(of(".editorconfig")).toBe("ini");
});

test("os arquivos comuns que o Monaco não conhece ganham cor", () => {
  expect(["Cargo.toml", ".env.local", "build.gradle", "Jenkinsfile", "App.vue", "tsconfig.jsonc", ".zshrc"].map((p) => of(p)))
    .toEqual(["ini", "ini", "java", "java", "html", "json", "shell"]);
});

test("sem nome nem extensão conhecidos, vale a primeira linha", () => {
  expect(of("bin/rodar", "#!/usr/bin/env python3")).toBe("python");
  expect(of("bin/rodar", "#!/bin/bash")).toBe("shell");
  expect(of("notas", "python é legal")).toBe("plaintext");
  expect(of("a.java", "#!/bin/bash")).toBe("java");
});

test("a associação do usuário vence, e a que cita uma linguagem que não existe é ignorada", () => {
  expect(of("a.inc", "", "*.inc: php")).toBe("php");
  expect(of("Main.java", "", "*.java: nada, Main.*: python")).toBe("python");
  expect(of("conf/regras.txt", "", "conf/*.txt: ini")).toBe("ini");
  expect(of("a.java", "", "*.java: nada")).toBe("java");
  expect(parseAssociations("sem dois pontos, : php, a: ")).toEqual([]);
});
