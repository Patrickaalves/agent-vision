// A pasta ou o espaço de trabalho escolhido nos painéis de arquivos. É uma escolha só para todos: o Git mostra o mesmo que o
// Explorador, mesmo com ele fechado.
import { useSyncExternalStore } from "react";

/** O id de um projeto, `ws:<id>` de um espaço de trabalho, ou `null` para seguir o app. */
export type PanelFolder = string | null;

const KEY = "av.panelFolder";
const listeners = new Set<() => void>();

const valid = (value: unknown): value is PanelFolder =>
  value === null || (typeof value === "string" && /^(ws:)?[0-9a-f-]{36}$/.test(value));

/** `undefined`: ninguém escolheu ainda. */
function read(): PanelFolder | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "0");
    return valid(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

let folder: PanelFolder | undefined = read();

function change(next: PanelFolder | undefined) {
  if (next === folder) return;
  folder = next;
  for (const listener of listeners) listener();
}

// Outra aba ou janela do app escolheu.
window.addEventListener("storage", (event) => { if (event.key === KEY) change(read()); });

/** Vem de um plugin: o que não for um id é ignorado. */
export function setPanelFolder(next: unknown) {
  if (!valid(next)) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Armazenamento indisponível (janela privada): segue só em memória.
  }
  change(next);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const usePanelFolder = () => useSyncExternalStore(subscribe, () => folder);
