import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FileClockIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import type { Project, WorkflowDraft } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { Problems } from "@/components/workflows/WorkflowProblems";
import { useAdoptWorkflowDraft, useWorkflowDraftsIn, type WorkflowPlace } from "@/lib/daemon/workflows";
import { projectName } from "@/lib/bot-links";

const nameOf = (w: { name: string; title?: string }) => w.title || w.name;

/** Os rascunhos que um agent escreveu, no alto das Automações: só aparecem quando há algum para adotar. */
export function WorkflowDrafts({ place, projects }: { place: WorkflowPlace; projects: Project[] | undefined }) {
  const { t } = useTranslation();
  const drafts = useWorkflowDraftsIn(place);
  const [adopting, setAdopting] = useState<WorkflowDraft>();
  if (drafts.isError) return <p role="alert" className="text-failed text-sm">{drafts.error.message}</p>;
  if (!drafts.data?.length) return null;
  return (
    <section aria-labelledby="workflow-drafts" className="flex flex-col gap-2">
      <h2 id="workflow-drafts" className="text-sm font-semibold">{t("automations.drafts")}</h2>
      <p className="text-muted-fg text-sm">{t("workflows.drafts.hint")}</p>
        <ul aria-label={t("automations.drafts")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
          {drafts.data.map((draft) => {
            const name = nameOf(draft);
            return (
              <li key={`${draft.project ?? draft.scope}:${draft.name}`} aria-label={name} className="flex flex-col gap-2 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex items-center gap-2 font-medium">
                      <FileClockIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
                      <span className="truncate">{name}</span>
                    </span>
                    <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
                      {draft.title && <span>{draft.name}</span>}
                      <span>{draft.project && place.all ? projectName(projects, draft.project) : t(`workflows.scope.${draft.scope}`)}</span>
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
      {adopting && (
        <AdoptDialog draft={adopting} project={adopting.project ?? (place.all ? null : place.project)} onClose={() => setAdopting(undefined)} />
      )}
    </section>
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
