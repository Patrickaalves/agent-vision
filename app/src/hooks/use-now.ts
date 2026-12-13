import { useSyncExternalStore } from "react";

// Um intervalo por frequência, compartilhado até o último leitor sair.
function clock(ms: number) {
  let now = Date.now();
  let timer: ReturnType<typeof setInterval>;
  const listeners = new Set<() => void>();
  function tick() {
    now = Date.now();
    for (const notify of listeners) notify();
  }
  return {
    snapshot: () => now,
    subscribe(notify: () => void) {
      if (!listeners.size) {
        now = Date.now();
        timer = setInterval(tick, ms);
      }
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
        if (!listeners.size) clearInterval(timer);
      };
    },
  };
}

const clocks = new Map<number, ReturnType<typeof clock>>();

export function useNow(ms = 1000) {
  let source = clocks.get(ms);
  if (!source) {
    source = clock(ms);
    clocks.set(ms, source);
  }
  return useSyncExternalStore(source.subscribe, source.snapshot);
}
