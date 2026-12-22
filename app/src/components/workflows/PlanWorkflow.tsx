// O item do plano que é um workflow (ADR 0066): o nome, os passos com a CLI e a autonomia e, se algum passo vai além de
// editar, o aviso de que aprovar o plano aprova essa autonomia. Com a execução, o link para ela.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { TriangleAlertIcon, WorkflowIcon } from "lucide-react";
import type { PlannedWorkflow } from "@/api";
import { useWorkflowLibrary } from "@/lib/daemon/workflows";
import { WorkflowSteps } from "./WorkflowSteps";

export function PlanWorkflow({ project, workflow, run }: { project: string; workflow: PlannedWorkflow; run?: string | null }) {
  const { t } = useTranslation();
  const entry = useWorkflowLibrary(project).data?.find((w) => w.name === workflow.name);
  const name = entry?.title || workflow.name;
  const strong = entry?.summary?.steps.some((s) => s.autonomy === "full" || s.autonomy === "ask") ?? false;
  const inputs = Object.entries(workflow.inputs).filter(([, v]) => v.trim() !== "");
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex flex-wrap items-center gap-1.5 font-medium">
        <WorkflowIcon aria-hidden className="size-3.5" /> {t("workflows.plan.item", { name })}
        {run && (
          <Link to="/automations/runs" search={{ run }} className="text-primary text-xs font-normal underline">
            {t("workflows.plan.openRun")}
          </Link>
        )}
      </p>
      {!entry && <p className="text-failed">{t("workflows.plan.missing", { name: workflow.name })}</p>}
      {entry?.summary && <WorkflowSteps summary={entry.summary} label={t("workflows.request.steps", { name })} />}
      {strong && (
        <p role="note" className="text-cancelled flex items-start gap-1">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> {t("workflows.plan.strong")}
        </p>
      )}
      {inputs.length > 0 && (
        <dl aria-label={t("workflows.request.inputs")} className="grid gap-x-3 sm:grid-cols-[max-content_1fr]">
          {inputs.map(([id, value]) => (
            <div key={id} className="contents">
              <dt className="text-muted-fg">{id}</dt>
              <dd className="line-clamp-2 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
