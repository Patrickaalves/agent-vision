import { describe, expect, test } from "vitest";
import type { AppCatalogEntry, InstalledApp } from "@/api";
import { NO_FILTERS, appsPerSource, compareSemver, filterApps, installedState, updateFor } from "@/lib/app-store";

const entry = (app: string, extra: Partial<AppCatalogEntry> = {}): AppCatalogEntry => ({
  source: "loja", trust: "community", app, summary: "", tags: [], types: ["skill"], versions: [], ...extra,
});

describe("loja: versões", () => {
  test("compara SemVer com pré-lançamento", () => {
    expect(compareSemver("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0", "1.0.0-beta.2")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-beta.10", "1.0.0-beta.2")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0+abc", "1.0.0")).toBe(0);
    expect(compareSemver("x", "1.0.0")).toBeLessThan(0);
  });

  test("atualização só quando a do catálogo é mais nova", () => {
    expect(updateFor(entry("a", { latest: "2.0.0", installed: { id: "i", version: "1.0.0" } }))).toBe("2.0.0");
    expect(updateFor(entry("a", { latest: "1.0.0", installed: { id: "i", version: "1.0.0" } }))).toBeUndefined();
    expect(updateFor(entry("a", { latest: "2.0.0" }))).toBeUndefined();
  });
});

describe("loja: filtros e ordem", () => {
  const apps = [
    entry("zeta", { summary: "github", trust: "official", source: "official" }),
    entry("github", { types: ["mcp"] }),
    entry("alfa", { tags: ["GitHub"], source: "outra", trust: "trusted" }),
  ];

  test("relevância põe o id exato primeiro", () => {
    expect(filterApps(apps, { ...NO_FILTERS, query: "github" }, "relevance").map((a) => a.app)).toEqual(["github", "zeta", "alfa"]);
  });

  test("ordena por nome e por fonte", () => {
    expect(filterApps(apps, NO_FILTERS, "name").map((a) => a.app)).toEqual(["alfa", "github", "zeta"]);
    expect(filterApps(apps, NO_FILTERS, "source").map((a) => a.source)).toEqual(["loja", "official", "outra"]);
  });

  test("filtra por tipo, fonte e confiança", () => {
    expect(filterApps(apps, { ...NO_FILTERS, type: "mcp" }, "name").map((a) => a.app)).toEqual(["github"]);
    expect(filterApps(apps, { ...NO_FILTERS, source: "outra" }, "name").map((a) => a.app)).toEqual(["alfa"]);
    expect(filterApps(apps, { ...NO_FILTERS, trust: "trusted" }, "name").map((a) => a.app)).toEqual(["alfa", "zeta"]);
  });

  test("conta os apps de cada fonte", () => {
    expect(appsPerSource(apps)).toEqual({ official: 1, loja: 1, outra: 1 });
  });
});

describe("loja: estado do instalado", () => {
  const installed = { source: "loja", app: "a", version: "1.0.0" } as InstalledApp;
  const ok = [{ name: "loja", trust: "community" as const, warnings: [], from_cache: false }];
  test("atualização, em dia, fora do catálogo e sem conferir", () => {
    expect(installedState(installed, [entry("a", { latest: "1.1.0" })], ok)).toEqual({ kind: "update", version: "1.1.0" });
    expect(installedState(installed, [entry("a", { latest: "1.0.0" })], ok)).toEqual({ kind: "current" });
    expect(installedState(installed, [], ok)).toEqual({ kind: "gone" });
    expect(installedState(installed, [], [{ ...ok[0]!, error: "fora" }])).toEqual({ kind: "unchecked" });
  });
});
