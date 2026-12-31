let asked = false;

/**
 * Carrega o editor de código e deixa um pronto, com o app ocioso. Chame quando houver uma lista de arquivos à vista: o
 * pacote é grande, e quem não abre arquivos não paga por ele.
 */
export function preloadEditor() {
  if (asked) return;
  asked = true;
  const load = () => void import("@/components/CodeEditor").then((m) => m.warmEditor(), () => { asked = false; });
  if (typeof requestIdleCallback === "function") requestIdleCallback(load, { timeout: 2_000 });
  else setTimeout(load, 200);
}
