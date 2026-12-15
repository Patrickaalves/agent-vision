// As regras puras das telas de apps (o renderizador em `components/apps/ScreenRenderer.tsx`). O daemon já conferiu a
// tela (`av_core::apps::screen`); aqui a regra se repete para o desenho nunca depender só disso:
// - texto só por `{{caminho}}` (data, app, config e, na tabela, row), sem expressão; o resultado é texto puro;
// - condição só por `caminho`, `!caminho`, `caminho == 'x'` e `caminho != 'x'`; o que não se entende vale FALSO;
// - link só `https://`, sem usuário e senha, para um host que o app declarou.

/** O escopo que a tela pode citar. */
export type ScreenScope = Record<string, unknown>;

const PART = /^[A-Za-z0-9_-]{1,64}$/;
const ROOTS = ["data", "app", "config"];
/** Nomes que nunca são seguidos, mesmo que apareçam num dado. */
const BLOCKED = new Set(["__proto__", "prototype", "constructor"]);

/** O valor do caminho no escopo; `undefined` se o caminho não vale ou não existe. Só segue chaves próprias. */
export function resolvePath(path: string, scope: ScreenScope, row = false): unknown {
  const parts = path.trim().split(".");
  const root = parts[0] ?? "";
  if (!(ROOTS.includes(root) || (row && root === "row"))) return undefined;
  let current: unknown = scope;
  for (const part of parts) {
    if (!PART.test(part) || BLOCKED.has(part)) return undefined;
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(part)) return undefined;
      current = current[Number(part)];
    } else if (current !== null && typeof current === "object") {
      if (!Object.prototype.hasOwnProperty.call(current, part)) return undefined;
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Um valor como texto: texto, número e verdadeiro/falso; lista, mapa e ausência viram vazio. */
export function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return "";
}

/** Preenche os `{{caminho}}`. Um texto malformado vira vazio (o daemon já o teria recusado). */
export function renderTemplate(template: string | null | undefined, scope: ScreenScope, row = false): string {
  if (!template) return "";
  let out = "";
  let rest = template;
  for (;;) {
    const start = rest.indexOf("{{");
    if (start < 0) break;
    const end = rest.indexOf("}}", start + 2);
    if (end < 0) return "";
    out += rest.slice(0, start) + asText(resolvePath(rest.slice(start + 2, end), scope, row));
    rest = rest.slice(end + 2);
  }
  if (rest.includes("}}")) return "";
  return out + rest;
}

function literal(text: string): unknown {
  const t = text.trim();
  if (t.length >= 2 && ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"')))) return t.slice(1, -1);
  if (t === "true") return true;
  if (t === "false") return false;
  if (t !== "" && Number.isFinite(Number(t))) return Number(t);
  return undefined;
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === "object") return Object.keys(value).length > 0;
  return value !== undefined && value !== null && value !== false && value !== "" && value !== 0;
}

/** A condição `when`: ausente vale verdadeiro; o que não se entende vale falso. */
export function evalWhen(when: string | null | undefined, scope: ScreenScope): boolean {
  if (when === undefined || when === null || when.trim() === "") return true;
  for (const op of ["==", "!="] as const) {
    const at = when.indexOf(op);
    if (at < 0) continue;
    const expected = literal(when.slice(at + 2));
    if (expected === undefined) return false;
    const got = resolvePath(when.slice(0, at), scope);
    const same = typeof expected === "string" ? asText(got) === expected : got === expected;
    return op === "==" ? same : !same;
  }
  const text = when.trim();
  return text.startsWith("!") ? !truthy(resolvePath(text.slice(1), scope)) : truthy(resolvePath(text, scope));
}

/** O link vale: `https://`, sem credencial, com o host num dos `hosts` (exato, ou subdomínio de `*.host`). */
export function linkAllowed(url: string, hosts: readonly string[]): boolean {
  if (url.includes("{{") || /[\s\u0000-\u001f\u007f]/.test(url) || !url.startsWith("https://")) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || !/^[a-z0-9.-]+$/.test(host)) return false;
  return hosts.some((grant) => {
    const g = grant.trim().toLowerCase().split(":")[0] ?? "";
    return g.startsWith("*.") ? host.endsWith(`.${g.slice(2)}`) : host === g;
  });
}

/** As linhas de uma tabela: só listas; cada linha é o que ela tem (mapa ou valor). */
export function rowsOf(path: string, scope: ScreenScope): unknown[] {
  const value = resolvePath(path, scope);
  return Array.isArray(value) ? value : [];
}
