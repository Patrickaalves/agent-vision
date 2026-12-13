/**
 * Extrai todos os diretórios ancestrais relativos únicos do índice de arquivos do projeto
 * (`GET /api/projects/{id}/file-index`), sempre com `/` no fim e sem a raiz.
 *
 * Usa o separador `/` do índice (como devolvido por `av_core::git::file_index`), preservando
 * espaços e pontos nos nomes das pastas. Caminha de trás para frente parando assim que encontra
 * um ancestral já visto, evitando retrabalho em índices grandes.
 */
export function projectFolders(files: readonly string[]): string[] {
  const seen = new Set<string>();

  for (const file of files) {
    // Descarta prefixos de raiz (`/` ou `./`) para nunca emitir a raiz como pasta.
    let start = 0;
    while (start < file.length) {
      if (file[start] === "/") start++;
      else if (file[start] === "." && file[start + 1] === "/") start += 2;
      else break;
    }

    for (let slash = file.lastIndexOf("/"); slash > start; slash = file.lastIndexOf("/", slash - 1)) {
      if (file[slash - 1] === "/") continue;
      const folder = file.slice(start, slash + 1);
      // Se esta pasta já está no conjunto, todos os ancestrais acima dela também já entraram.
      if (seen.has(folder)) break;
      seen.add(folder);
    }
  }

  return [...seen].sort();
}
