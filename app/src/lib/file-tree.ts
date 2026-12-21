// A árvore de arquivos montada a partir de uma lista de caminhos relativos com `/` (o índice do projeto,
// `GET /api/projects/{id}/file-index`, ou os arquivos de um chamado). A árvore em si sai do `treeFromPaths` do
// ui-sdk; aqui ficam o filtro e as pastas a abrir.

/** Pastas que contêm o caminho, da raiz para dentro: `a/b/c.ts` → `["a", "a/b"]`. */
export function ancestors(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

export interface FilteredPaths {
  /** Os caminhos que casam, na ordem da lista, até o limite. */
  paths: string[];
  /** As pastas que levam a eles, para a árvore mostrar os achados abertos. */
  open: string[];
  /** Quantos casaram além do limite. */
  more: number;
}

/**
 * Os caminhos que têm todos os termos da busca (sem diferença de maiúsculas). Busca vazia devolve tudo, sem pastas
 * abertas. Um limite segura a árvore quando a busca é curta e o índice, grande.
 */
export function filterPaths(paths: readonly string[], query: string, limit = 500): FilteredPaths {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return { paths: [...paths], open: [], more: 0 };
  const found = paths.filter((path) => {
    const lower = path.toLocaleLowerCase();
    return terms.every((term) => lower.includes(term));
  });
  const shown = found.slice(0, limit);
  return { paths: shown, open: [...new Set(shown.flatMap(ancestors))], more: found.length - shown.length };
}
