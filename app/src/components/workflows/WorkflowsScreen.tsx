import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { FileClockIcon, PencilIcon, PlayIcon, ShieldCheckIcon, ShieldXIcon, WorkflowIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import type { WorkflowDiagnostic, WorkflowDraft, WorkflowEntry } from "@/api";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { WorkflowRunForm } from "@/components/workflows/WorkflowRunForm";
import { WorkflowRuns } from "@/components/workflows/WorkflowRuns";
import { cx } from "@/lib/cx";
import { useProjects } from "@/lib/daemon";
import { useAdoptWorkflowDraft, useRequestWorkflowApproval, useWorkflowDrafts, useWorkflowLibrary } from "@/lib/daemon/workflows";
import { validateRootSearch } from "@/router-search";

export type WorkflowsTab = "library" | "runs" | "drafts";
export type WorkflowsNavigation = { tab?: WorkflowsTab; project?: string | null; run?: string | null };

/** O valor do seletor para «só os globais» (sem projeto). */
const GLOBAL = "__global__";

/**
 * `#/workflows`: a Biblioteca (os workflows que o projeto alcança, com o estado de aprovação e o formulário de execução),
 * as Execuções (lista e detalhe com a linha do tempo por passo) e os Rascunhos (adotar). Aprovar é na tela Aprovações:
 * daqui só se pede. A aba, o projeto e a execução aberta ficam na URL.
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
          <TabsTab value="runs">{t("workflows.tab.runs")}</TabsTab>
          <TabsTab value="drafts">{t("workflows.tab.drafts")}</TabsTab>
        </TabsList>
        <TabsPanel value="library">
          {tab === "library" && <Library project={project} onStarted={(id) => onNavigate({ tab: "runs", run: id })} />}
        </TabsPanel>
        <TabsPanel value="runs">
          {tab === "runs" && <WorkflowRuns project={project} selected={run} onSelect={(id) => onNavigate({ run: id })} />}
        </TabsPanel>
        <TabsPanel value="drafts">
          {tab === "drafts" && <Drafts project={project} />}
        </TabsPanel>
      </Tabs>
    </AreaPage>
  );
}

/** Os problemas que impedem de rodar, com a linha (os três primeiros). */
export function Problems({ errors }: { errors: readonly WorkflowDiagnostic[] }) {
  const { t } = useTranslation();
  if (errors.length === 0) return null;
  return (
    <ul aria-label={t("workflows.errors")} className="text-failed flex flex-col gap-0.5 text-xs">
      {errors.slice(0, 3).map((d, i) => (
        <li key={i}>
          {d.line > 0 && <span className="tabular-nums">{t("workflows.errorLine", { line: d.line, col: d.col })} </span>}
          {d.message}
          {d.fix && <span className="text-muted-fg"> {d.fix}</span>}
        </li>
      ))}
      {errors.length > 3 && <li className="text-muted-fg">{t("workflows.moreErrors", { count: errors.length - 3 })}</li>}
    </ul>
  );
}

const nameOf = (w: { name: string; title?: string }) => w.title || w.name;

function Library({ project, onStarted }: { project: string | null; onStarted: (run: string) => void }) {
  const { t } = useTranslation();
  const library = useWorkflowLibrary(project);
  const [open, setOpen] = useState<string>();
  if (library.isError) return <p role="alert" className="text-failed text-sm">{library.error.message}</p>;
  if (library.isPending) return <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>;
  if (library.data.length === 0) {
    return <p className="text-muted-fg text-sm">{project ? t("workflows.library.empty") : t("workflows.library.emptyGlobal")}</p>;
  }
  return (
    <ul aria-label={t("workflows.tab.library")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
      {library.data.map((workflow) => (
        <LibraryRow key={workflow.name} workflow={workflow} project={project} open={open === workflow.name}
          onToggle={() => setOpen(open === workflow.name ? undefined : workflow.name)} onStarted={onStarted} />
      ))}
    </ul>
  );
}

const APPROVAL_TEXT = {
  approved: "text-completed",
  pending: "text-waiting",
  needs_approval: "text-waiting",
  refused: "text-failed",
} as const;

function LibraryRow({ workflow, project, open, onToggle, onStarted }: {
  workflow: WorkflowEntry;
  project: string | null;
  open: boolean;
  onToggle: () => void;
  onStarted: (run: string) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const request = useRequestWorkflowApproval();
  const name = nameOf(workflow);
  const state = workflow.approval.state;
  const broken = workflow.errors.length > 0;
  const toApprovals = () => void navigate({ to: "/approvals" });
  const askApproval = () => {
    if (!project) return;
    request.mutate({ name: workflow.name, project }, { onSuccess: toApprovals });
  };
  return (
    <li aria-label={name} className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-2 font-medium">
            <WorkflowIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </span>
          <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
            {workflow.title && <span>{workflow.name}</span>}
            <span>{t(`workflows.scope.${workflow.scope}`)}</span>
            <span>· {t("workflows.steps", { count: workflow.steps })}</span>
            <span className={cx("font-medium", APPROVAL_TEXT[state])}>· {t(`workflows.approval.${state}`)}</span>
          </span>
          {workflow.description && <p className="text-muted-fg text-sm">{workflow.description}</p>}
        </div>
        <div className="flex shrink-0 gap-2">
          <Button aria-label={t("workflows.editLabel", { name })}
            onClick={() => void navigate({
              to: "/workflows/$name/edit",
              params: { name: workflow.name },
              search: (s) => ({ ...validateRootSearch(s), ...(project ? { project } : {}) }),
            })}>
            <PencilIcon aria-hidden className="size-4" /> <span>{t("workflows.edit")}</span>
          </Button>
          {state === "approved" ? (
            <Button aria-label={t("workflows.runLabel", { name })} aria-expanded={open} className={open ? undefined : PRIMARY}
              disabled={broken || !project} title={!project ? t("workflows.run.needsProject") : undefined} onClick={onToggle}>
              <PlayIcon aria-hidden className="size-4" /> <span>{open ? t("workflows.run.close") : t("workflows.run.open")}</span>
            </Button>
          ) : state === "pending" ? (
            <Button aria-label={t("workflows.approveLabel", { name })} className={PRIMARY} onClick={toApprovals}>
              <ShieldCheckIcon aria-hidden className="size-4" /> <span>{t("workflows.approve")}</span>
            </Button>
          ) : state === "needs_approval" ? (
            <Button aria-label={t("workflows.approveLabel", { name })} className={PRIMARY} disabled={broken || !project || request.isPending}
              onClick={askApproval}>
              <ShieldCheckIcon aria-hidden className="size-4" /> <span>{t("workflows.approve")}</span>
            </Button>
          ) : (
            <span className="text-failed flex items-center gap-1 text-sm">
              <ShieldXIcon aria-hidden className="size-4" /> {t("workflows.refusedHint")}
            </span>
          )}
        </div>
      </div>
      <Problems errors={workflow.errors} />
      {request.isError && <p role="alert" className="text-failed text-sm">{request.error.message}</p>}
      {open && project && state === "approved" && <WorkflowRunForm workflow={workflow} project={project} onStarted={onStarted} />}
    </li>
  );
}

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
