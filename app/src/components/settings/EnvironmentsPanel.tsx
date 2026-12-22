// Conectores de deploy e ambientes (ADR 0060). Como as outras integrações, é um rascunho com Salvar próprio: o daemon
// confere e pode recusar.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { PlugZapIcon, PlusIcon, ScanSearchIcon, Trash2Icon } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { api, type Connector, type ConnectorStatus, type Environment, type EnvironmentSettings } from "@/api";
import { TextField, Toggle } from "@/components/IntegrationsSettings";
import { Choice } from "@/components/cases/parts";
import { PanelBlock } from "@/components/settings/PanelBlock";
import { cx } from "@/lib/cx";
import { useAwsProfiles, useEnvironments, useSaveEnvironments } from "@/lib/daemon/environments";
import { EMPTY_ENVIRONMENT, mergeEnvironments } from "@/lib/environments";
import { BridgeNotice } from "@/components/BridgeNotice";

const CONNECTOR_NAME: Record<Connector, string> = { argocd: "ArgoCD", aws: "AWS", opensearch: "OpenSearch", postman: "Postman" };
const BOX = "border-line flex flex-col gap-3 rounded-lg border p-3";

export function EnvironmentsPanel() {
  const { t } = useTranslation();
  const query = useEnvironments();
  const save = useSaveEnvironments();
  const [draft, setDraft] = useState<EnvironmentSettings | null>(null);
  const value = draft ?? query.data?.settings;
  const frame = (children: ReactNode) => <PanelBlock id="settings-environments" title={t("env.settings.title")} description={t("env.settings.description")}>{children}</PanelBlock>;
  const detect = useMutation({
    mutationFn: api.detectEnvironments,
    // Sobre o rascunho de agora: a busca leva segundos, e o usuário pode ter digitado nesse meio-tempo.
    onSuccess: ({ environments }) => environments.length > 0 && setDraft((now) => {
      const base = now ?? query.data?.settings;
      return base ? { ...base, environments: mergeEnvironments(base.environments, environments) } : now;
    }),
  });
  const profiles = useAwsProfiles(!!query.data?.connectors.find((c) => c.connector === "aws")?.path).data ?? [];
  if (!value || !query.data) {
    return frame(<p role={query.isError ? "alert" : "status"} className={cx("text-sm", query.isError ? "text-failed" : "text-muted-fg")}>{query.isError ? query.error.message : t("env.loading")}</p>);
  }
  const set = (patch: Partial<EnvironmentSettings>) => {
    setDraft({ ...value, ...patch });
    save.reset();
  };
  const setEnv = (index: number, patch: Partial<Environment>) => set({ environments: value.environments.map((env, i) => i === index ? { ...env, ...patch } : env) });
  const setPipeline = (patch: Partial<EnvironmentSettings["pipeline"]>) => set({ pipeline: { ...value.pipeline, ...patch } });
  const connector = (id: Connector, children?: ReactNode) => (
    <ConnectorBox key={id} id={id} settings={value} status={query.data.connectors.find((c) => c.connector === id)} onToggle={(on) => set({ [id]: on })}>{children}</ConnectorBox>
  );

  return frame(
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(value, { onSuccess: () => setDraft(null) }); }}>
      <BridgeNotice ids={["argocd", "aws-logs", "opensearch", "postman"]} />
      <div className="grid gap-3 lg:grid-cols-2">
        {connector("argocd", <TextField label={t("env.settings.argocdServer")} value={value.argocd_server} disabled={!value.argocd} placeholder="argocd.exemplo.com" onChange={(argocd_server) => set({ argocd_server })} />)}
        {connector("opensearch", <TextField label={t("env.settings.opensearchUrl")} value={value.opensearch_url} disabled={!value.opensearch} placeholder="https://logs.exemplo.com" onChange={(opensearch_url) => set({ opensearch_url })} />)}
        {connector("aws")}
        {connector("postman")}
      </div>
      <section aria-label={t("env.settings.pipeline")} className={BOX}>
        <h4 className="text-sm font-semibold">{t("env.settings.pipeline")}</h4>
        <p className="text-muted-fg text-xs">{t("env.settings.pipelineHint")}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label={t("env.settings.snapshotWorkflow")} value={value.pipeline.snapshot_workflow} disabled={false} placeholder="package.yaml" onChange={(snapshot_workflow) => setPipeline({ snapshot_workflow })} />
          <TextField label={t("env.settings.deployWorkflow")} value={value.pipeline.deploy_workflow} disabled={false} placeholder="cd.yaml" onChange={(deploy_workflow) => setPipeline({ deploy_workflow })} />
          <TextField label={t("env.settings.deployInput")} value={value.pipeline.deploy_input} disabled={false} placeholder="environment" onChange={(deploy_input) => setPipeline({ deploy_input })} />
        </div>
      </section>
      <section aria-label={t("env.settings.environments")} className="flex flex-col gap-3">
        <h4 className="text-sm font-semibold">{t("env.settings.environments")}</h4>
        <p className="text-muted-fg text-xs">{t("env.settings.environmentsHint", { mark: "{product}" })}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={detect.isPending || !(value.argocd || value.aws || value.opensearch)} onClick={() => { save.reset(); detect.mutate(value); }}>
            <ScanSearchIcon aria-hidden className="size-4" /> <span>{t(detect.isPending ? "env.settings.detecting" : "env.settings.detect")}</span>
          </Button>
          <p className="text-muted-fg min-w-0 flex-1 text-xs">{t("env.settings.detectHint")}</p>
        </div>
        {detect.isError && <p role="alert" className="text-failed text-sm break-words">{detect.error.message}</p>}
        {detect.data && <p role="status" className="text-sm">{detect.data.environments.length > 0 ? t("env.settings.detected", { count: detect.data.environments.length }) : t("env.settings.detectedNone")}</p>}
        {detect.data?.errors.map((error) => <p key={error} role="alert" className="text-failed text-sm break-words">{error}</p>)}
        {value.environments.map((env, i) => (
          <fieldset key={i} className={BOX}>
            <legend className="px-1 text-sm font-medium">{env.name || t("env.settings.newEnvironment")}</legend>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <TextField label={t("env.settings.name")} value={env.name} disabled={false} onChange={(name) => setEnv(i, { name })} />
              <TextField label={t("env.settings.argocdProject")} value={env.argocd_project} disabled={false} placeholder="teste-{product}" onChange={(argocd_project) => setEnv(i, { argocd_project })} />
              <TextField label={t("env.settings.deployValue")} value={env.deploy_value} disabled={env.production} onChange={(deploy_value) => setEnv(i, { deploy_value })} />
              <TextField label={t("env.settings.logIndex")} value={env.log_index} disabled={false} placeholder="logs-{product}-*" onChange={(log_index) => setEnv(i, { log_index })} />
              <AwsProfileField value={env.aws_profile} profiles={profiles} onChange={(aws_profile) => setEnv(i, { aws_profile })} />
              <TextField label={t("env.settings.awsRegion")} value={env.aws_region} disabled={false} placeholder="us-east-1" onChange={(aws_region) => setEnv(i, { aws_region })} />
            </div>
            <Toggle label={t("env.settings.production")} description={t("env.settings.productionHint")} checked={env.production} onChange={(production) => setEnv(i, { production })} />
            <Button className="self-end text-xs" aria-label={t("env.settings.removeNamed", { name: env.name || t("env.settings.newEnvironment") })} onClick={() => set({ environments: value.environments.filter((_, k) => k !== i) })}>
              <Trash2Icon aria-hidden className="size-3.5" /> <span>{t("env.remove")}</span>
            </Button>
          </fieldset>
        ))}
        <Button className="self-start" onClick={() => set({ environments: [...value.environments, EMPTY_ENVIRONMENT] })}><PlusIcon aria-hidden className="size-4" /> {t("env.settings.addEnvironment")}</Button>
      </section>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {save.isError && <p role="alert" className="text-failed text-sm">{save.error.message}</p>}
        {save.isSuccess && !draft && <p role="status" className="text-muted-fg text-sm">{t("integrations.saved")}</p>}
        <Button type="submit" disabled={!draft || save.isPending} className="bg-primary text-primary-fg border-primary">{t("env.settings.save")}</Button>
      </div>
    </form>,
  );
}

const NO_PROFILE = " ";

/** Escolhe entre os perfis da CLI. Sem a lista (CLI ausente ou com erro), o nome é digitado. */
function AwsProfileField({ value, profiles, onChange }: { value: string; profiles: string[]; onChange: (profile: string) => void }) {
  const { t } = useTranslation();
  const label = t("env.settings.awsProfile");
  if (profiles.length === 0) return <TextField label={label} value={value} disabled={false} onChange={onChange} />;
  // Um perfil salvo que saiu da CLI continua à vista.
  const names = value && !profiles.includes(value) ? [value, ...profiles] : profiles;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span aria-hidden className="text-xs font-medium">{label}</span>
      <Choice label={label} className="w-full" value={value || NO_PROFILE} onChange={(next) => onChange(next.trim())}
        options={[{ value: NO_PROFILE, label: t("env.settings.noAwsProfile") }, ...names.map((name) => ({ value: name, label: name }))]} />
    </div>
  );
}

function ConnectorBox({ id, settings, status, onToggle, children }: {
  id: Connector;
  settings: EnvironmentSettings;
  status: ConnectorStatus | undefined;
  onToggle: (on: boolean) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [test, setTest] = useState<{ state: "testing" | "ok" | "error"; text: string } | null>(null);
  const name = CONNECTOR_NAME[id];
  const missing = status?.binary != null && status.path === null;
  const run = async () => {
    setTest({ state: "testing", text: "" });
    try {
      const { account } = await api.testConnector(id, settings);
      setTest({ state: "ok", text: t("env.settings.connected", { account }) });
    } catch (e) {
      setTest({ state: "error", text: e instanceof Error ? e.message : t("integrations.testFailed") });
    }
  };
  return (
    <section aria-label={name} className={BOX}>
      <Toggle label={name} description={t(`env.settings.hint.${id}`)} checked={settings[id]} onChange={onToggle} />
      {children}
      <div className="border-line mt-auto flex flex-wrap items-center gap-2 border-t pt-3 text-xs">
        {missing ? <span className="text-failed">{t("integrations.cliMissing", { binary: status.binary })}</span>
          : status?.path && <code className="text-muted-fg min-w-0 truncate font-mono" title={status.path}>{status.path}</code>}
        <Button className="ms-auto text-xs" disabled={!settings[id] || missing || test?.state === "testing"} aria-label={t("integrations.testNamed", { name })} onClick={() => void run()}>
          <PlugZapIcon aria-hidden className="size-3.5" /> <span>{t(test?.state === "testing" ? "integrations.testing" : "integrations.test")}</span>
        </Button>
        {test && test.state !== "testing" && <p role="status" className={cx("w-full break-words", test.state === "ok" ? "text-completed" : "text-failed")}>{test.text}</p>}
      </div>
    </section>
  );
}
