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

/** A tela: a pasta ou o espaço (`ws:<id>`) fixado pelo usuário (`null` segue o app), que branches o grafo mostra e as partes recolhidas. */
export interface View {
  fixed: string | null;
  all: boolean;
  /** `changes`, `graph` e o id de cada projeto recolhido nas mudanças. */
  closed: string[];
  /** A parte da altura que fica com as mudanças; `null` se o usuário não arrastou a divisória. */
  split: number | null;
  /** O projeto que o grafo mostra em cada espaço (`ws:<id>`). */
  graphs: Record<string, string>;
}
