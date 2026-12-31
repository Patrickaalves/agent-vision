import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpenIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { useOpenFileBrowser } from "@/lib/file-browser";

/** **Arquivos** do projeto: abre o plugin que os mostra ou, sem ele, a Loja. Sem `children`, é só o ícone. */
export function FileBrowserButton({ className, children }: { className?: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const { available, open } = useOpenFileBrowser();
  return (
    <Button className={className} aria-label={children ? undefined : t("taskFiles.title")} title={t(available ? "projectFiles.open" : "projectFiles.install")} onClick={open}>
      <FolderOpenIcon aria-hidden /> {children}
    </Button>
  );
}
