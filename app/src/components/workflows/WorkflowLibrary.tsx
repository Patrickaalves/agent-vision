import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { CopyIcon, EllipsisIcon, PencilIcon, PlayIcon, PlusIcon, SearchIcon, ShieldCheckIcon, ShieldXIcon, Trash2Icon, WorkflowIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Input } from "@ui-sdk/react/input";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { toast } from "@ui-sdk/react/toast";
import { api, type Project, type WorkflowEntry, type WorkflowScope } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { NameField, NewWorkflowDialog, ScopePicker, useOpenEditor } from "@/components/workflows/NewWorkflowDialog";
import { WorkflowRunForm } from "@/components/workflows/WorkflowRunForm";
import { Problems } from "@/components/workflows/WorkflowProblems";
import { cx } from "@/lib/cx";
import { useProjects } from "@/lib/daemon";
import { useCreateWorkflow, useDeleteWorkflow, useRequestWorkflowApproval, useWorkflowLibrary } from "@/lib/daemon/workflows";
import {
  LIBRARY_ORIGINS, LIBRARY_SITUATIONS, NO_FILTER, copyName, filterLibrary, isFiltered, nameProblem, namesIn,
  type LibraryFilter, type LibraryOrigin, type LibrarySituation,
} from "@/lib/workflow-new";

const nameOf = (w: { name: string; title?: string }) => w.title || w.name;

/**
 * A Biblioteca: os workflows que o projeto alcança, com busca e filtros (origem e situação), o «Novo workflow» e, em cada
 * um, editar, aprovar ou rodar, duplicar e apagar (com confirmação). Aprovar é na tela Aprovações: daqui só se pede.
 */
export function WorkflowLibrary({ project, onStarted }: { project: string | null; onStarted: (run: string) => void }) {
  const { t } = useTranslation();
  const library = useWorkflowLibrary(project);
  const projects = useProjects();
  const current = projects.data?.find((p) => p.id === project);
  const [open, setOpen] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<LibraryFilter>(NO_FILTER);
  const [duplicating, setDuplicating] = useState<WorkflowEntry>();
  const [deleting, setDeleting] = useState<WorkflowEntry>();
  const entries = library.data ?? [];
  const shown = filterLibrary(entries, filter);
  const patch = (next: Partial<LibraryFilter>) => setFilter((f) => ({ ...f, ...next }));

  const newButton = (
    <Button className={PRIMARY} onClick={() => setCreating(true)}>
      <PlusIcon aria-hidden className="size-4" /> <span>{t("workflows.new.button")}</span>
    </Button>
  );
  const originItems = LIBRARY_ORIGINS.map((value) => ({ value, label: t(`workflows.library.origin.${value}`) }));
  const situationItems = LIBRARY_SITUATIONS.map((value) => ({ value, label: t(`workflows.library.situation.${value}`) }));

  let body;
  if (library.isError) body = <p role="alert" className="text-failed text-sm">{library.error.message}</p>;
  else if (library.isPending) body = <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>;
  else if (entries.length === 0) {
    body = (
      <div className="border-line flex flex-col items-start gap-2 rounded-lg border border-dashed p-4">
        <p className="text-muted-fg text-sm">{project ? t("workflows.library.empty") : t("workflows.library.emptyGlobal")}</p>
        <p className="text-muted-fg text-sm">{t("workflows.library.emptyCta")}</p>
      </div>
    );
  } else if (shown.length === 0) {
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-muted-fg text-sm">{t("workflows.library.emptyFiltered")}</p>
        <Button onClick={() => setFilter(NO_FILTER)}>{t("workflows.library.clearFilters")}</Button>
      </div>
    );
  } else {
    body = (
      <ul aria-label={t("workflows.tab.library")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
        {shown.map((workflow) => (
          <LibraryRow key={`${workflow.scope}:${workflow.name}`} workflow={workflow} project={project} open={open === workflow.name}
            onToggle={() => setOpen(open === workflow.name ? undefined : workflow.name)} onStarted={onStarted}
            onDuplicate={() => setDuplicating(workflow)} onDelete={() => setDeleting(workflow)} />
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div role="search" className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <SearchIcon aria-hidden className="text-muted-fg pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2" />
          <Input aria-label={t("workflows.library.search")} placeholder={t("workflows.library.search")} value={filter.query}
            className="w-full ps-8" onChange={(e) => patch({ query: e.currentTarget.value })} />
        </div>
        {project && (
          <Select value={filter.origin} items={originItems} onValueChange={(v) => typeof v === "string" && patch({ origin: v as LibraryOrigin })}>
            <SelectTrigger aria-label={t("workflows.library.origin")} className="min-w-40 justify-between"><SelectValue /></SelectTrigger>
            <SelectContent>{originItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <Select value={filter.situation} items={situationItems}
          onValueChange={(v) => typeof v === "string" && patch({ situation: v as LibrarySituation })}>
          <SelectTrigger aria-label={t("workflows.library.situation")} className="min-w-44 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{situationItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        {isFiltered(filter) && entries.length > 0 && (
          <span className="text-muted-fg text-xs tabular-nums">{t("workflows.library.count", { shown: shown.length, total: entries.length })}</span>
        )}
        <span className="ms-auto">{newButton}</span>
      </div>
      {body}
      {creating && <NewWorkflowDialog project={current} library={entries} onClose={() => setCreating(false)} />}
      {duplicating && <DuplicateDialog workflow={duplicating} project={current} library={entries} onClose={() => setDuplicating(undefined)} />}
      {deleting && <DeleteDialog workflow={deleting} project={project} onClose={() => setDeleting(undefined)} />}
    </div>
  );
}

const APPROVAL_TEXT = {
  approved: "text-completed",
  pending: "text-waiting",
  needs_approval: "text-waiting",
  refused: "text-failed",
} as const;

function LibraryRow({ workflow, project, open, onToggle, onStarted, onDuplicate, onDelete }: {
  workflow: WorkflowEntry;
  project: string | null;
  open: boolean;
  onToggle: () => void;
  onStarted: (run: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openEditor = useOpenEditor();
  const request = useRequestWorkflowApproval();
  const name = nameOf(workflow);
  const state = workflow.approval.state;
  const broken = workflow.errors.length > 0;
  const toApprovals = () => void navigate({ to: "/approvals" });
  const askApproval = () => {
    if (!project) return;
    request.mutate({ name: workflow.name, project }, { onSuccess: toApprovals });
  };
  const edit = () => openEditor(workflow.name, project ? "project" : workflow.scope, project);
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
          <Button aria-label={t("workflows.editLabel", { name })} onClick={edit}>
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
          <Menu>
            <MenuTrigger aria-label={t("workflows.library.menu", { name })} title={t("workflows.library.menu", { name })}>
              <EllipsisIcon aria-hidden className="size-4" />
            </MenuTrigger>
            <MenuContent className="min-w-48">
              <MenuItem value="edit" onSelect={edit}>
                <PencilIcon aria-hidden className="size-4" /> {t("workflows.edit")}
              </MenuItem>
              <MenuItem value="duplicate" onSelect={onDuplicate}>
                <CopyIcon aria-hidden className="size-4" /> {t("workflows.library.duplicate")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem value="delete" className="text-failed" onSelect={onDelete}>
                <Trash2Icon aria-hidden className="size-4" /> {t("workflows.library.delete")}
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </div>
      <Problems errors={workflow.errors} />
      {request.isError && <p role="alert" className="text-failed text-sm">{request.error.message}</p>}
      {open && project && state === "approved" && <WorkflowRunForm workflow={workflow} project={project} onStarted={onStarted} />}
    </li>
  );
}

/** Duplicar: lê o texto de agora e cria a cópia com o nome novo (nunca substitui), depois abre o editor dela. */
function DuplicateDialog({ workflow, project, library, onClose }: {
  workflow: WorkflowEntry;
  project: Project | undefined;
  library: readonly WorkflowEntry[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const create = useCreateWorkflow();
  const openEditor = useOpenEditor();
  const [scope, setScope] = useState<WorkflowScope>(project ? "project" : "global");
  const taken = namesIn(library, scope);
  const [name, setName] = useState(() => copyName(workflow.name, library.map((w) => w.name)));
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();
  const title = t("workflows.duplicate.title", { name: nameOf(workflow) });
  const confirm = async () => {
    const trimmed = name.trim();
    if (nameProblem(trimmed, taken) || reading || create.isPending) return;
    setError(undefined);
    setReading(true);
    try {
      // O arquivo que a lista mostra: o do projeto, ou o global quando é ele que vale.
      const source = (await api.workflowYaml(workflow.name, workflow.scope === "project" ? project?.id ?? null : null)).source;
      create.mutate({ name: trimmed, scope, project: scope === "project" ? project?.id ?? null : null, source }, {
        onSuccess: (view) => {
          toast.success(scope === "project" ? t("workflows.new.createdProject", { name: view.name }) : t("workflows.new.created", { name: view.name }));
          onClose();
          openEditor(view.name, scope, project?.id ?? null);
        },
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-sm">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("workflows.duplicate.description")}</DialogDescription>
          </div>
          <NameField value={name} onChange={setName} taken={taken} showError />
          <ScopePicker scope={scope} onChange={setScope} project={project} />
          {(error || create.isError) && <p role="alert" className="text-failed text-sm break-words">{error ?? create.error?.message}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose>{t("workflows.cancel")}</DialogClose>
            <Button type="submit" className={PRIMARY} disabled={reading || create.isPending || (scope === "project" && !project)}>
              <CopyIcon aria-hidden className="size-4" /> <span>{t("workflows.duplicate.confirm")}</span>
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Apagar pede confirmação: o arquivo sai, e no projeto a aprovação sai junto. */
function DeleteDialog({ workflow, project, onClose }: { workflow: WorkflowEntry; project: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const remove = useDeleteWorkflow();
  const name = nameOf(workflow);
  const title = t("workflows.delete.title", { name });
  const confirm = () => {
    remove.mutate({ name: workflow.name, scope: workflow.scope, project: workflow.scope === "project" ? project : null }, {
      onSuccess: () => {
        toast.success(t("workflows.delete.done", { name }));
        onClose();
      },
    });
  };
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">
            {workflow.scope === "project" ? t("workflows.delete.project") : t("workflows.delete.global")}
          </AlertDialogDescription>
        </div>
        {remove.isError && <p role="alert" className="text-failed text-sm">{remove.error.message}</p>}
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("workflows.cancel")}</AlertDialogClose>
          <Button className="text-failed" disabled={remove.isPending} data-agent-confirm={title} onClick={confirm}>
            <Trash2Icon aria-hidden className="size-4" /> <span>{t("workflows.delete.confirm")}</span>
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
