// O «Novo workflow», o duplicar e os filtros da Biblioteca: regras puras, sem React (os testes ao lado as cobrem). Quem
// decide de verdade é o daemon: ele recusa nome inválido e nunca substitui um workflow que já existe.
import type { WorkflowEntry, WorkflowScope } from "@/api";

/** O nome de um workflow (o do arquivo): minúsculas, dígitos e hífen, começando por letra ou dígito, até 64. */
export const WORKFLOW_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type NameProblem = "empty" | "invalid" | "taken";

/** O que impede o nome; `taken` quando já há workflow com ele no mesmo lugar. */
export function nameProblem(name: string, taken: readonly string[] = []): NameProblem | null {
  if (name === "") return "empty";
  if (!WORKFLOW_NAME.test(name)) return "invalid";
  if (taken.includes(name)) return "taken";
  return null;
}

/** Um nome válido e curto tirado de um texto livre: sem acento, com hífen, até 40 letras e sem cortar palavra. */
export function suggestName(text: string): string {
  const full = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (full.length <= 40) return full;
  const end = full.lastIndexOf("-", 40);
  return full.slice(0, end > 0 ? end : 40);
}

/** O nome da cópia: `<nome>-copia`, ou com um número quando esse já existe. */
export function copyName(name: string, taken: readonly string[]): string {
  const base = `${name.slice(0, 57).replace(/-+$/, "")}-copia`;
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const next = `${base}-${n}`;
    if (!taken.includes(next)) return next;
  }
}

/** Os nomes que já existem no lugar `scope` (onde criar recusaria); na lista de todos, só os do `project`. */
export function namesIn(entries: readonly Pick<WorkflowEntry, "name" | "scope" | "project">[], scope: WorkflowScope, project?: string): string[] {
  return entries.filter((e) => e.scope === scope && (scope === "global" || !project || !e.project || e.project === project)).map((e) => e.name);
}

// --- Filtros da Biblioteca -------------------------------------------------------------------------------------------

export type LibraryOrigin = "all" | "project" | "global";
/** `ready`: pode rodar; `approval`: espera ou precisa de aprovação; `problems`: tem erro que impede de rodar. */
export type LibrarySituation = "all" | "ready" | "approval" | "problems";
export type LibraryFilter = { query: string; origin: LibraryOrigin; situation: LibrarySituation };

export const LIBRARY_ORIGINS: readonly LibraryOrigin[] = ["all", "project", "global"];
export const LIBRARY_SITUATIONS: readonly LibrarySituation[] = ["all", "ready", "approval", "problems"];
export const NO_FILTER: LibraryFilter = { query: "", origin: "all", situation: "all" };

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function situationOf(entry: Pick<WorkflowEntry, "errors" | "approval">): Exclude<LibrarySituation, "all"> | "refused" {
  if (entry.errors.length > 0) return "problems";
  if (entry.approval.state === "approved") return "ready";
  if (entry.approval.state === "refused") return "refused";
  return "approval";
}

/** Os workflows que casam com a busca (nome, título ou descrição, sem acento), a origem e a situação. */
export function filterLibrary<T extends WorkflowEntry>(entries: readonly T[], filter: LibraryFilter): T[] {
  const query = fold(filter.query.trim());
  return entries.filter((e) => {
    if (filter.origin !== "all" && e.scope !== filter.origin) return false;
    if (filter.situation !== "all" && situationOf(e) !== filter.situation) return false;
    if (!query) return true;
    return [e.name, e.title ?? "", e.description ?? ""].some((text) => fold(text).includes(query));
  });
}

export const isFiltered = (filter: LibraryFilter) =>
  filter.query.trim() !== "" || filter.origin !== "all" || filter.situation !== "all";
