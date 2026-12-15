import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FileClockIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import type { WorkflowDraft } from "@/api";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { WorkflowLibrary } from "@/components/workflows/WorkflowLibrary";
import { Problems } from "@/components/workflows/WorkflowProblems";
import { WorkflowHistory } from "@/components/workflows/WorkflowHistory";
import { WorkflowLive } from "@/components/workflows/WorkflowLive";
import { WorkflowRuns } from "@/components/workflows/WorkflowRuns";
import { WorkflowSchedules } from "@/components/workflows/WorkflowSchedules";
import { useProjects } from "@/lib/daemon";
import { useAdoptWorkflowDraft, useWorkflowDrafts } from "@/lib/daemon/workflows";

export type WorkflowsTab = "library" | "live" | "runs" | "scheduled" | "history" | "drafts";
export type WorkflowsNavigation = { tab?: WorkflowsTab; project?: string | null; run?: string | null };

/** O valor do seletor para «só os globais» (sem projeto). */
const GLOBAL = "__global__";

/**
 * `#/workflows`: a Biblioteca (os workflows que o projeto alcança, com o estado de aprovação e o formulário de execução),
 * Ao vivo (o que roda agora), as Execuções (lista e detalhe com a linha do tempo por passo), os Agendados (horários com
 * entradas fixas), o Histórico (aprovações, execuções e confirmações) e os Rascunhos (adotar). Aprovar é na tela
 * Aprovações: daqui só se pede. A aba, o projeto e a execução aberta ficam na URL.
 */
export function WorkflowsScreen({ tab, project, run, onNavigate }: {
  tab: WorkflowsTab;
  project: string | null;
  run: string | null;
  onNavigate: (next: WorkflowsNavigation) => void;
}) {
  const { t } = useTranslation();
  const projects = useProjects();
  const items = [
    { value: GLOBAL, label: t("workflows.project.global") },
    ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name })),
  ];
  return (
    <AreaPage title={t("workflows.screen.title")} subtitle={t("workflows.screen.subtitle")}
      actions={
        <Select value={project ?? GLOBAL} items={items}
          onValueChange={(value) => typeof value === "string" && onNavigate({ project: value === GLOBAL ? null : value, run: null })}>
          <SelectTrigger aria-label={t("workflows.project.label")} title={t("workflows.project.label")} className="min-w-56 justify-between">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
      }>
      <Tabs value={tab} onValueChange={(value) => onNavigate({ tab: value as WorkflowsTab })} className="flex min-h-0 flex-col">
        <TabsList aria-label={t("workflows.tabs")} className="mb-3 shrink-0">
          <TabsTab value="library">{t("workflows.tab.library")}</TabsTab>
          <TabsTab value="live">{t("workflowRuns.tab.live")}</TabsTab>
          <TabsTab value="runs">{t("workflows.tab.runs")}</TabsTab>
          <TabsTab value="scheduled">{t("workflowRuns.tab.scheduled")}</TabsTab>
          <TabsTab value="history">{t("workflowRuns.tab.history")}</TabsTab>
          <TabsTab value="drafts">{t("workflows.tab.drafts")}</TabsTab>
        </TabsList>
        <TabsPanel value="library">
          {tab === "library" && <WorkflowLibrary project={project} onStarted={(id) => onNavigate({ tab: "runs", run: id })} />}
        </TabsPanel>
        <TabsPanel value="live">
          {tab === "live" && (
            <WorkflowLive project={project} selected={run} onSelect={(id) => onNavigate({ run: id })}
              onLibrary={() => onNavigate({ tab: "library", run: null })} />
          )}
        </TabsPanel>
        <TabsPanel value="runs">
          {tab === "runs" && <WorkflowRuns project={project} selected={run} onSelect={(id) => onNavigate({ run: id })} />}
        </TabsPanel>
        <TabsPanel value="scheduled">
          {tab === "scheduled" && <WorkflowSchedules project={project} onOpenRun={(id) => onNavigate({ tab: "runs", run: id })} />}
        </TabsPanel>
        <TabsPanel value="history">
          {tab === "history" && <WorkflowHistory project={project} onOpenRun={(id) => onNavigate({ tab: "runs", run: id })} />}
        </TabsPanel>
        <TabsPanel value="drafts">
          {tab === "drafts" && <Drafts project={project} />}
        </TabsPanel>
      </Tabs>
    </AreaPage>
  );
}

const nameOf = (w: { name: string; title?: string }) => w.title || w.name;

function Drafts({ project }: { project: string | null }) {
  const { t } = useTranslation();
  const drafts = useWorkflowDrafts(project);
  const [adopting, setAdopting] = useState<WorkflowDraft>();
  if (drafts.isError) return <p role="alert" className="text-failed text-sm">{drafts.error.message}</p>;
  if (drafts.isPending) return <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-fg text-sm">{t("workflows.drafts.hint")}</p>
      {drafts.data.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("workflows.drafts.empty")}</p>
      ) : (
        <ul aria-label={t("workflows.tab.drafts")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
          {drafts.data.map((draft) => {
            const name = nameOf(draft);
            return (
              <li key={`${draft.scope}:${draft.name}`} aria-label={name} className="flex flex-col gap-2 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex items-center gap-2 font-medium">
                      <FileClockIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
                      <span className="truncate">{name}</span>
                    </span>
                    <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
                      {draft.title && <span>{draft.name}</span>}
                      <span>{t(`workflows.scope.${draft.scope}`)}</span>
                      <span>· {t("workflows.steps", { count: draft.steps })}</span>
                    </span>
                    {draft.description && <p className="text-muted-fg text-sm">{draft.description}</p>}
                  </div>
                  <Button aria-label={t("workflows.drafts.adoptLabel", { name })} className={PRIMARY} disabled={draft.exists}
                    onClick={() => setAdopting(draft)}>
                    {t("workflows.drafts.adopt")}
                  </Button>
                </div>
                {draft.exists && <p className="text-waiting text-sm">{t("workflows.drafts.exists")}</p>}
                <Problems errors={draft.errors} />
              </li>
            );
          })}
        </ul>
      )}
      {adopting && <AdoptDialog draft={adopting} project={project} onClose={() => setAdopting(undefined)} />}
    </div>
  );
}

/** Confirma adotar: o efeito depende do lugar (o do projeto pede aprovação; o global vira confiável). */
function AdoptDialog({ draft, project, onClose }: { draft: WorkflowDraft; project: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const adopt = useAdoptWorkflowDraft();
  const name = nameOf(draft);
  const title = t("workflows.drafts.adoptTitle", { name });
  const confirm = () => {
    adopt.mutate(
      { name: draft.name, scope: draft.scope, project },
      {
        onSuccess: () => {
          toast.success(t("workflows.drafts.adopted", { name }));
          onClose();
        },
      },
    );
  };
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">
            {draft.scope === "project" ? t("workflows.drafts.adoptProject") : t("workflows.drafts.adoptGlobal")}
          </AlertDialogDescription>
        </div>
        {adopt.isError && <p role="alert" className="text-failed text-sm">{adopt.error.message}</p>}
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("workflows.cancel")}</AlertDialogClose>
          <Button className={PRIMARY} disabled={adopt.isPending} data-agent-confirm={title} onClick={confirm}>
            {t("workflows.drafts.adoptConfirm")}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
