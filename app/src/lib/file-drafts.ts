import { useSyncExternalStore } from "react";

/**
 * As edições de arquivos ainda não salvas, guardadas em `av.drafts` para sobreviver a trocar de aba, recarregar ou fechar o
 * app. Uma edição só existe enquanto é diferente do disco: desfazer tudo a apaga.
 */
export interface Draft {
  text: string;
  /** A versão do arquivo em que a edição se baseou; gravar por cima de outra dá conflito. */
  revision: string;
}

export interface DraftScope { kind: "task" | "project"; id: string }

export const DRAFTS_KEY = "av.drafts";
const WRITE_DELAY = 400;

const scopeKey = (scope: DraftScope) => `${scope.kind}:${scope.id}:`;
export const draftKey = (scope: DraftScope, path: string) => scopeKey(scope) + path;

let drafts: Map<string, Draft> | undefined;
/** Arquivos em edição sem nada mudado ainda: vale só nesta visita. */
const editing = new Set<string>();
let stored = true;
let timer: ReturnType<typeof setTimeout> | undefined;
let version = 0;
const listeners = new Set<() => void>();

function load() {
  if (drafts) return drafts;
  drafts = new Map();
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "{}");
    for (const [key, value] of Object.entries(raw ?? {})) {
      const { text, revision } = (value ?? {}) as Partial<Draft>;
      if (typeof text === "string" && typeof revision === "string") drafts.set(key, { text, revision });
    }
  } catch {
    // Ilegível: recomeça vazio.
  }
  return drafts;
}

function write() {
  clearTimeout(timer);
  timer = undefined;
  try {
    if (load().size) localStorage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(load())));
    else localStorage.removeItem(DRAFTS_KEY);
    stored = true;
  } catch {
    // Sem espaço: as edições ficam na memória, e fechar a página pede confirmação.
    stored = false;
  }
}

function changed() {
  version += 1;
  timer ??= setTimeout(write, WRITE_DELAY);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const getDraft = (key: string) => load().get(key);

export function setDraft(key: string, draft: Draft | undefined) {
  if (draft) load().set(key, draft);
  else if (!load().delete(key)) return;
  changed();
}

export function setEditing(key: string, on: boolean) {
  if (on) editing.add(key);
  else editing.delete(key);
  changed();
}

/** A aba fechou: a edição dela vai junto. */
export function dropDraft(key: string) {
  editing.delete(key);
  setDraft(key, undefined);
}

/** A tarefa ou o projeto saiu do app. */
export function forgetDrafts(scope: DraftScope) {
  for (const key of [...load().keys(), ...editing]) if (key.startsWith(scopeKey(scope))) dropDraft(key);
}

export const useDraft = (key: string) => useSyncExternalStore(subscribe, () => getDraft(key));
export const useEditing = (key: string) => useSyncExternalStore(subscribe, () => editing.has(key));

/** Quais caminhos têm edição por salvar. */
export function useHasDraft(scope: DraftScope) {
  useSyncExternalStore(subscribe, () => version);
  return (path: string) => load().has(draftKey(scope, path));
}

// Grava o que falta ao sair da página e, se não coube no armazenamento, pede confirmação antes de perder a edição.
window.addEventListener("beforeunload", (event) => {
  if (timer) write();
  if (!stored && load().size) event.preventDefault();
});
window.addEventListener("pagehide", () => { if (timer) write(); });

/** Volta ao que está no armazenamento, como ao reabrir o app (testes). */
export function resetFileDrafts() {
  clearTimeout(timer);
  timer = undefined;
  drafts = undefined;
  editing.clear();
  stored = true;
}
