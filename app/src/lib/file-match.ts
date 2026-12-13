/** Prioriza caminho e nome exatos, depois prefixo, trecho e letras em ordem.
 * Sem texto, mostra os caminhos mais rasos primeiro. */
export function rankFiles(files: string[], query: string, limit = 50): string[] {
  if (limit <= 0) return [];
  const q = query.trim().toLowerCase();
  const best: { path: string; score: number }[] = [];
  for (const path of files) {
    const score = q ? matchScore(path, q) : -depth(path);
    if (score === null) continue;
    // O índice pode ter 50 mil entradas. Mantenha em ordem só as que cabem no menu.
    let i = best.length;
    while (i > 0) {
      const prev = best[i - 1];
      if (prev.score > score || (prev.score === score && prev.path.localeCompare(path) <= 0)) break;
      i--;
    }
    if (i === limit) continue;
    best.splice(i, 0, { path, score });
    if (best.length > limit) best.pop();
  }
  return best.map(item => item.path);
}

export function matchScore(path: string, q: string) {
  const lower = path.toLowerCase();
  const base = lower.endsWith("/") ? lower.slice(0, -1) : lower;
  const name = base.slice(base.lastIndexOf("/") + 1);
  let score = 0;
  if (lower === q || base === q) score = 600;
  else if (name === q || (lower.endsWith("/") && name + "/" === q)) score = 500;
  else if (name.startsWith(q)) score = 400;
  else if (name.includes(q)) score = 300;
  else if (lower.includes(q)) score = 200;
  else if (subsequence(lower, q)) score = 100;
  return score ? score - Math.min(depth(path), 50) - path.length / 1000 : null;
}

function depth(path: string) {
  let count = 0;
  for (let i = 0; i < path.length; i++) if (path[i] === "/") count++;
  return count;
}

function subsequence(text: string, query: string): boolean {
  let i = 0;
  for (const ch of text) if (ch === query[i] && ++i === query.length) return true;
  return false;
}

/** `@` digitado no começo ou depois de espaço abre o seletor; devolve a posição dele. */
export function typedMention(before: string, after: string): number | null {
  if (after.length !== before.length + 1) return null;
  let i = 0;
  while (i < before.length && before[i] === after[i]) i++;
  if (after[i] !== "@") return null;
  if (after.slice(i + 1) !== before.slice(i)) return null;
  return i === 0 || /\s/.test(after[i - 1]) ? i : null;
}

/** Troca o `@` em `at` (ou insere em `caret`) pela referência `@caminho `. */
export function insertReference(text: string, path: string, at: { mention: number } | { caret: number }): { text: string; caret: number } {
  const ref = `@${path} `;
  if ("mention" in at) {
    const next = text.slice(0, at.mention) + ref + text.slice(at.mention + 1);
    return { text: next, caret: at.mention + ref.length };
  }
  const caret = Math.max(0, Math.min(at.caret, text.length));
  const pad = caret > 0 && !/\s/.test(text[caret - 1]) ? " " : "";
  const next = text.slice(0, caret) + pad + ref + text.slice(caret);
  return { text: next, caret: caret + pad.length + ref.length };
}
