import { lazy, Suspense, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/react/resizable";
import { layoutStorage } from "@/lib/layout";
import { useProjects } from "@/lib/daemon";
import { useCenterProject, useCenterWorkspace } from "@/lib/task-workspace";

const CenterFiles = lazy(() => import("./TaskFiles").then((m) => ({ default: m.CenterFiles })));
const PANEL = "grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] p-0";

/**
 * A tela atual e, à esquerda dela, os arquivos que uma janela lateral abriu (`openCenterFile`). A tela fica sempre no mesmo lugar da
 * árvore: abrir ou fechar um arquivo não a remonta, e o rascunho e a rolagem da conversa continuam.
 */
export function CenterEditorSplit({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const projectId = useCenterProject();
  const { workspace } = useCenterWorkspace(projectId ?? "");
  // Removido do app, o projeto não tem mais arquivos a mostrar nem como fechá-los.
  const { data: projects } = useProjects();
  const known = !projects || projects.some((project) => project.id === projectId);
  const open = projectId !== null && known && workspace.files.length > 0;
  return (
    <Resizable orientation="horizontal" autoSaveId="center-editor" storage={layoutStorage} aria-label={t("editor.center")} className="h-full min-h-0 min-w-0 rounded-none border-0">
      {open && (
        <ResizablePanel key="center-editor" id="center-editor" defaultSize={55} minSize="280px" className={PANEL}>
          <Suspense fallback={null}><CenterFiles projectId={projectId} /></Suspense>
        </ResizablePanel>
      )}
      {open && <ResizableHandle key="center-handle" aria-label={t("editor.resize")} />}
      <ResizablePanel key="center-screen" id="center-screen" minSize={open ? "280px" : 100} className={PANEL}>{children}</ResizablePanel>
    </Resizable>
  );
}
