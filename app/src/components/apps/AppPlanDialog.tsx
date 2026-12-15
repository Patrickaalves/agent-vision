import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangleIcon, CheckIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { toast } from "@ui-sdk/react/toast";
import type { AppPlan, Job, Permissions, PlannedApp } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { useProjects } from "@/lib/daemon";
import { invalidateApps, useAppPlan, useInstallApp } from "@/lib/daemon/apps";
import { useJobs } from "@/lib/jobs";

const NO_PROJECT = "none";

/**
 * O plano de instalação: o que vem (dependências primeiro), o que pede e os valores pedidos. Instalar exige digitar o
 * id do app; o daemon confere esse id e o `plan_hash` antes de abrir o job, e o andamento vem do job.
 */
export function AppPlanDialog({ source, app, version, update = false, project: initialProject, onClose }: {
  source: string;
  app: string;
  version?: string;
  /** Atualizar o app instalado: o plano troca a versão instalada por esta. */
  update?: boolean;
  /** O projeto em que o app foi instalado (na atualização, o mesmo). */
  project?: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const projects = useProjects();
  const planning = useAppPlan();
  const install = useInstallApp();
  const [project, setProject] = useState<string>(initialProject ?? NO_PROJECT);
  const [typed, setTyped] = useState("");
  const [config, setConfig] = useState<Record<string, string>>({});
  const [started, setStarted] = useState<Job>();
  const plan = planning.data;
  const request = { source, app, version, project: project === NO_PROJECT ? null : project, ...(update ? { update: true } : {}) };

  // O plano é refeito quando o projeto muda: a pasta dos workflows (e o hash) depende dele.
  useEffect(() => {
    planning.mutate(request);
    setTyped("");
    // `planning.mutate` muda a cada render; só a troca do pedido importa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, app, version, project, update]);

  // O job no cache (o WebSocket o atualiza); antes da primeira mudança, o que a rota devolveu.
  const jobs = useJobs();
  const job = started && (jobs.data?.find((j) => j.id === started.id) ?? started);
  const finished = job && job.status !== "running";
  useEffect(() => {
    if (!job || !finished) return;
    invalidateApps(qc);
    if (job.status === "done") toast.success(t(update ? "apps.plan.updated" : "apps.plan.installed", { name: plan?.app ?? app }));
  }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps

  const root = plan?.apps.at(-1);
  const missing = root?.config.filter((c) => c.required && !c.default && !config[c.id]?.trim()) ?? [];
  const canInstall = !!plan && typed.trim() === plan.typed_id && missing.length === 0 && !install.isPending && !started;
  const confirm = () => {
    if (!plan) return;
    install.mutate(
      { ...request, plan_hash: plan.plan_hash, typed_id: typed.trim(), config },
      { onSuccess: (created) => setStarted(created) },
    );
  };
  const projectItems = [
    { value: NO_PROJECT, label: t("apps.plan.noProject") },
    ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name })),
  ];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-md">
        <div className="flex max-h-[80vh] flex-col gap-4 overflow-y-auto">
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t(update ? "apps.plan.updateTitle" : "apps.plan.title", { app })}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t(update ? "apps.plan.updateDescription" : "apps.plan.description")}</DialogDescription>
            {plan?.replaces && (
              <p className="text-sm">{t("apps.plan.replaces", { from: plan.replaces, to: plan.version })}</p>
            )}
          </div>

          <Field>
            <FieldLabel>{t("apps.plan.project")}</FieldLabel>
            <Select value={project} items={projectItems} disabled={!!started || update} onValueChange={(next) => setProject(String(next ?? NO_PROJECT))}>
              <SelectTrigger aria-label={t("apps.plan.project")} className="min-w-56 justify-between"><SelectValue /></SelectTrigger>
              <SelectContent>{projectItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
            <FieldDescription>{t("apps.plan.projectHint")}</FieldDescription>
          </Field>

          {planning.isError ? (
            <p role="alert" className="text-failed text-sm">{planning.error.message}</p>
          ) : !plan || planning.isPending ? (
            <p role="status" className="av-shimmer text-muted-fg text-sm">{t("apps.plan.loading")}</p>
          ) : (
            <PlanBody plan={plan} config={config} onConfig={(id, value) => setConfig((c) => ({ ...c, [id]: value }))} disabled={!!started} />
          )}

          {plan && !started && (
            <Field>
              <FieldLabel>{t("apps.plan.typeId", { id: plan.typed_id })}</FieldLabel>
              <Input value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.currentTarget.value)} />
              <FieldDescription>{t("apps.plan.typeIdHint")}</FieldDescription>
            </Field>
          )}

          {job && <Progress job={job} />}
          {install.isError && <p role="alert" className="text-failed text-sm">{install.error.message}</p>}

          <div className="flex justify-end gap-2">
            <DialogClose>{finished ? t("apps.close") : t("apps.cancel")}</DialogClose>
            {!started && (
              <Button className={PRIMARY} disabled={!canInstall} onClick={confirm}>
                {t(update ? "apps.plan.confirmUpdate" : "apps.plan.confirm")}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PlanBody({ plan, config, onConfig, disabled }: {
  plan: AppPlan;
  config: Record<string, string>;
  onConfig: (id: string, value: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const root = plan.apps.at(-1);
  return (
    <div className="flex flex-col gap-3">
      {plan.warnings.length > 0 && (
        <ul className="text-muted-fg flex flex-col gap-1 text-sm">
          {plan.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1.5">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
      {plan.apps.map((planned) => <PlannedAppView key={`${planned.source}/${planned.app}`} planned={planned} />)}
      <WorkflowNote plan={plan} />
      {root && root.config.length > 0 && (
        <fieldset className="border-line flex flex-col gap-2 rounded-lg border p-3 text-sm">
          <legend className="px-1 font-medium">{t("apps.asks.config")}</legend>
          {root.config.map((field) => (
            <Field key={field.id}>
              <FieldLabel>{field.label}{field.required ? " *" : ""}</FieldLabel>
              <Input
                value={config[field.id] ?? ""}
                placeholder={field.default ?? ""}
                disabled={disabled}
                onChange={(e) => onConfig(field.id, e.currentTarget.value)}
              />
            </Field>
          ))}
        </fieldset>
      )}
    </div>
  );
}

function PlannedAppView({ planned }: { planned: PlannedApp }) {
  const { t } = useTranslation();
  return (
    <section aria-label={planned.name} className="border-line flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <p className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{planned.name}</span>
        <span className="text-muted-fg text-xs tabular-nums">{planned.source}/{planned.app} · {planned.version}</span>
        {planned.required_by && <span className="text-muted-fg text-xs">· {t("apps.requiredBy", { app: planned.required_by })}</span>}
      </p>
      <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("apps.detail.items")}</h3>
      <ul aria-label={t("apps.plan.itemsOf", { name: planned.name })} className="flex flex-col gap-1">
        {planned.items.map((item) => (
          <li key={item.item} className="flex flex-wrap gap-x-2">
            <span className="font-mono text-xs">{item.item}</span>
            <span>→ {item.target}</span>
            <span className="text-muted-fg">
              {t(`apps.state.${item.state}`, { defaultValue: item.state })}
              {item.autonomy && ` · ${t(`task.autonomy.${item.autonomy}`)}`}
            </span>
          </li>
        ))}
      </ul>
      <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("apps.detail.asks")}</h3>
      <PermissionFacts permissions={planned.permissions} ceiling={planned.ceiling} />
      {planned.secrets.length > 0 && (
        <p className="text-muted-fg text-xs">
          {t("apps.plan.secrets", { names: planned.secrets.map((s) => s.vault).join(", ") })}
        </p>
      )}
    </section>
  );
}

/** Quantos workflows o plano grava e como cada um chega: pedindo aprovação (projeto) ou aprovado por este plano. */
function WorkflowNote({ plan }: { plan: AppPlan }) {
  const { t } = useTranslation();
  const items = plan.apps.flatMap((a) => a.items).filter((i) => i.becomes === "workflow");
  if (items.length === 0) return null;
  const asks = items.filter((i) => i.state === "needs_approval").length;
  return (
    <p className="text-muted-fg flex items-start gap-1.5 text-xs">
      <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>{asks > 0 ? t("apps.plan.workflowsAsk", { count: asks }) : t("apps.plan.workflowsApproved", { count: items.length })}</span>
    </p>
  );
}

/** O andamento do job da instalação. */
function Progress({ job }: { job: Job }) {
  const { t } = useTranslation();
  if (job.status === "done") {
    return (
      <p role="status" className="text-primary flex items-center gap-1.5 text-sm">
        <CheckIcon aria-hidden className="size-4" /> {t("apps.plan.done")}
      </p>
    );
  }
  if (job.status === "failed" || job.status === "cancelled") {
    return <p role="alert" className="text-failed text-sm">{job.error || t(`apps.plan.${job.status}`)}</p>;
  }
  const progress = job.progress;
  return (
    <div role="status" className="flex flex-col gap-1 text-sm">
      <span>{progress ? t("apps.plan.progress", { step: progress.step, total: progress.total, label: progress.label ?? "" }) : t("apps.plan.running")}</span>
      {progress && progress.total > 0 && (
        <progress className="w-full" max={progress.total} value={progress.step} aria-label={t("apps.plan.running")} />
      )}
    </div>
  );
}

/** Uma lista de termos e valores, como no resumo das aprovações. */
export function Facts({ rows, label }: { rows: [string, ReactNode][]; label?: string }) {
  return (
    <dl aria-label={label} className="border-line grid grid-cols-[fit-content(12rem)_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg border p-3 text-sm">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-muted-fg">{term}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** As permissões que o app declara, em linguagem clara. */
export function PermissionFacts({ permissions, ceiling }: { permissions: Permissions; ceiling: string }) {
  const { t } = useTranslation();
  const none = t("apps.none");
  const list = (values: string[]) => (values.length ? values.join(", ") : none);
  const rows: [string, ReactNode][] = [
    [t("apps.asks.ceiling"), t(`task.autonomy.${ceiling}`)],
    [t("apps.asks.folders"), list(permissions.folders.map((f) => f.path))],
    [t("apps.asks.commands"), list(permissions.commands.map((c) => c.program ?? c.argv.join(" ")))],
    [t("apps.asks.network"), list(permissions.network.map((h) => h.host))],
    [t("apps.asks.mcp"), list(permissions.mcp.map((m) => `${m.server} (${m.access})`))],
    [t("apps.asks.env"), list(permissions.env_pass)],
  ];
  return <Facts rows={rows} label={t("apps.asks.permissions")} />;
}

