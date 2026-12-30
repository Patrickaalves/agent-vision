import { expect, test } from "vitest";
import { anchorOf, markdownPage, relativeFiles, resolveFrom } from "./markdown-file";

test("o caminho parte da pasta do arquivo e não sai da raiz", () => {
  const from = "docs/guias/a.md";
  expect(resolveFrom(from, "b.md#parte")).toBe("docs/guias/b.md");
  expect(resolveFrom(from, "../img/tela%201.png")).toBe("docs/img/tela 1.png");
  expect(resolveFrom(from, "/README.md")).toBe("README.md");
  for (const url of ["../../../etc/passwd", "https://a.com/x", "//a.com/x", "mailto:a@b.c", "javascript:alert(1)", "#parte", "./../.."]) {
    expect(resolveFrom(from, url), url).toBeNull();
  }
});

test("a âncora segue o GitHub e o cabeçalho YAML vira bloco de código", () => {
  expect(anchorOf("Provas e como reproduzir")).toBe("provas-e-como-reproduzir");
  expect(anchorOf("Decisão: `v2` (rápida)")).toBe("decisão-v2-rápida");
  expect(markdownPage("\uFEFF---\ntitle: a\n---\n# Oi\n")).toBe("~~~~yaml\ntitle: a\n~~~~\n\n# Oi\n");
  expect(markdownPage("texto\n\n---\n\nfim")).toBe("texto\n\n---\n\nfim");
});

test("links e imagens relativos mudam, os de fora não", () => {
  const link = (url: string) => ({ type: "link", url, children: [] as never[], data: undefined as unknown });
  const [file, anchor, web] = [link("b.md#L12"), link("#provas"), link("https://a.com")];
  const image = { type: "image", url: "../x y.png" };
  const html = { type: "html", value: '<img width="9" src="c.png"><a href="d"><a id="p"></a>' };
  relativeFiles("docs/a.md")({ children: [file, anchor, web, image, html] } as never);
  expect(file.data).toEqual({ hName: "av-file", hProperties: { path: "docs/b.md", line: "12" } });
  expect(anchor.data).toEqual({ hName: "av-file", hProperties: { path: "#provas" } });
  expect(web.data).toBeUndefined();
  expect([image.url, html.value]).toEqual(["/x%20y.png", '<img width="9" src="/docs/c.png"><a href="d"><span id="p"></span></a>']);
});
