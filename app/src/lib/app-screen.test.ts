import { describe, expect, test } from "vitest";
import { asText, evalWhen, linkAllowed, renderTemplate, resolvePath, rowsOf } from "@/lib/app-screen";

const scope = {
  data: { repos: [{ nome: "api" }, { nome: "web" }], vazio: [], ligado: true, n: 0, obj: { a: 1 } },
  app: { name: "Exemplo", version: "1.2.0" },
  config: { org: "acme" },
};

describe("telas de apps: caminhos e textos", () => {
  test("resolve caminhos só das raízes permitidas", () => {
    expect(resolvePath("data.repos.1.nome", scope)).toBe("web");
    expect(resolvePath("app.version", scope)).toBe("1.2.0");
    expect(resolvePath("window.location", scope)).toBeUndefined();
    expect(resolvePath("row.nome", scope)).toBeUndefined();
    expect(resolvePath("row.nome", { ...scope, row: { nome: "x" } }, true)).toBe("x");
  });

  test("não segue protótipo nem chave herdada", () => {
    expect(resolvePath("data.__proto__", scope)).toBeUndefined();
    expect(resolvePath("data.constructor", scope)).toBeUndefined();
    expect(resolvePath("data.toString", scope)).toBeUndefined();
    expect(resolvePath("data.repos.length", scope)).toBeUndefined();
    expect(renderTemplate("{{ data.constructor.name }}", scope)).toBe("");
  });

  test("interpola como texto puro e recusa o malformado", () => {
    expect(renderTemplate("Versão {{app.version}} de {{ config.org }}", scope)).toBe("Versão 1.2.0 de acme");
    expect(renderTemplate("{{data.obj}}|{{data.repos}}|{{data.nada}}", scope)).toBe("||");
    expect(renderTemplate("{{ data.a", scope)).toBe("");
    expect(renderTemplate("fim }}", scope)).toBe("");
    const markup = { data: { x: "<img src=x onerror=alert(1)>" } };
    expect(renderTemplate("{{data.x}}", markup)).toBe("<img src=x onerror=alert(1)>");
    expect(asText(Number.NaN)).toBe("");
  });

  test("condições: só caminho, negação e comparação com valor entre aspas", () => {
    expect(evalWhen(undefined, scope)).toBe(true);
    expect(evalWhen("data.ligado", scope)).toBe(true);
    expect(evalWhen("!data.vazio", scope)).toBe(true);
    expect(evalWhen("data.n", scope)).toBe(false);
    expect(evalWhen("config.org == 'acme'", scope)).toBe(true);
    expect(evalWhen("config.org != \"acme\"", scope)).toBe(false);
    expect(evalWhen("config.org == acme", scope)).toBe(false);
    expect(evalWhen("alert(1)", scope)).toBe(false);
  });

  test("linhas de tabela só de listas", () => {
    expect(rowsOf("data.repos", scope)).toHaveLength(2);
    expect(rowsOf("data.obj", scope)).toEqual([]);
  });
});

describe("telas de apps: links", () => {
  const hosts = ["github.com", "*.exemplo.com"];
  test("aceita https para host declarado", () => {
    expect(linkAllowed("https://github.com/acme", hosts)).toBe(true);
    expect(linkAllowed("https://docs.exemplo.com/a?b=1", hosts)).toBe(true);
  });

  test.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://github.com",
    "https://github.com.evil.com",
    "https://evil.com/github.com",
    "https://user:pw@github.com",
    "https://github.com@evil.com",
    "https://exemplo.com",
    "https://{{data.x}}",
    " https://github.com",
    "https://git\nhub.com",
    "//github.com",
  ])("recusa %s", (url) => {
    expect(linkAllowed(url, hosts)).toBe(false);
  });
});
