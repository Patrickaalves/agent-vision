import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Um JSON na pasta de dados do plugin, lido uma vez e gravado inteiro a cada mudança. */
export class JsonFile<T extends object> {
  value: T;
  #path: string;

  constructor(dir: string, name: string, empty: T) {
    this.#path = join(dir, name);
    this.value = empty;
    try {
      const raw: unknown = JSON.parse(readFileSync(this.#path, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) this.value = { ...empty, ...raw };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // Ilegível: fica ao lado, para o usuário recuperar, e o plugin recomeça do padrão.
        try { renameSync(this.#path, `${this.#path}.ilegivel`); } catch { /* sem permissão: segue com o padrão */ }
      }
    }
  }

  save(value: T): void {
    const temp = `${this.#path}.tmp`;
    writeFileSync(temp, JSON.stringify(value));
    renameSync(temp, this.#path);
    this.value = value;
  }
}

/**
 * A tela: a pasta ou o espaço (`ws:<id>`) fixado pelo usuário (`null` segue o app), as pastas abertas de cada um e o tema de ícones.
 * Num projeto os caminhos partem dele; num espaço, começam pelo id do projeto (`<id>/src`), e o id sozinho é a raiz aberta.
 */
export interface Views {
  fixed: string | null;
  expanded: Record<string, string[]>;
  theme?: string;
}
