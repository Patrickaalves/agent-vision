import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { BotMessageSquareIcon, CalendarClockIcon, CopyIcon, EllipsisIcon, PencilIcon, PlayIcon, ShieldCheckIcon, ShieldXIcon, Trash2Icon, WorkflowIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { toast } from "@ui-sdk/react/toast";
import { api, type Project, type WorkflowEntry, type WorkflowRunItem, type WorkflowScope } from "@/api";
import { CARD, Facts, KindBadge, KindIcon, WhenList } from "@/components/automations/CardParts";
import { PRIMARY } from "@/components/bots/BotsArea";
import { NameField, ScopePicker, useOpenEditor } from "@/components/workflows/NewWorkflowDialog";
import { WorkflowRunStatusBadge } from "@/components/workflows/WorkflowRunDetail";
import { WorkflowRunForm } from "@/components/workflows/WorkflowRunForm";
import { Problems } from "@/components/workflows/WorkflowProblems";
import { useNow } from "@/hooks/use-now";
import type { WhenChip } from "@/lib/automations";
import { cx } from "@/lib/cx";
import { useCreateWorkflow, useDeleteWorkflow, useRequestWorkflowApproval } from "@/lib/daemon/workflows";
import { dateTime, relative } from "@/lib/format";
import { copyName, nameProblem, namesIn } from "@/lib/workflow-new";

const nameOf = (w: { name: string; title?: string }) => w.title || w.name;

const APPROVAL_TEXT = {
  approved: "text-completed",
  pending: "text-waiting",
  needs_approval: "text-waiting",
  refused: "text-failed",
} as const;

/**
 * Um workflow na lista das Automações: quando roda sozinho, a última execução e o que dá para fazer (editar, rodar ou
 * aprovar, duplicar, apagar). Aprovar é na tela Aprovações: daqui só se pede.
 */
export function WorkflowCard({ workflow, project, projects, library, place, when, last, onOpenRun }: {
  workflow: WorkflowEntry;
  /** O projeto do arquivo, ou o escolhido na tela; um global sem nenhum dos dois pergunta ao rodar. */
  project: string | null;
  projects: Project[];
  library: readonly WorkflowEntry[];
  /** O nome do projeto, quando a lista é de todos. */
  place?: string;
  when: readonly WhenChip[];
  last: WorkflowRunItem | undefined;
  onOpenRun: (run: string) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const now = useNow(60_000);
  const openEditor = useOpenEditor();
  const request = useRequestWorkflowApproval();
  const [dialog, setDialog] = useState<"run" | "duplicate" | "delete" | null>(null);
  const name = nameOf(workflow);
  const state = workflow.approval.state;
  const broken = workflow.errors.length > 0;
  const current = projects.find((p) => p.id === project);
  const close = () => setDialog(null);
  const toApprovals = () => void navigate({ to: "/approvals" });
  const askApproval = () => {
    if (project) request.mutate({ name: workflow.name, project }, { onSuccess: toApprovals });
  };
  const edit = () => openEditor(workflow.name, project ? "project" : workflow.scope, project);
  return (
    <li aria-label={name} className={CARD}>
      <div className="flex items-start gap-3">
        <KindIcon icon={WorkflowIcon} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-start justify-between gap-2">
            <span className="truncate text-base font-semibold" title={name}>{name}</span>
            <KindBadge kind="workflow" />
          </span>
          <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
            <span>{place ?? t(`workflows.scope.${workflow.scope}`)}</span>
            <span>· {t("workflows.steps", { count: workflow.steps })}</span>
            <span className={cx("font-medium", APPROVAL_TEXT[state])}>· {t(`workflows.approval.${state}`)}</span>
          </span>
          {workflow.description && <p className="text-muted-fg line-clamp-3 text-sm" title={workflow.description}>{workflow.description}</p>}
        </div>
      </div>
      <WhenList name={name} empty={t("automations.when.ask")}
        chips={when.map((chip) => ({ ...chip, icon: chip.kind === "schedule" ? CalendarClockIcon : BotMessageSquareIcon }))} />
      <Problems errors={workflow.errors} />
      {request.isError && <p role="alert" className="text-failed text-sm">{request.error.message}</p>}
      <Facts>
        <dt>{t("automations.lastRun")}</dt>
        <dd className="flex flex-wrap items-center gap-x-2 tabular-nums">
          {last ? (
            <button type="button" aria-label={t("automations.openLast", { name })} title={dateTime(last.started_at)}
              onClick={() => onOpenRun(last.id)} className="hover:text-fg flex items-center gap-2">
              {relative(last.started_at, now)} <WorkflowRunStatusBadge status={last.status} />
            </button>
          ) : t("bots.card.never")}
        </dd>
      </Facts>
      <div className="mt-auto flex flex-wrap items-center gap-2">
        {state === "approved" ? (
          <Button aria-label={t("workflows.runLabel", { name })} className={PRIMARY} disabled={broken} onClick={() => setDialog("run")}>
            <PlayIcon aria-hidden className="size-4" /> <span>{t("workflows.run.open")}</span>
          </Button>
        ) : state === "refused" ? (
          <span className="text-failed flex items-center gap-1 text-sm"><ShieldXIcon aria-hidden className="size-4" /> {t("workflows.refusedHint")}</span>
        ) : (
          <Button aria-label={t("workflows.approveLabel", { name })} className={PRIMARY}
            disabled={state === "needs_approval" && (broken || !project || request.isPending)} onClick={state === "pending" ? toApprovals : askApproval}>
            <ShieldCheckIcon aria-hidden className="size-4" /> <span>{t("workflows.approve")}</span>
          </Button>
        )}
        <Button aria-label={t("workflows.editLabel", { name })} onClick={edit}>
          <PencilIcon aria-hidden className="size-4" /> <span>{t("workflows.edit")}</span>
        </Button>
        <Menu>
          <MenuTrigger aria-label={t("workflows.library.menu", { name })} title={t("workflows.library.menu", { name })} className="ms-auto">
            <EllipsisIcon aria-hidden className="size-4" />
          </MenuTrigger>
          <MenuContent className="min-w-48">
            <MenuItem value="duplicate" onSelect={() => setDialog("duplicate")}>
              <CopyIcon aria-hidden className="size-4" /> {t("workflows.library.duplicate")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem value="delete" className="text-failed" onSelect={() => setDialog("delete")}>
              <Trash2Icon aria-hidden className="size-4" /> {t("workflows.library.delete")}
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {dialog === "run" && <RunDialog workflow={workflow} project={project} projects={projects} onClose={close} onStarted={onOpenRun} />}
      {dialog === "duplicate" && <DuplicateDialog workflow={workflow} project={current} library={library} onClose={close} />}
      {dialog === "delete" && <DeleteDialog workflow={workflow} project={project} onClose={close} />}
    </li>
  );
}

/** Rodar: as entradas e, no global sem projeto escolhido, em qual projeto. */
function RunDialog({ workflow, project, projects, onClose, onStarted }: {
  workflow: WorkflowEntry;
  project: string | null;
  projects: Project[];
  onClose: () => void;
  onStarted: (run: string) => void;
}) {
  const { t } = useTranslation();
  const [where, setWhere] = useState(project ?? (projects.length === 1 ? projects[0]!.id : null));
  const items = projects.map((p) => ({ value: p.id, label: p.name }));
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto">
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t("automations.run.title", { name: nameOf(workflow) })}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("automations.run.description")}</DialogDescription>
          </div>
          {!project && (
            <Field>
              <FieldLabel>{t("automations.run.project")}</FieldLabel>
              <Select value={where} items={items} placeholder={t("automations.run.pickProject")} onValueChange={(v) => typeof v === "string" && setWhere(v)}>
                <SelectTrigger aria-label={t("automations.run.project")} className="w-full justify-between"><SelectValue /></SelectTrigger>
                <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          )}
          {where && <WorkflowRunForm workflow={workflow} project={where} onStarted={(run) => { onClose(); onStarted(run); }} />}
          <div className="flex justify-end"><DialogClose>{t("workflows.cancel")}</DialogClose></div>
        </div>
      </DialogContent>
    </Dialog>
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
  const taken = namesIn(library, scope, project?.id);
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
