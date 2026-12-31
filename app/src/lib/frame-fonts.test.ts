import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { frameFontCss } from "./frame-fonts";

class Face {
  cssText: string;
  style: { getPropertyValue: (name: string) => string };
  constructor(values: Record<string, string>) {
    this.style = { getPropertyValue: (name) => values[name] ?? "" };
    this.cssText = `@font-face { ${Object.entries(values).map(([name, value]) => `${name}: ${value};`).join(" ")} }`;
  }
}
const face = (family: string, file: string, style = "normal") =>
  new Face({ "font-family": `"${family}"`, "font-style": style, src: `url("${file}") format("woff2")`, "unicode-range": "U+0-FF" });
const sheet = (rules: Face[], href = "http://app/assets/index.css") => ({ href, cssRules: rules });
const blocked = { href: "http://fora/x.css", get cssRules(): never { throw new DOMException("outra origem", "SecurityError"); } };

beforeEach(() => {
  vi.stubGlobal("CSSFontFaceRule", Face);
  vi.stubGlobal("CSSImportRule", class {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const sheets = (...list: unknown[]) => vi.spyOn(document, "styleSheets", "get").mockReturnValue(list as unknown as StyleSheetList);

test("embute os arquivos da primeira família que o app traz, sem itálico, e só busca uma vez", async () => {
  sheets(blocked, sheet([face("Geist Variable", "./geist.woff2"), face("Geist Variable", "./geist-italic.woff2", "italic"), face("Outra", "./outra.woff2")]));
  const get = vi.fn(async (_url: string) => new Response(new Uint8Array([1, 2, 3])));
  vi.stubGlobal("fetch", get);
  const css = await frameFontCss('"Instalada", "Geist Variable", sans-serif');
  expect(css).toContain('url("data:font/woff2;base64,AQID")');
  expect(css).toContain("unicode-range: U+0-FF");
  expect(css).not.toContain("geist.woff2");
  await frameFontCss('"Instalada", "Geist Variable", sans-serif');
  expect(get.mock.calls).toEqual([["http://app/assets/geist.woff2"]]);
});

test("sem o arquivo, fica a fonte do sistema, e o próximo painel tenta de novo", async () => {
  sheets(sheet([face("Falha", "./falha.woff2")]));
  const get = vi.fn(async (_url: string) => new Response("", { status: 404 }));
  vi.stubGlobal("fetch", get);
  expect(await frameFontCss("Falha")).toBe("");
  expect(await frameFontCss("Falha")).toBe("");
  expect(get).toHaveBeenCalledTimes(2);
});
