// Workflows e apps do Dify de uma etapa: os fixados, os modelos prontos para ela e o que já rodou para o chamado.
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { PencilIcon, PinOffIcon, PlayIcon, SparklesIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import type { CaseRun, CaseSettings, CaseStage, CaseStageState, CaseView, WorkflowEntry, WorkflowTemplate } from "@/api";
import { RunTest } from "@/components/dify/DifyAppDetail";
import { AskWorkflowDialog } from "@/components/workflows/NewWorkflowDialog";
import { WorkflowRunDetail } from "@/components/workflows/WorkflowRunDetail";
import { WorkflowRunForm } from "@/components/workflows/WorkflowRunForm";
import { WorkflowSteps } from "@/components/workflows/WorkflowSteps";
import { editOf, knownInputs } from "@/lib/cases";
import { useProjects } from "@/lib/daemon";
import { useAddCaseRun, useCaseContext, useEditCase, useSaveCaseSettings } from "@/lib/daemon/cases";
import { useDifyApp, useDifyApps, useDifyStatus } from "@/lib/daemon/dify";
import { useCreateWorkflow, useWorkflowLibrary, useWorkflowTemplates } from "@/lib/daemon/workflows";
import { dateTimeShort } from "@/lib/format";
import { Choice } from "./parts";

const ROW = "flex flex-wrap items-center gap-2 px-3 py-2";
const LIST = "border-line divide-line divide-y rounded-lg border";
const SMALL = "h-auto px-2 py-1 text-xs";

type Props = { item: CaseView; stage: CaseStageState; settings: CaseSettings };

export function CaseAutomation(props: Props) {
  const { t } = useTranslation();
  const { item, stage } = props;
  const runs = item.runs.filter((run) => run.kind !== "chat" && run.stage === stage.id).reverse();
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Workflows {...props} />
      <DifyApps {...props} />
      {runs.length > 0 && (
        <section aria-label={t("cases.runs")} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t("cases.runs")}</h3>
          <ul className={LIST}>{runs.map((run, i) => <RunRow key={`${run.target}${run.at}`} run={run} first={i === 0} />)}</ul>
        </section>
      )}
    </div>
  );
}

/** Fixar e soltar mexe no processo, então vale para todos os chamados. */
function usePins({ settings, stage }: Props) {
  const { t } = useTranslation();
  const save = useSaveCaseSettings();
  const change = (patch: (stage: CaseStage) => Partial<CaseStage>) => save.mutateAsync({
    ...settings, stages: settings.stages.map((s) => s.id === stage.id ? { ...s, ...patch(s) } : s),
  }).catch((e: unknown) => void toast.error(t("cases.error"), { description: e instanceof Error ? e.message : undefined }));
  return { change, pending: save.isPending, defined: settings.stages.find((s) => s.id === stage.id)! };
}

function Workflows(props: Props) {
  const { t } = useTranslation();
  const { item, stage } = props;
  const pins = usePins(props);
  const projects = useProjects().data ?? [];
  const project = projects.find((p) => p.id === item.project_id) ?? null;
  const edit = useEditCase();
  const library = useWorkflowLibrary(project?.id ?? null);
  const templates = useWorkflowTemplates();
  const create = useCreateWorkflow();
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const entries = library.data ?? [];
  const pinned = pins.defined.workflows;
  const ready = (templates.data ?? []).filter((template) =>
    template.case_stage === stage.id && (!template.case_kinds?.length || template.case_kinds.includes(item.kind)) && !pinned.includes(template.id));
  const others = entries.filter((entry) => !pinned.includes(entry.name) && !ready.some((template) => template.id === entry.name));
  const pin = (name: string) => pins.change((s) => ({ workflows: [...s.workflows.filter((w) => w !== name), name] }));
  // A cópia é do usuário: fica na biblioteca global com o nome do modelo e pode ser editada ou apagada.
  const use = async (template: WorkflowTemplate) => {
    try {
      if (!entries.some((entry) => entry.name === template.id)) await create.mutateAsync({ name: template.id, scope: "global", project: null, template: template.id });
      await pin(template.id);
      setOpen(template.id);
    } catch (e) {
      toast.error(t("cases.error"), { description: e instanceof Error ? e.message : undefined });
    }
  };

  return (
    <section aria-label={t("cases.workflows")} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{t("cases.workflows")}</h3>
        {projects.length > 0 && (
          <Choice label={t("cases.project")} className="ms-auto" value={project?.id ?? ""} placeholder={t("cases.project.choose")}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(id) => edit.mutate({ id: item.id, edit: editOf(item, { project_id: id }) })} />
        )}
      </div>
      {!project && <p className="text-waiting text-xs">{t("cases.workflows.needProject")}</p>}
      {library.isError && <p role="alert" className="text-failed text-sm">{library.error.message}</p>}
      <ul className={LIST}>
        {pinned.map((name) => {
          const entry = entries.find((e) => e.name === name);
          const title = entry?.title || (entry ? name : t("cases.workflows.gone", { name }));
          return (
            <li key={name} className={ROW}>
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-sm font-medium">{title}</p>
                {entry?.description && <p className="text-muted-fg text-xs">{entry.description}</p>}
                {entry?.summary && <WorkflowSteps summary={entry.summary} label={t("cases.workflows.steps", { name: title })} className="mt-1.5" />}
              </div>
              {entry && (
                <>
                  <Link to="/workflows/$name/edit" params={{ name }} search={entry.scope === "project" && project ? { project: project.id } : {}}
                    aria-label={t("cases.workflows.edit", { name: title })} title={t("cases.workflows.edit", { name: title })} className="text-muted-fg hover:text-fg p-1">
                    <PencilIcon aria-hidden className="size-3.5" />
                  </Link>
                  <Button className={SMALL} disabled={!project} aria-expanded={open === name} onClick={() => setOpen(open === name ? null : name)}><PlayIcon aria-hidden className="size-3.5" /> {t("cases.run")}</Button>
                </>
              )}
              <Unpin name={title} disabled={pins.pending} onClick={() => void pins.change((s) => ({ workflows: s.workflows.filter((w) => w !== name) }))} />
              {entry && project && open === name && <RunWorkflow item={item} stage={stage.id} workflow={entry} project={project.id} onDone={() => setOpen(null)} />}
            </li>
          );
        })}
        {ready.map((template) => {
          const title = t(`workflows.template.${template.id}.title`, { defaultValue: template.title ?? template.id });
          return (
            <li key={template.id} className={ROW}>
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-sm font-medium">{title} <span className="text-muted-fg text-xs font-normal">· {t("cases.workflows.ready")}</span></p>
                <p className="text-muted-fg text-xs">{t(`workflows.template.${template.id}.text`, { defaultValue: template.description ?? "" })}</p>
              </div>
              <Button className={SMALL} disabled={library.isPending || create.isPending || pins.pending} aria-label={t("cases.workflows.useLabel", { name: title })} onClick={() => void use(template)}>{t("cases.workflows.use")}</Button>
            </li>
          );
        })}
        {pinned.length + ready.length === 0 && <li className={`${ROW} text-muted-fg text-sm`}>{t("cases.workflows.empty")}</li>}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button className={SMALL} disabled={library.isPending} onClick={() => setAsking(true)}><SparklesIcon aria-hidden className="size-3.5" /> {t("workflows.ask.button")}</Button>
      {others.length > 0 && (
        <Choice label={t("cases.workflows.add")} value="" placeholder={t("cases.workflows.add")}
          options={others.map((entry) => ({ value: entry.name, label: entry.title || entry.name }))} onChange={(name) => void pin(name)} />
      )}
      </div>
      {/* O que a IA criar já fica fixado nesta etapa. */}
      {asking && <AskWorkflowDialog project={project ?? undefined} library={entries} caseStage={stage.name} onCreated={pin} onClose={() => setAsking(false)} />}
    </section>
  );
}

function RunWorkflow({ item, stage, workflow, project, onDone }: { item: CaseView; stage: string; workflow: WorkflowEntry; project: string; onDone: () => void }) {
  const { t } = useTranslation();
  const context = useCaseContext(item.id, stage);
  const add = useAddCaseRun();
  if (context.isPending) return <p role="status" className="text-muted-fg basis-full text-sm">{t("cases.context.loading")}</p>;
  return (
    <div className="basis-full">
      {/* Sem o contexto, o workflow ainda roda: a entrada fica vazia e a pessoa vê o motivo. */}
      {context.isError && <p role="alert" className="text-failed text-sm">{context.error.message}</p>}
      <WorkflowRunForm workflow={workflow} project={project} known={knownInputs(item, context.data ?? "")} onStarted={(run) => {
        add.mutate({ id: item.id, run: { kind: "workflow", stage, target: run, title: workflow.title || workflow.name, output: null } }, {
          onError: (e) => toast.error(t("cases.error"), { description: e.message }),
        });
        onDone();
      }} />
    </div>
  );
}

function DifyApps(props: Props) {
  const { t } = useTranslation();
  const { item, stage } = props;
  const pins = usePins(props);
  const status = useDifyStatus();
  const apps = useDifyApps(status.data?.ready ?? false);
  const [open, setOpen] = useState<string | null>(null);
  const pinned = pins.defined.dify;
  const others = (apps.data?.apps ?? []).filter((app) => app.has_key && !pinned.some((p) => p.id === app.id));
  return (
    <section aria-label={t("cases.dify")} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t("cases.dify")}</h3>
      {status.data && !status.data.ready && (
        <p className="text-muted-fg text-sm">{t("cases.dify.off")} <Link to="/dify" className="text-primary underline">{t("cases.dify.configure")}</Link></p>
      )}
      {apps.isError && <p role="alert" className="text-failed text-sm">{apps.error.message}</p>}
      {status.data?.ready && apps.isSuccess && pinned.length + others.length === 0 && <p className="text-muted-fg text-sm">{t("cases.dify.empty")}</p>}
      {pinned.length > 0 && (
        <ul className={LIST}>
          {pinned.map((app) => (
            <li key={app.id} className={ROW}>
              <p className="min-w-0 flex-1 basis-48 truncate text-sm font-medium">{app.name}</p>
              <Button className={SMALL} disabled={!status.data?.ready} aria-expanded={open === app.id} onClick={() => setOpen(open === app.id ? null : app.id)}><PlayIcon aria-hidden className="size-3.5" /> {t("cases.run")}</Button>
              <Unpin name={app.name} disabled={pins.pending} onClick={() => void pins.change((s) => ({ dify: s.dify.filter((a) => a.id !== app.id) }))} />
              {open === app.id && <RunDify item={item} stage={stage.id} id={app.id} name={app.name} />}
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <Choice label={t("cases.dify.add")} className="self-start" value="" placeholder={t("cases.dify.add")}
          options={others.map((app) => ({ value: app.id, label: app.name }))}
          onChange={(id) => void pins.change((s) => ({ dify: [...s.dify, { id, name: others.find((app) => app.id === id)?.name ?? id }] }))} />
      )}
    </section>
  );
}

function RunDify({ item, stage, id, name }: { item: CaseView; stage: string; id: string; name: string }) {
  const { t } = useTranslation();
  const app = useDifyApp(id);
  const context = useCaseContext(item.id, stage);
  const add = useAddCaseRun();
  if (app.isError) return <p role="alert" className="text-failed basis-full text-sm">{app.error.message}</p>;
  if (app.isPending || context.isPending) return <p role="status" className="text-muted-fg basis-full text-sm">{t("cases.context.loading")}</p>;
  return (
    <div className="basis-full">
      <RunTest id={id} inputs={app.data.inputs} known={knownInputs(item, context.data ?? "")} onResult={(result) => {
        if (result.status !== "succeeded") return;
        const output = typeof result.outputs === "string" ? result.outputs : JSON.stringify(result.outputs, null, 2);
        add.mutate({ id: item.id, run: { kind: "dify", stage, target: id, title: name, output } }, {
          onSuccess: () => toast.success(t("cases.dify.saved")),
          onError: (e) => toast.error(t("cases.error"), { description: e.message }),
        });
      }} />
    </div>
  );
}

function Unpin({ name, disabled, onClick }: { name: string; disabled: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  const label = t("cases.unpin", { name });
  return <Button className="text-muted-fg size-7 border-transparent bg-transparent p-0 shadow-none" aria-label={label} title={label} disabled={disabled} onClick={onClick}><PinOffIcon aria-hidden className="size-3.5" /></Button>;
}

function RunRow({ run, first }: { run: CaseRun; first: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(first);
  const [id, setId] = useState(run.target);
  return (
    <li className="flex flex-col gap-2 px-3 py-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex flex-wrap items-baseline gap-2 text-left text-sm">
        <span className="font-medium">{run.title}</span>
        <span className="text-muted-fg text-xs">{t(`cases.run.${run.kind}`)}</span>
        <time dateTime={run.at} className="text-muted-fg ms-auto text-xs">{dateTimeShort(run.at)}</time>
      </button>
      {open && (run.kind === "workflow" ? <WorkflowRunDetail key={id} id={id} onOpen={setId} />
        : <pre className="bg-muted max-h-72 overflow-auto rounded-md p-2 text-xs whitespace-pre-wrap">{run.output}</pre>)}
    </li>
  );
}
