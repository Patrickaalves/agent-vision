// Os arquivos do chamado abertos em abas, ao lado do trabalho do chamado, como o editor na tela do projeto. Só leitura:
// Markdown formatado ou o texto, imagem com zoom, o resto em fonte fixa.
import { useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/react/resizable";
import { FileIcon, ImageIcon, XIcon } from "lucide-react";
import { api, type CaseView } from "@/api";
import { useElementAtLeast } from "@/hooks/use-element-width";
import { activateCaseFile, closeCaseFile, openCaseFile, useCaseFileTabs } from "@/lib/case-files";
import { cx } from "@/lib/cx";
import { layoutStorage } from "@/lib/layout";
import { isMarkdownFile, isMarkdownToggleKey, toggleMarkdownView, useMarkdownView } from "@/lib/markdown-view";
import { joinPath } from "@/lib/paths";
import { CopyButton } from "../CopyButton";
import { ImageViewer } from "../ImageViewer";
import { MarkdownFile, MarkdownViewToggle, type ImageSource } from "../MarkdownFile";

const PANEL = "grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] p-0";
/** Abaixo dessa largura, os arquivos ficam embaixo do chamado em vez de ao lado. */
const SIDE_BY_SIDE = 900;
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;

/** A tela do chamado com as abas de arquivos ao lado; sem aba aberta, a tela fica como é. */
export function CaseFilesSplit({ item, children }: { item: CaseView; children: ReactNode }) {
  const { t } = useTranslation();
  const tabs = useCaseFileTabs(item.id);
  const [ref, side] = useElementAtLeast<HTMLDivElement>(SIDE_BY_SIDE, true);
  if (tabs.files.length === 0) return children;
  return (
    <div ref={ref} className={cx(PANEL, "min-h-0 flex-1")}>
      <Resizable
        key={side ? "side" : "stacked"}
        orientation={side ? "horizontal" : "vertical"}
        autoSaveId={side ? "case-files-side" : "case-files"}
        storage={layoutStorage}
        className="h-full min-h-0 min-w-0 rounded-none border-0"
      >
        <ResizablePanel id="case" minSize={side ? "420px" : 20} className={PANEL}>{children}</ResizablePanel>
        <ResizableHandle aria-label={t("caseFiles.resize")} />
        <ResizablePanel id="files" defaultSize={40} minSize={side ? "320px" : 15} className={PANEL}>
          <CaseFileTabs item={item} />
        </ResizablePanel>
      </Resizable>
    </div>
  );
}

function CaseFileTabs({ item }: { item: CaseView }) {
  const { t } = useTranslation();
  const tabs = useCaseFileTabs(item.id);
  const current = tabs.active ?? tabs.files[0];
  return (
    <section aria-label={t("caseFiles.title")} className="bg-bg border-line flex min-h-0 min-w-0 flex-col border-s">
      <div role="tablist" aria-label={t("caseFiles.tabs")} className="border-line flex shrink-0 overflow-x-auto border-b">
        {tabs.files.map((path) => {
          const name = path.slice(path.lastIndexOf("/") + 1);
          const selected = path === current;
          const Icon = IMAGE_FILE.test(path) ? ImageIcon : FileIcon;
          return (
            <div key={path} className={cx(
              "border-line flex shrink-0 items-center border-e",
              selected ? "text-fg shadow-[inset_0_-2px_0_var(--color-primary)]" : "bg-muted/50 text-muted-fg",
            )}>
              <button type="button" role="tab" aria-selected={selected} title={path}
                onClick={() => activateCaseFile(item.id, path)}
                onAuxClick={(event) => { if (event.button === 1) closeCaseFile(item.id, path); }}
                className="flex items-center gap-1.5 py-1.5 ps-3 pe-1 font-mono text-xs">
                <Icon aria-hidden className="size-3.5" />
                {name}
              </button>
              <button type="button" aria-label={t("editor.close", { name })} title={t("editor.close", { name })}
                onClick={() => closeCaseFile(item.id, path)}
                className="hover:bg-muted me-1 rounded p-0.5 opacity-60 hover:opacity-100">
                <XIcon aria-hidden className="size-3.5" />
              </button>
            </div>
          );
        })}
      </div>
      {current && <CaseFileContent key={current} item={item} path={current} />}
    </section>
  );
}

/** Um arquivo do chamado, só leitura: Markdown formatado (ou o texto), imagem com zoom, o resto em fonte fixa. */
export function CaseFileContent({ item, path }: { item: CaseView; path: string }) {
  const { t } = useTranslation();
  const image = IMAGE_FILE.test(path);
  const text = useQuery({
    queryKey: ["cases", item.id, "file", path],
    queryFn: () => api.caseFile(item.id, path),
    enabled: !image,
    retry: false,
  });
  const blob = useQuery({
    queryKey: ["cases", item.id, "file-image", path],
    queryFn: () => api.caseFileImage(item.id, path),
    enabled: image,
    retry: false,
  });
  const url = useMemo(() => (blob.data ? URL.createObjectURL(blob.data) : null), [blob.data]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const error = text.error ?? blob.error;
  const full = joinPath(item.path ?? "", path);
  const markdown = isMarkdownFile(path);
  const view = useMarkdownView();
  const images = useMemo<ImageSource>(() => ({ key: ["cases", item.id], read: (file) => api.caseFileImage(item.id, file) }), [item.id]);
  const open = (file: string) => openCaseFile(item.id, file);
  return (
    <div role="tabpanel" aria-label={path} className="flex min-h-0 flex-1 flex-col" onKeyDownCapture={(event) => {
      if (!markdown || !isMarkdownToggleKey(event)) return;
      event.preventDefault();
      toggleMarkdownView();
    }}>
      <header className="border-line flex min-w-0 items-center gap-2 border-b px-3 py-1.5">
        <code className="text-muted-fg min-w-0 flex-1 truncate text-xs" title={full}>{path}</code>
        {markdown && <MarkdownViewToggle value={view} />}
        <CopyButton text={full} label={t("filesPanel.copyPath")} />
      </header>
      <div className={cx("min-h-0 flex-1", image ? "flex flex-col p-3" : "overflow-auto px-4 py-3")}>
        {error && <p role="alert" className="text-failed text-sm">{error.message}</p>}
        {(text.isFetching || blob.isFetching) && !error && <p role="status" className="av-shimmer text-muted-fg text-sm">{t("fileTree.loading")}</p>}
        {url && <ImageViewer url={url} alt={path} className="min-h-0 flex-1" />}
        {text.data && (markdown && view === "preview"
          ? <MarkdownFile path={path} text={text.data.content} onOpen={open} images={images} className="text-sm" />
          : <pre className="font-mono text-xs whitespace-pre-wrap wrap-anywhere">{text.data.content}</pre>)}
        {text.data?.content === "" && <p className="text-muted-fg text-sm">{t("filesPanel.emptyFile")}</p>}
      </div>
    </div>
  );
}
