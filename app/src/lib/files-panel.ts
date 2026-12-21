import { useSyncExternalStore } from "react";
import { toolWindows } from "./tool-windows";

/**
 * O que a janela Arquivos mostra: os arquivos do chamado aberto ou os de um projeto. Fica fora do componente (que é
 * carregado sob demanda) para o botão do chamado poder abrir a janela já no modo certo.
 */
export type FilesSource = "case" | "project";

let source: FilesSource | null = null;
const listeners = new Set<() => void>();

export function setFilesSource(next: FilesSource | null) {
  source = next;
  listeners.forEach((listener) => listener());
}

/** A escolha da pessoa; `null` deixa a janela decidir pela tela (chamado aberto: os arquivos dele). */
export function useFilesSource() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => source);
}

/** Abre a janela Arquivos nos arquivos do chamado. */
export function showCaseFiles() {
  setFilesSource("case");
  toolWindows.show("files", { focus: true });
}

/** O chamado e o projeto que a rota mostra. */
export function routeTarget(pathname: string): { caseId: string | null; projectId: string | null } {
  const caseId = /^\/cases\/([^/]+)/.exec(pathname)?.[1] ?? null;
  const projectId = /^\/(?:projects|board)\/([^/]+)/.exec(pathname)?.[1] ?? null;
  return { caseId: caseId && decodeURIComponent(caseId), projectId: projectId && decodeURIComponent(projectId) };
}
