import type { QueryClient, QueryKey } from "@tanstack/react-query";

// Janela fixa só para agregados. Nem um fluxo contínuo adia a próxima leitura.
const pending = new WeakMap<QueryClient, Map<string, QueryKey>>();

export function refreshSoon(qc: QueryClient, key: QueryKey) {
  let batch = pending.get(qc);
  if (!batch) {
    const keys = new Map<string, QueryKey>();
    batch = keys;
    pending.set(qc, keys);
    setTimeout(() => {
      pending.delete(qc);
      for (const queryKey of keys.values()) void qc.invalidateQueries({ queryKey });
    }, 120);
  }
  batch.set(JSON.stringify(key), key);
}
