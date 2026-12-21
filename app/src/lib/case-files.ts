import { useSyncExternalStore } from "react";

/**
 * Os arquivos de um chamado abertos em abas na tela dele, como no VS Code: a lista das abas e a ativa, lembradas por
 * chamado. Fica fora do componente para a janela Explorador (carregada sob demanda) abrir uma aba na tela do chamado.
 */
export interface CaseFileTabs {
  files: string[];
  active: string | null;
}

/** Mais abas do que isso fecha as mais antigas: a lista fica no localStorage. */
const MAX_TABS = 30;
const EMPTY: CaseFileTabs = { files: [], active: null };
const storageKey = (caseId: string) => `av.caseFiles.${caseId}`;

const cache = new Map<string, CaseFileTabs>();
const listeners = new Set<() => void>();

function parse(raw: string | null): CaseFileTabs {
  if (!raw) return EMPTY;
  try {
    const value = JSON.parse(raw) as Partial<CaseFileTabs>;
    const files = Array.isArray(value.files) ? value.files.filter((f): f is string => typeof f === "string") : [];
    const active = typeof value.active === "string" && files.includes(value.active) ? value.active : (files[0] ?? null);
    return files.length === 0 ? EMPTY : { files, active };
  } catch {
    return EMPTY;
  }
}

function read(caseId: string): CaseFileTabs {
  let tabs = cache.get(caseId);
  if (!tabs) {
    let raw: string | null = null;
    try { raw = localStorage.getItem(storageKey(caseId)); } catch { /* sem armazenamento: só na memória */ }
    tabs = parse(raw);
    cache.set(caseId, tabs);
  }
  return tabs;
}

function write(caseId: string, next: CaseFileTabs) {
  const tabs = next.files.length === 0 ? EMPTY : next;
  cache.set(caseId, tabs);
  try {
    if (tabs.files.length === 0) localStorage.removeItem(storageKey(caseId));
    else localStorage.setItem(storageKey(caseId), JSON.stringify(tabs));
  } catch { /* cheio ou bloqueado: as abas valem só até fechar o app */ }
  listeners.forEach((listener) => listener());
}

/** Abre o arquivo numa aba e a ativa; o que já está aberto só fica ativo, sem aba repetida. */
export function openCaseFile(caseId: string, path: string) {
  const tabs = read(caseId);
  const files = tabs.files.includes(path) ? tabs.files : [...tabs.files, path].slice(-MAX_TABS);
  write(caseId, { files, active: path });
}

export function activateCaseFile(caseId: string, path: string) {
  const tabs = read(caseId);
  if (tabs.files.includes(path) && tabs.active !== path) write(caseId, { ...tabs, active: path });
}

/** Fecha a aba; fechando a ativa, fica ativa a vizinha, como no VS Code. */
export function closeCaseFile(caseId: string, path: string) {
  const tabs = read(caseId);
  const at = tabs.files.indexOf(path);
  if (at < 0) return;
  const files = tabs.files.filter((f) => f !== path);
  const active = tabs.active === path ? (files[Math.min(at, files.length - 1)] ?? null) : tabs.active;
  write(caseId, { files, active });
}

export function useCaseFileTabs(caseId: string): CaseFileTabs {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => read(caseId));
}

/** Testes: esquece o que foi lido do armazenamento. */
export function resetCaseFileTabs() {
  cache.clear();
  listeners.forEach((listener) => listener());
}
