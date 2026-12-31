import { useMemo, useSyncExternalStore } from "react";
import type { DiagramPlugin } from "streamdown";
import type { MermaidConfig } from "@streamdown/mermaid";
import { colorResolver, currentAppearance, subscribeAppearance } from "./appearance";

function theme(): MermaidConfig {
  const root = document.documentElement;
  const colors = colorResolver(document.body);
  try {
    const bg = colors.resolve("--ui-background").hex;
    const fg = colors.resolve("--ui-foreground").hex;
    const surface = colors.resolve("--ui-muted").hex;
    const accent = colors.resolve("--running").hex;
    const edge = colors.resolve("--ui-muted-foreground").hex;
    const line = colors.resolve("--ui-border").hex;
    return {
      theme: "base",
      // O padrão do Mermaid põe sombra e borda em degradê, e quebra o texto do bloco em 120 px. Menos espaço entre os
      // blocos deixa o texto maior quando o desenho encolhe para caber.
      look: "classic",
      flowchart: { nodeSpacing: 36, rankSpacing: 40, wrappingWidth: 240 },
      themeCSS: ".node rect, .cluster rect { rx: 6px; ry: 6px; }",
      fontFamily: getComputedStyle(root).fontFamily,
      themeVariables: {
        darkMode: currentAppearance().startsWith("dark|"),
        background: bg, primaryColor: surface, primaryTextColor: fg, primaryBorderColor: edge,
        secondaryColor: surface, tertiaryColor: bg, lineColor: edge, textColor: fg,
        edgeLabelBackground: bg, clusterBkg: bg, clusterBorder: line,
        actorBkg: surface, actorTextColor: fg, actorBorder: accent, actorLineColor: accent,
        signalColor: fg, signalTextColor: fg, labelTextColor: fg, loopTextColor: fg,
        labelBoxBkgColor: surface, labelBoxBorderColor: accent, stateBkg: surface, stateLabelColor: fg,
      },
    };
  } finally {
    colors.done();
  }
}

/** A rodinha sozinha sobre um diagrama rola a página, em vez de dar zoom nele. Na tela cheia ela continua dando zoom. */
export function scrollPage(event: WheelEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const block = event.target instanceof Element && event.target.closest('[data-streamdown="mermaid-block"]');
  if (!block) return;
  event.stopPropagation();
  // Quem está em volta ainda precisa saber: é a rodinha que solta a conversa do fim.
  block.parentElement?.dispatchEvent(new WheelEvent("wheel", event));
}

// O Streamdown pede a instância de forma síncrona. Só o render, já na área visível,
// precisa baixar o motor e resolver os tokens CSS para cores que o Mermaid aceita.
const diagram: DiagramPlugin = {
  name: "mermaid", type: "diagram", language: "mermaid",
  getMermaid(config) {
    return {
      initialize(next) { config = next; },
      async render(id, chart) {
        // Na descida, antes do ouvinte do Streamdown. Repetir o registro não acumula.
        document.addEventListener("wheel", scrollPage, { capture: true, passive: true });
        const { mermaid } = await import("@streamdown/mermaid");
        const options = { ...theme(), ...config, securityLevel: "strict", startOnLoad: false } as MermaidConfig;
        return mermaid.getMermaid(options).render(id, chart);
      },
    };
  },
};

const idle = () => () => {};
const empty = () => "";

export function useMermaid(text: string) {
  const enabled = text.includes("mermaid") && /(?:`{3}|~~~)[ \t]*mermaid\b/.test(text);
  const observe = enabled && typeof matchMedia !== "undefined";
  const appearance = useSyncExternalStore(observe ? subscribeAppearance : idle, observe ? currentAppearance : empty, empty);
  // Uma nova instância sinaliza ao Streamdown que o SVG precisa das novas cores.
  return useMemo(() => enabled ? { mermaid: { ...diagram } } : undefined, [enabled, appearance]);
}
