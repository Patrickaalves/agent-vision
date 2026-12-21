import { useSyncExternalStore } from "react";

/**
 * Como um arquivo Markdown aparece no editor e no leitor de arquivos: formatado (a prévia, como o "Open Preview" do VS
 * Code) ou o texto puro. A escolha vale para todos os arquivos e fica lembrada (`localStorage`); sem escolha, formatado.
 */
export type MarkdownView = "preview" | "code";

const KEY = "av.markdownView";
const listeners = new Set<() => void>();
let current: MarkdownView | null = null;

/** Extensões tratadas como Markdown. */
export const MARKDOWN_FILE = /\.(md|markdown|mdx)$/i;

export function isMarkdownFile(path: string): boolean {
  return MARKDOWN_FILE.test(path);
}

function read(): MarkdownView {
  if (current) return current;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(KEY);
  } catch {
    // Sem armazenamento (modo privado): vale o padrão.
  }
  current = stored === "code" ? "code" : "preview";
  return current;
}

export function setMarkdownView(view: MarkdownView) {
  current = view;
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // Sem armazenamento: a escolha vale só até fechar o app.
  }
  for (const listener of listeners) listener();
}

export function toggleMarkdownView() {
  setMarkdownView(read() === "preview" ? "code" : "preview");
}

export function useMarkdownView(): MarkdownView {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    read,
  );
}

/** Só para os testes: esquece a escolha guardada em memória. */
export function resetMarkdownView() {
  current = null;
}

/** `Ctrl+Shift+V` (`⌘⇧V` no macOS) alterna formatado e código, como no VS Code. */
export function isMarkdownToggleKey(event: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }) {
  return (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "v";
}

/**
 * Origem falsa com que os links e as imagens relativas de um arquivo Markdown são resolvidos. O Streamdown passa todo
 * endereço pelo `rehype-harden`, que, sem origem, joga fora o caminho relativo (`../a.md` vira `/a.md`). Com a pasta do
 * arquivo nesta origem, o relativo chega certo: ou como `https://av-file.invalid/pasta/a.md`, ou como `/pasta/a.md`.
 */
const FILE_ORIGIN = "https://av-file.invalid";

/** A origem a dar ao `rehype-harden` para os endereços relativos de `from` (caminho relativo à raiz). */
export function fileOrigin(from: string): string {
  const dir = from.split("/").slice(0, -1).map(encodeURIComponent).join("/");
  return `${FILE_ORIGIN}/${dir ? `${dir}/` : ""}`;
}

/**
 * O arquivo, relativo à raiz, para onde aponta um endereço já resolvido por [`fileOrigin`]; `null` para endereço de
 * fora (`https:` de outro host, `mailto:`…) e para âncora da própria página. Caminho começando por `/` é da raiz do
 * projeto, como no GitHub.
 */
export function linkedFile(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href, `${FILE_ORIGIN}/`);
  } catch {
    return null;
  }
  if (url.origin !== FILE_ORIGIN) return null;
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Escape inválido: fica como veio.
  }
  path = path.replace(/^\/+/, "");
  return path && !path.endsWith("/") ? path : null;
}
