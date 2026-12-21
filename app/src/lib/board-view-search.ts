/** As visões do Quadro (ADR 0024 e 0051): o que entregar, em que pé está, os chamados por etapas e o que as CLIs estão fazendo. */
export const BOARD_VIEWS = ["plan", "work", "cases", "executions"] as const;
export type BoardViewId = (typeof BOARD_VIEWS)[number];

/** Recorte do Quadro na URL: a visão e o item aberto no painel de detalhe. */
export interface BoardSearch {
  view?: BoardViewId;
  item?: string;
}

export function validateBoardSearch(search: Record<string, unknown>): BoardSearch {
  const view = BOARD_VIEWS.find((v) => v === search.view);
  return {
    ...(view ? { view } : {}),
    ...(typeof search.item === "string" && search.item ? { item: search.item } : {}),
  };
}
