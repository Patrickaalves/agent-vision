// A janela Arquivos (faixa da direita): a árvore dos arquivos do chamado aberto ou a de um projeto, com um alternador
// entre os dois. O arquivo do projeto abre no editor da visão do projeto; o do chamado, numa aba na tela do chamado.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Button } from "@ui-sdk/react/button";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { FilesIcon, MinusIcon } from "lucide-react";
import type { CaseView, Project } from "@/api";
import { useCaseFiles, useCases } from "@/lib/daemon/cases";
import { useProjectFileIndex } from "@/lib/daemon/agents";
import { routeTarget, setFilesSource, useFilesSource, type FilesSource } from "@/lib/files-panel";
import { openCaseFile } from "@/lib/case-files";
import { openProjectFile, useWorkspaceStore } from "@/lib/task-workspace";
import { toolWindows } from "@/lib/tool-windows";
import { useEffectiveProjects, useScope, workspaceMembers } from "@/lib/workspaces";
import { CopyButton } from "./CopyButton";
import { PathTree } from "./PathTree";
import { ToolWindowMenu } from "./workbench/ToolWindowMenu";

const ghost = "text-muted-fg h-auto border-transparent bg-transparent px-1.5 py-1 shadow-none";

export function FilesPanel() {
  const { t } = useTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const route = routeTarget(pathname);
  const cases = useCases().data?.cases;
  const item = route.caseId ? cases?.find((c) => c.id === route.caseId) : undefined;
  const chosen = useFilesSource();
  // Fora de um chamado só há projetos; dentro, os arquivos dele vêm primeiro até a pessoa trocar.
  const source: FilesSource = route.caseId ? (chosen ?? "case") : "project";
  return (
    <section aria-label={t("filesPanel.title")} className="bg-bg flex h-full min-h-0 flex-col">
      <header className="border-line flex min-w-0 items-center gap-1 border-b px-2 py-1">
        <FilesIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
        <h2 className="truncate px-1 text-sm font-medium">{t("filesPanel.title")}</h2>
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <ToolWindowMenu id="files" />
          <Button aria-label={t("filesPanel.hide")} title={t("filesPanel.hide")} onClick={() => toolWindows.hide("files")} className={ghost}>
            <MinusIcon aria-hidden className="size-4" />
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {route.caseId && (
          <SegmentedControl aria-label={t("filesPanel.source")} value={source}
            onValueChange={(value) => value && setFilesSource(value as FilesSource)} className="self-stretch text-xs">
            <SegmentedControlIndicator />
            <SegmentedControlItem value="case">{t("filesPanel.case")}</SegmentedControlItem>
            <SegmentedControlItem value="project">{t("filesPanel.project")}</SegmentedControlItem>
          </SegmentedControl>
        )}
        {source === "case" && route.caseId
          ? (item ? <CaseFiles item={item} /> : <p role="status" className="text-muted-fg px-1 text-xs">{t("fileTree.loading")}</p>)
          : <ProjectFiles routeProject={route.projectId ?? item?.project_id ?? null} />}
      </div>
    </section>
  );
}

function CaseFiles({ item }: { item: CaseView }) {
  const { t } = useTranslation();
  const query = useCaseFiles(item.id, item.path !== null && !item.folder_missing);
  const folder = item.stages.find((s) => s.id === item.stage)?.folder ?? "";
  const inStage = (path: string) => folder !== "" && path.split("/").slice(0, -1).includes(folder);
  if (item.path === null) return <p className="text-muted-fg px-1 text-xs">{t("cases.noFolder")}</p>;
  return (
    <>
      <p className="text-muted-fg flex min-w-0 items-center gap-1 px-1 text-xs">
        <code className="min-w-0 truncate" title={item.path}>{item.path}</code>
        <CopyButton text={item.path} label={t("cases.copyPath")} />
      </p>
      {item.folder_missing && <p role="alert" className="text-failed px-1 text-xs">{t("cases.folderMissing")}</p>}
      {query.isError && <p role="alert" className="text-failed px-1 text-xs">{query.error.message}</p>}
      {query.isPending && query.fetchStatus !== "idle" && <p role="status" className="av-shimmer text-muted-fg px-1 text-xs">{t("fileTree.loading")}</p>}
      {query.data && (
        <PathTree paths={query.data} label={t("filesPanel.caseFiles", { title: item.title })} storageKey={`case:${item.id}`}
          initiallyExpanded={folder ? [folder] : []} dim={(path) => folder !== "" && !inStage(path)}
          fileTitle={t("filesPanel.openHint")} onOpen={(path) => openCaseFile(item.id, path)} />
      )}
    </>
  );
}

/** Os projetos que o alternador oferece: os do espaço de trabalho escolhido, ou todos. */
function useCandidates(): Project[] {
  const { i18n } = useTranslation();
  const projects = useEffectiveProjects();
  const scope = useScope();
  return useMemo(() => {
    const space = scope.scope.startsWith("workspace:") ? scope.spaces.find((w) => `workspace:${w.id}` === scope.scope) : undefined;
    if (space) return workspaceMembers(space, projects, i18n.language);
    return [...projects].sort((a, b) => a.name.localeCompare(b.name, i18n.language));
  }, [projects, scope.scope, scope.spaces, i18n.language]);
}

function ProjectFiles({ routeProject }: { routeProject: string | null }) {
  const { t } = useTranslation();
  const candidates = useCandidates();
  const scope = useScope();
  const scoped = scope.scope.startsWith("project:") ? scope.scope.slice(8) : null;
  const [picked, setPicked] = useState<string | null>(null);
  // Trocar de tela volta para o projeto dela; a escolha vale enquanto a pessoa fica onde está.
  useEffect(() => setPicked(null), [routeProject]);
  const all = useEffectiveProjects();
  const known = (id: string | null) => (id && all.some((p) => p.id === id) ? id : null);
  const projectId = known(picked) ?? known(routeProject) ?? known(scoped) ?? candidates[0]?.id ?? null;
  const project = all.find((p) => p.id === projectId);
  const index = useProjectFileIndex(projectId ?? undefined, projectId !== null);
  const store = useWorkspaceStore();
  const navigate = useNavigate();
  const options = project && !candidates.some((p) => p.id === project.id) ? [project, ...candidates] : candidates;
  if (options.length === 0) return <p className="text-muted-fg px-1 text-xs">{t("filesPanel.noProjects")}</p>;
  return (
    <>
      <Select value={projectId ?? ""} onValueChange={(value) => typeof value === "string" && setPicked(value)}
        items={options.map((p) => ({ value: p.id, label: p.name }))}>
        <SelectTrigger aria-label={t("filesPanel.pickProject")} className="h-8 w-full justify-between text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
        </SelectContent>
      </Select>
      {index.isPending && <p role="status" className="av-shimmer text-muted-fg px-1 text-xs">{t("fileTree.loading")}</p>}
      {index.isError && <p role="alert" className="text-failed px-1 text-xs">{index.error.message}</p>}
      {index.data && project && (
        <PathTree key={project.id} paths={index.data.files} truncated={index.data.truncated}
          label={t("sidebar.projectFiles", { name: project.name })} storageKey={`project:${project.id}`}
          fileTitle={t("fileTree.openInEditor")}
          onOpen={(path) => {
            openProjectFile(store, project.id, path);
            void navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
          }} />
      )}
    </>
  );
}
