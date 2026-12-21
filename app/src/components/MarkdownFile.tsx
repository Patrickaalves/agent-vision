// Um arquivo Markdown formatado (a prévia do editor e do leitor de arquivos), com os links e as imagens relativas
// resolvidos a partir da pasta do arquivo: o link para outro arquivo abre ali mesmo, e a imagem vem do daemon quando
// há como lê-la.
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { useQuery } from "@tanstack/react-query";
import { defaultRehypePlugins, type Components, type StreamdownProps } from "streamdown";
import { externalHttpsUrl, openExternal } from "@/lib/links";
import { useObjectUrl } from "@/lib/attachments";
import { isApple } from "@/lib/keymap";
import { fileOrigin, linkedFile, setMarkdownView, type MarkdownView } from "@/lib/markdown-view";
import { Markdown } from "./Content";

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/** Como ler uma imagem do mesmo lugar do arquivo (pasta da tarefa ou do chamado); sem isso, fica o texto alternativo. */
export type ImageSource = { key: readonly unknown[]; read: (path: string) => Promise<Blob> };

type PluginList = NonNullable<StreamdownProps["rehypePlugins"]>;

function plugins(path: string): PluginList {
  return Object.entries(defaultRehypePlugins).map(([name, plugin]) => {
    if (name !== "harden" || !Array.isArray(plugin)) return plugin;
    const [fn, options] = plugin as [unknown, Record<string, unknown>];
    return [fn, { ...options, defaultOrigin: fileOrigin(path) }];
  }) as PluginList;
}

export function MarkdownFile({ path, text, onOpen, images, className }: {
  /** O caminho do arquivo, relativo à raiz (projeto, tarefa ou chamado). */
  path: string;
  text: string;
  /** Abre outro arquivo da mesma raiz, a partir de um link relativo. */
  onOpen?: (path: string) => void;
  images?: ImageSource;
  className?: string;
}) {
  const rehype = useMemo(() => plugins(path), [path]);
  const components = useMemo<Components>(() => ({
    a: ({ href, children }) => <FileLink href={typeof href === "string" ? href : ""} onOpen={onOpen}>{children}</FileLink>,
    img: ({ src, alt }) => <FileImage src={typeof src === "string" ? src : ""} alt={alt ?? ""} images={images} />,
    picture: ({ children }) => <>{children}</>,
    source: () => null,
  }), [onOpen, images]);
  return <Markdown text={text} className={className} components={components} rehypePlugins={rehype} />;
}

function FileLink({ href, onOpen, children }: { href: string; onOpen?: (path: string) => void; children: ReactNode }) {
  const target = linkedFile(href);
  if (target) {
    return (
      <a href={href} title={target} className="text-primary underline" onClick={(event) => {
        event.preventDefault();
        onOpen?.(target);
      }}>{children}</a>
    );
  }
  const url = externalHttpsUrl(href);
  if (url) {
    return (
      <a href={url.href} title={url.href} className="text-primary underline" onClick={(event) => {
        event.preventDefault();
        openExternal(url.href);
      }}>{children}</a>
    );
  }
  return <a href={href} className="text-primary underline">{children}</a>;
}

function FileImage({ src, alt, images }: { src: string; alt: string; images?: ImageSource }) {
  const target = linkedFile(src);
  const readable = !!images && !!target && IMAGE.test(target);
  const blob = useQuery({
    queryKey: [...(images?.key ?? []), "markdown-image", target],
    queryFn: () => images!.read(target!),
    enabled: readable,
    retry: false,
    staleTime: 60_000,
  });
  const url = useObjectUrl(blob.data);
  if (url) return <img src={url} alt={alt} className="max-w-full rounded-md" />;
  return alt ? <span className="text-muted-fg">[{alt}]</span> : null;
}

/** Formatado | Código, para arquivo Markdown; a escolha vale para todos e fica lembrada. */
export function MarkdownViewToggle({ value }: { value: MarkdownView }) {
  const { t } = useTranslation();
  return (
    <SegmentedControl aria-label={t("taskFiles.markdownView")} value={value}
      title={t("taskFiles.markdownViewHint", { keys: isApple() ? "⌘⇧V" : "Ctrl+Shift+V" })}
      onValueChange={(next) => next && setMarkdownView(next as MarkdownView)} className="text-xs">
      <SegmentedControlIndicator />
      <SegmentedControlItem value="preview">{t("taskFiles.preview")}</SegmentedControlItem>
      <SegmentedControlItem value="code">{t("taskFiles.code")}</SegmentedControlItem>
    </SegmentedControl>
  );
}
