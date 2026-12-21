import { useSyncExternalStore } from "react";
import type { AgentKind } from "@/api";

/**
 * A coluna da esquerda da tela do projeto, ao lado do editor: o resumo do projeto ou uma conversa, e se está
 * recolhida. Fica lembrada por projeto (`localStorage`), e a lateral a usa para abrir um chat ou uma sessão do
 * projeto ali, sem sair da tela e sem fechar os arquivos.
 */
export type ColumnConversation = { kind: "chat"; taskId: string } | { kind: "session"; agent: AgentKind; sessionId: string };
export type ColumnState = { view: "overview" | "conversation"; collapsed: boolean; open: ColumnConversation | null };

export const DEFAULT_COLUMN: ColumnState = { view: "overview", collapsed: false, open: null };
const key = (projectId: string) => `av.projectColumn.${projectId}`;

const cache = new Map<string, ColumnState>();
const listeners = new Set<() => void>();

function valid(value: unknown): ColumnState {
  if (!value || typeof value !== "object") return DEFAULT_COLUMN;
  const raw = value as Partial<ColumnState>;
  const open = raw.open && typeof raw.open === "object"
    && ((raw.open.kind === "chat" && typeof raw.open.taskId === "string")
      || (raw.open.kind === "session" && typeof raw.open.agent === "string" && typeof raw.open.sessionId === "string"))
    ? raw.open : null;
  return { view: raw.view === "conversation" ? "conversation" : "overview", collapsed: raw.collapsed === true, open };
}

export function columnState(projectId: string): ColumnState {
  const known = cache.get(projectId);
  if (known) return known;
  let state = DEFAULT_COLUMN;
  try {
    const raw = localStorage.getItem(key(projectId));
    if (raw) state = valid(JSON.parse(raw));
  } catch {
    // Armazenamento indisponível ou valor estragado: o padrão.
  }
  cache.set(projectId, state);
  return state;
}

export function updateColumn(projectId: string, change: (state: ColumnState) => ColumnState) {
  const next = change(columnState(projectId));
  cache.set(projectId, next);
  try {
    localStorage.setItem(key(projectId), JSON.stringify(next));
  } catch {
    // Segue só em memória.
  }
  listeners.forEach((listener) => listener());
}

/** Mostra uma conversa na coluna (abre a coluna se estava recolhida). */
export function showInColumn(projectId: string, open: ColumnConversation | null) {
  updateColumn(projectId, (state) => ({ ...state, view: "conversation", collapsed: false, open }));
}

export function useColumnState(projectId: string): ColumnState {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, () => columnState(projectId));
}

/** O projeto cuja tela está aberta, pelo caminho da rota (`/projects/<id>`, sem subpágina). */
export function projectScreenOf(pathname: string): string | undefined {
  return /^\/projects\/([^/]+)\/?$/.exec(pathname)?.[1];
}
