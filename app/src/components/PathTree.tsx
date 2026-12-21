// Árvore navegável de uma lista de caminhos (o índice do projeto, os arquivos de um chamado), com busca. As pastas
// abertas são preferência de UI (`av.fileTree.<chave>`); com busca, abrem as que levam aos achados.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDownIcon, FileIcon, FolderIcon } from "lucide-react";
import { Input } from "@ui-sdk/react/input";
import { Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel, treeFromPaths, type TreeItemData } from "@ui-sdk/react/tree";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { cx } from "@/lib/cx";
import { filterPaths } from "@/lib/file-tree";

export function PathTree({ paths, truncated, label, storageKey, initiallyExpanded = [], onOpen, fileTitle, dim }: {
  paths: readonly string[];
  /** A lista parou no limite de quem a montou: parte dos arquivos não aparece. */
  truncated?: boolean;
  label: string;
  /** Guarda as pastas abertas em `av.fileTree.<storageKey>`. */
  storageKey: string;
  initiallyExpanded?: string[];
  onOpen: (path: string) => void;
  /** Dica do clique num arquivo (o que `onOpen` faz). */
  fileTitle?: string;
  /** Arquivos mostrados apagados (ex.: fora da etapa do chamado). */
  dim?: (path: string) => boolean;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [saved, setSaved] = usePersistentState<string[]>(`av.fileTree.${storageKey}`, initiallyExpanded);
  const filtered = useMemo(() => filterPaths(paths, query), [paths, query]);
  const items = useMemo(() => treeFromPaths(filtered.paths), [filtered.paths]);
  const files = useMemo(() => new Set(filtered.paths), [filtered.paths]);
  // A busca abre as pastas dos achados sem mexer nas que a pessoa deixou abertas.
  const [found, setFound] = useState<string[] | null>(null);
  const searching = query.trim() !== "";
  const expanded = searching ? found ?? filtered.open : saved;
  const setExpanded = searching ? setFound : setSaved;
  const open = (value: string) => { if (files.has(value)) onOpen(value); };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {paths.length > 0 && (
        <Input type="search" aria-label={t("fileTree.filter")} placeholder={t("fileTree.filter")} value={query}
          onChange={(event) => { setQuery(event.target.value); setFound(null); }} className="h-7 text-xs" />
      )}
      {truncated && <p role="status" className="text-muted-fg px-1 text-xs">{t("fileTree.truncated")}</p>}
      {paths.length === 0 ? <p className="text-muted-fg px-1 text-xs">{t("fileTree.empty")}</p>
        : filtered.paths.length === 0 ? <p role="status" className="text-muted-fg px-1 text-xs">{t("fileTree.noMatches")}</p> : (
          <Tree aria-label={label} items={items} expanded={expanded} onExpandedChange={setExpanded}
            activation="manual" expandOnPress onAction={open} className="min-w-0">
            <Items items={items} files={files} fileTitle={fileTitle} dim={dim} />
          </Tree>
        )}
      {filtered.more > 0 && <p role="status" className="text-muted-fg px-1 text-xs">{t("fileTree.more", { count: filtered.more })}</p>}
    </div>
  );
}

function Items({ items, files, fileTitle, dim }: {
  items: TreeItemData[]; files: ReadonlySet<string>; fileTitle?: string; dim?: (path: string) => boolean;
}) {
  return items.map((item) => {
    const file = files.has(item.value);
    return (
      <TreeItem key={item.value} value={item.value}>
        <TreeItemLabel title={file && fileTitle ? `${item.value} · ${fileTitle}` : item.value}
          className={cx("min-w-0", file && dim?.(item.value) && "text-muted-fg")}>
          {item.children ? (
            <>
              <TreeItemIndicator><ChevronDownIcon aria-hidden /></TreeItemIndicator>
              <FolderIcon aria-hidden />
            </>
          ) : <FileIcon aria-hidden />}
          <span className="truncate font-mono text-xs">{item.label}</span>
        </TreeItemLabel>
        {item.children && <TreeGroup><Items items={item.children} files={files} fileTitle={fileTitle} dim={dim} /></TreeGroup>}
      </TreeItem>
    );
  });
}
