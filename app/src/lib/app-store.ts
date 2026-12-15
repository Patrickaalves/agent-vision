// Regras puras da tela Apps (Descobrir, Instalados e Fontes): ordem das versões, se há atualização, filtros e ordem.
// O daemon decide o que instala; aqui só se mostra.
import type { AppCatalogEntry, AppSourceState, InstalledApp, TrustLevel } from "@/api";

/** Compara duas versões SemVer (`1.2.3`, `1.2.3-beta.1`); o `build` não conta. Texto que não é SemVer fica por último. */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
    return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] } : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn && Number(p) !== Number(q)) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** A versão nova que o catálogo oferece para o que está instalado, ou `undefined`. */
export function updateFor(entry: AppCatalogEntry | undefined): string | undefined {
  if (!entry?.installed || !entry.latest) return undefined;
  return compareSemver(entry.latest, entry.installed.version) > 0 ? entry.latest : undefined;
}

export type AppSort = "relevance" | "name" | "source";
export type TrustFilter = "all" | "trusted";

export interface DiscoverFilters {
  query: string;
  type: string;
  source: string;
  trust: TrustFilter;
}

export const NO_FILTERS: DiscoverFilters = { query: "", type: "all", source: "all", trust: "all" };

export function hasFilters(f: DiscoverFilters): boolean {
  return f.query.trim() !== "" || f.type !== "all" || f.source !== "all" || f.trust !== "all";
}

const TRUST_ORDER: Record<TrustLevel, number> = { official: 0, trusted: 1, community: 2 };

/** Pontua o quanto o app combina com a busca: id exato, começo do id, id, resumo, etiqueta. */
function score(entry: AppCatalogEntry, needle: string): number {
  if (!needle) return 0;
  if (entry.app === needle) return 5;
  if (entry.app.startsWith(needle)) return 4;
  if (entry.app.includes(needle)) return 3;
  if (entry.summary.toLowerCase().includes(needle)) return 2;
  return entry.tags.some((t) => t.toLowerCase().includes(needle)) ? 1 : 0;
}

/** Filtra e ordena o catálogo. Relevância: o que combina mais com a busca, depois a confiança da fonte e o nome. */
export function filterApps(apps: readonly AppCatalogEntry[], f: DiscoverFilters, sort: AppSort): AppCatalogEntry[] {
  const needle = f.query.trim().toLowerCase();
  const kept = apps.filter((e) =>
    (!needle || score(e, needle) > 0)
    && (f.type === "all" || e.types.includes(f.type))
    && (f.source === "all" || e.source === f.source)
    && (f.trust === "all" || e.trust !== "community"));
  const byName = (a: AppCatalogEntry, b: AppCatalogEntry) => a.app.localeCompare(b.app) || a.source.localeCompare(b.source);
  return [...kept].sort((a, b) => {
    if (sort === "name") return byName(a, b);
    if (sort === "source") return a.source.localeCompare(b.source) || byName(a, b);
    return score(b, needle) - score(a, needle) || TRUST_ORDER[a.trust] - TRUST_ORDER[b.trust] || byName(a, b);
  });
}

/** O estado de um app instalado diante do catálogo. */
export type InstalledState = { kind: "update"; version: string } | { kind: "current" } | { kind: "unchecked" } | { kind: "gone" };

export function installedState(app: InstalledApp, apps: readonly AppCatalogEntry[], sources: readonly AppSourceState[]): InstalledState {
  const source = sources.find((s) => s.name === app.source);
  const entry = apps.find((e) => e.source === app.source && e.app === app.app);
  if (!source || source.error) return { kind: "unchecked" };
  if (!entry) return { kind: "gone" };
  const latest = entry.latest;
  if (latest && compareSemver(latest, app.version) > 0) return { kind: "update", version: latest };
  return { kind: "current" };
}

/** Quantos apps cada fonte trouxe no catálogo. */
export function appsPerSource(apps: readonly AppCatalogEntry[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of apps) out[e.source] = (out[e.source] ?? 0) + 1;
  return out;
}
