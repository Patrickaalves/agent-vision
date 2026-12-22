// A aba Ambientes (ADR 0060): os serviços do chamado, o que a esteira fez, o que está no ar em cada ambiente, os logs e
// o teste de API. Gerar e enviar sempre passam por uma confirmação; produção é só consulta.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoaderIcon, PencilIcon, PlusIcon, RefreshCwIcon, RocketIcon, SettingsIcon, SparklesIcon, Trash2Icon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { toast } from "@ui-sdk/react/toast";
import type { Builds, CaseService, CaseView, EnvironmentVersions, PipelineRun, ServiceProposal } from "@/api";
import { runAction } from "@/lib/actions";
import { PRIMARY } from "@/components/bots/BotsArea";
import { cx } from "@/lib/cx";
import { useSetCaseServices } from "@/lib/daemon/cases";
import { useAssistServices, useEnvironments, useRefreshVersions, useRequestPipeline, useServiceBuilds, useServiceRepos, useServiceVersions } from "@/lib/daemon/environments";
import { isRunning, useCancelJob, useJobs } from "@/lib/jobs";
import { EMPTY_SERVICE, headIsBuilt, runState, versionOrigin } from "@/lib/environments";
import { dateTimeShort } from "@/lib/format";
import { CaseLogs } from "./CaseLogs";
import { CasePostman } from "./CasePostman";
import { ServiceFields } from "./CaseServiceFields";
import { Choice, Submit } from "./parts";

const BLOCK = "border-line flex min-w-0 flex-col gap-3 rounded-lg border p-4";
const SMALL = "h-auto px-2 py-1 text-xs";
const RUN_COLOR = { running: "text-running", success: "text-completed", failure: "text-failed", cancelled: "text-muted-fg" } as const;

export function CaseEnvironments({ item, stage }: { item: CaseView; stage: string }) {
  const { t } = useTranslation();
  const query = useEnvironments();
  const [picked, setPicked] = useState(0);
  const [editing, setEditing] = useState(false);
  if (query.isError) return <p role="alert" className="text-failed text-sm">{query.error.message}</p>;
  if (!query.data) return <p role="status" className="text-muted-fg text-sm">{t("env.loading")}</p>;
  const { settings } = query.data;
  const index = Math.min(picked, item.services.length - 1);
  const service = item.services[index];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {settings.environments.length === 0 && (
        <section className={BLOCK}>
          <p className="text-sm">{t("env.notConfigured")}</p>
          <Button className="self-start" onClick={() => runAction("app.settings", { tab: "environments" })}><SettingsIcon aria-hidden className="size-4" /> {t("env.configure")}</Button>
        </section>
      )}
      <section aria-label={t("env.services")} className={BLOCK}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="me-auto text-sm font-semibold">{t("env.services")}</h2>
          {item.services.length > 1 && (
            <Choice label={t("env.service")} value={String(index)} onChange={(value) => setPicked(Number(value))}
              options={item.services.map((s, i) => ({ value: String(i), label: `${s.repo} · ${s.branch}` }))} />
          )}
          <Button className={SMALL} onClick={() => setEditing(true)}><PencilIcon aria-hidden className="size-3.5" /> {t(service ? "env.services.edit" : "env.services.add")}</Button>
        </div>
        {service ? (
          <p className="text-muted-fg flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs"><span>{service.repo}</span><span>{service.branch}</span>{service.image && <span>{service.image}</span>}</p>
        ) : <p className="text-muted-fg text-sm">{t("env.services.empty")}</p>}
      </section>
      {service && <Service key={`${index}${service.repo}${service.branch}`} item={item} index={index} service={service} />}
      {service && <CaseLogs key={`logs${index}${service.repo}`} item={item} stage={stage} index={index} settings={settings} />}
      {settings.postman && <CasePostman item={item} />}
      {editing && <ServicesDialog item={item} onClose={() => setEditing(false)} />}
    </div>
  );
}

function Service({ item, index, service }: { item: CaseView; index: number; service: CaseService }) {
  const { t } = useTranslation();
  const builds = useServiceBuilds(item.id, index);
  const versions = useServiceVersions(item.id, index);
  const refresh = useRefreshVersions(item.id, index);
  /** `null`: nada a confirmar; `""`: gerar a snapshot; senão, o ambiente do envio. */
  const [asking, setAsking] = useState<string | null>(null);
  return (
    <>
      <section aria-label={t("env.builds")} className={BLOCK}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="me-auto text-sm font-semibold">{t("env.builds")}</h2>
          {builds.data?.head && <span className="text-muted-fg text-xs">{t("env.head")} <code className="font-mono">{builds.data.head.slice(0, 8)}</code></span>}
          <Button className={SMALL} onClick={() => setAsking("")}><PlusIcon aria-hidden className="size-3.5" /> {t("env.snapshot")}</Button>
        </div>
        {builds.isPending && <p role="status" className="text-muted-fg text-sm">{t("env.loading")}</p>}
        {builds.isError && <p role="alert" className="text-failed text-sm">{builds.error.message}</p>}
        {builds.data?.errors.map((error) => <p key={error} role="alert" className="text-failed text-sm break-words">{error}</p>)}
        {builds.data && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Runs title={t("env.snapshots")} empty={t("env.snapshots.empty")} runs={builds.data.snapshots} />
            <Runs title={t("env.deploys")} empty={t("env.deploys.empty")} hint={t("env.deploys.hint")} runs={builds.data.deploys} />
          </div>
        )}
      </section>
      <section aria-label={t("env.versions")} className={BLOCK}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="me-auto text-sm font-semibold">{t("env.versions")}</h2>
          {versions.data?.[0] && <span className="text-muted-fg text-xs">{t("env.readAt", { time: dateTimeShort(versions.data[0].read_at) })}</span>}
          <Button className={SMALL} disabled={refresh.isPending || versions.isFetching} onClick={() => refresh.mutate(undefined, { onError: (e) => toast.error(t("cases.error"), { description: e.message }) })}>
            <RefreshCwIcon aria-hidden className={cx("size-3.5", refresh.isPending && "animate-spin motion-reduce:animate-none")} /> {t("env.refresh")}
          </Button>
        </div>
        {versions.isPending && <p role="status" className="text-muted-fg text-sm">{t("env.versions.loading")}</p>}
        {versions.isError && <p role="alert" className="text-failed text-sm">{versions.error.message}</p>}
        {versions.data && versions.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-xl text-left text-sm">
              <thead className="text-muted-fg text-xs">
                <tr>{(["environment", "version", "health", "since"] as const).map((column) => <th key={column} scope="col" className="pe-3 pb-2 font-medium">{t(`env.column.${column}`)}</th>)}<th scope="col" className="pb-2"><span className="sr-only">{t("env.column.action")}</span></th></tr>
              </thead>
              <tbody>{versions.data.map((row) => <VersionRow key={row.environment} row={row} builds={builds.data} onDeploy={() => setAsking(row.environment)} />)}</tbody>
            </table>
          </div>
        )}
      </section>
      {asking !== null && <PipelineDialog item={item} index={index} service={service} environment={asking || null} builds={builds.data} onClose={() => setAsking(null)} />}
    </>
  );
}

function Runs({ title, empty, hint, runs }: { title: string; empty: string; hint?: string; runs: PipelineRun[] }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="text-muted-fg text-xs font-medium">{title}</h3>
      {runs.length === 0 ? <p className="text-muted-fg text-sm">{empty}</p> : (
        <ul className="flex flex-col gap-2">
          {runs.slice(0, 4).map((run) => {
            const state = runState(run);
            return (
              <li key={run.id} className="min-w-0 text-sm">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className={cx("text-xs font-medium", RUN_COLOR[state])}>{t(`env.run.${state}`)}</span>
                  {run.url ? <a href={run.url} target="_blank" rel="noreferrer" className="min-w-0 truncate underline-offset-2 hover:underline">{run.title || `#${run.id}`}</a> : <span className="min-w-0 truncate">{run.title}</span>}
                </p>
                <p className="text-muted-fg text-xs break-all"><code className="font-mono">{run.tag ?? run.sha.slice(0, 8)}</code>{run.created_at && ` · ${dateTimeShort(run.created_at)}`}</p>
              </li>
            );
          })}
        </ul>
      )}
      {hint && runs.length > 0 && <p className="text-muted-fg text-xs">{hint}</p>}
    </div>
  );
}

function VersionRow({ row, builds, onDeploy }: { row: EnvironmentVersions; builds: Builds | undefined; onDeploy: () => void }) {
  const { t } = useTranslation();
  const cell = "border-line border-t py-2 pe-3 align-top";
  const action = row.can_deploy
    ? <Button className={SMALL} aria-label={t("env.deployTo", { environment: row.environment })} onClick={onDeploy}><RocketIcon aria-hidden className="size-3.5" /> <span>{t("env.deploy")}</span></Button>
    : row.production && <span className="text-muted-fg text-xs">{t("env.readOnly")}</span>;
  const apps = row.apps.length > 0 ? row.apps : [null];
  return apps.map((app, i) => {
    const origin = app && versionOrigin(app.version, builds);
    return (
      <tr key={app ? `${app.name}${app.version}` : "empty"}>
        {i === 0 && <th scope="row" rowSpan={apps.length} className={cx(cell, "font-medium")}>{row.environment}</th>}
        {app ? (
          <>
            <td className={cell}>
              <code className="font-mono text-xs break-all">{app.version}</code>
              {origin && <span className={cx("ms-2 text-xs font-medium", origin === "head" ? "text-completed" : "text-waiting")}>{t(`env.origin.${origin}`)}</span>}
              {app.name && <span className="text-muted-fg block text-xs">{app.name}</span>}
            </td>
            <td className={cell}>{app.pods !== null ? <span className="text-muted-fg text-xs">{t("env.pods", { count: app.pods })}</span>
              : <span className={cx("text-xs", app.health === "Healthy" ? "text-completed" : app.health === "Degraded" ? "text-failed" : "text-waiting")}>{app.health || "—"}{app.sync && app.sync !== "Synced" ? ` · ${app.sync}` : ""}</span>}</td>
            <td className={cx(cell, "text-muted-fg text-xs")}>{app.deployed_at ? dateTimeShort(app.deployed_at) : "—"}</td>
          </>
        ) : (
          <td colSpan={3} className={cell}>{row.error ? <p role="alert" className="text-failed text-xs break-words">{row.error}</p>
            : <p className="text-muted-fg text-xs">{t(row.source === "none" ? "env.noSource" : "env.notRunning")}</p>}</td>
        )}
        {i === 0 && <td rowSpan={apps.length} className={cx(cell, "pe-0 text-right")}>{action}</td>}
      </tr>
    );
  });
}

function PipelineDialog({ item, index, service, environment, builds, onClose }: {
  item: CaseView;
  index: number;
  service: CaseService;
  environment: string | null;
  builds: Builds | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const request = useRequestPipeline(item.id, index);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-confirm">
        <DialogTitle>{environment ? t("env.confirm.deploy", { environment }) : t("env.confirm.snapshot")}</DialogTitle>
        <DialogDescription className="text-muted-fg text-sm">{t(environment ? "env.confirm.deployText" : "env.confirm.snapshotText", { repo: service.repo, branch: service.branch })}</DialogDescription>
        {environment && builds && !headIsBuilt(builds) && <p role="alert" className="text-waiting text-sm">{t("env.confirm.notBuilt")}</p>}
        {request.isError && <p role="alert" className="text-failed text-sm break-words">{request.error.message}</p>}
        <div className="flex justify-end gap-2">
          <DialogClose>{t("cases.cancel")}</DialogClose>
          <Button className={PRIMARY} disabled={request.isPending} onClick={() => request.mutate({ service, environment }, {
            onSuccess: () => { toast.success(t("env.requested")); onClose(); },
          })}>{t(environment ? "env.confirm.deployAction" : "env.confirm.snapshotAction")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ServicesDialog({ item, onClose }: { item: CaseView; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useSetCaseServices();
  const repos = useServiceRepos(item.id);
  const [services, setServices] = useState(item.services.length > 0 ? item.services : [EMPTY_SERVICE]);
  /** O porquê de cada linha que veio da IA, pela posição. */
  const [why, setWhy] = useState<string[]>([]);
  const set = (index: number, patch: Partial<CaseService>) => setServices(services.map((s, i) => i === index ? { ...s, ...patch } : s));
  const remove = (index: number) => {
    setServices(services.filter((_, k) => k !== index));
    setWhy(why.filter((_, k) => k !== index));
  };
  const known = repos.data?.repos ?? [];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ id: item.id, services }, { onSuccess: onClose }); }}>
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t("env.services")}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("env.services.description")}</DialogDescription>
          </div>
          <AssistServices item={item} repo={services.find((s) => s.repo.includes("/"))?.repo}
            onProposal={(proposal) => {
              if (proposal.services.length === 0) return;
              setServices(proposal.services.map(({ why: _, ...service }) => service));
              setWhy(proposal.services.map((s) => s.why));
            }} />
          {repos.isError && <p role="alert" className="text-failed text-sm">{repos.error.message}</p>}
          {services.map((service, i) => (
            <fieldset key={i} className="border-line grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
              <legend className="px-1 text-sm font-medium">{service.repo || t("env.service")}</legend>
              {why[i] && <p className="text-muted-fg text-xs sm:col-span-2">{why[i]}</p>}
              <ServiceFields caseId={item.id} service={service} repos={known} onChange={(patch) => set(i, patch)} />
              <Button className={cx(SMALL, "justify-self-start")} aria-label={t("env.settings.removeNamed", { name: service.repo || t("env.service") })} onClick={() => remove(i)}><Trash2Icon aria-hidden className="size-3.5" /> <span>{t("env.remove")}</span></Button>
            </fieldset>
          ))}
          <Button className="self-start" onClick={() => setServices([...services, EMPTY_SERVICE])}><PlusIcon aria-hidden className="size-4" /> {t("env.services.add")}</Button>
          {save.isError && <p role="alert" className="text-failed text-sm">{save.error.message}</p>}
          <div className="flex justify-end gap-2"><DialogClose>{t("cases.cancel")}</DialogClose><Submit disabled={save.isPending}>{t("cases.save")}</Submit></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Pedir para a IA": um job do daemon lê o chamado e propõe os serviços; a proposta só preenche o formulário. */
function AssistServices({ item, repo, onProposal }: { item: CaseView; repo: string | undefined; onProposal: (proposal: ServiceProposal) => void }) {
  const { t } = useTranslation();
  const start = useAssistServices();
  const cancel = useCancelJob();
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJobs().data?.find((j) => j.id === jobId);
  const [used, setUsed] = useState<string | null>(null);
  const proposal = job?.status === "done" ? (job.result as ServiceProposal | null) : null;
  // Preenche uma vez, quando o resultado chega.
  useEffect(() => {
    if (job && proposal && used !== job.id) {
      setUsed(job.id);
      onProposal(proposal);
    }
  }, [job, proposal, used, onProposal]);
  const running = start.isPending || (!!job && isRunning(job));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button className={SMALL} disabled={running} onClick={() => start.mutate({ id: item.id, repo }, { onSuccess: (started) => setJobId(started.id) })}>
          {running ? <LoaderIcon aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : <SparklesIcon aria-hidden className="size-3.5" />} {t("env.suggest.ask")}
        </Button>
        {running && <span role="status" className="text-muted-fg text-xs">{t("env.suggest.asking")}</span>}
        {running && job && <Button className={SMALL} disabled={job.cancel_requested || cancel.isPending} onClick={() => cancel.mutate(job.id)}>{t("env.suggest.cancel")}</Button>}
      </div>
      {start.isError && <p role="alert" className="text-failed text-xs break-words">{t("env.suggest.failed", { error: start.error.message })}</p>}
      {job?.status === "failed" && <p role="alert" className="text-failed text-xs break-words">{t("env.suggest.failed", { error: job.error ?? "" })}</p>}
      {proposal && <p role="status" className="text-xs">{t(proposal.services.length > 0 ? "env.suggest.filled" : "env.suggest.none")}</p>}
      {proposal?.dropped.map((reason, i) => <p key={i} className="text-waiting text-xs break-words">{t("env.suggest.dropped", { reason })}</p>)}
    </div>
  );
}
