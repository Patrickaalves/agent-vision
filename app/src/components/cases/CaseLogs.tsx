// Os logs de um serviço do chamado: ArgoCD (pods de agora), OpenSearch (histórico) e AWS. A busca só roda a pedido.
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, SaveIcon, SearchIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import type { CaseView, EnvironmentSettings, LogSource } from "@/api";
import { CopyButton } from "@/components/CopyButton";
import { cx } from "@/lib/cx";
import { useAddCaseRun } from "@/lib/daemon/cases";
import { useLogGroups, useServiceLogs, useServiceVersions } from "@/lib/daemon/environments";
import { LOG_MINUTES, LOG_SOURCES, logEnvironments, logText } from "@/lib/environments";
import { dateTimeShort } from "@/lib/format";
import { Choice, Submit } from "./parts";

const LINES = 200;
const SOURCE_NAME: Record<LogSource, string> = { argocd: "ArgoCD", opensearch: "OpenSearch", aws: "AWS" };

export function CaseLogs({ item, stage, index, settings }: { item: CaseView; stage: string; index: number; settings: EnvironmentSettings }) {
  const { t } = useTranslation();
  const groupsId = useId();
  const sources = LOG_SOURCES.filter((source) => logEnvironments(settings, source).length > 0);
  const [picked, setSource] = useState<LogSource | null>(null);
  const [wanted, setEnvironment] = useState("");
  const [app, setApp] = useState("");
  const [group, setGroup] = useState("");
  const [minutes, setMinutes] = useState<number>(60);
  const [text, setText] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const source = picked ?? sources[0];
  const environments = source ? logEnvironments(settings, source) : [];
  const environment = environments.find((env) => env.name === wanted)?.name ?? environments[0]?.name ?? "";
  const versions = useServiceVersions(item.id, index);
  const apps = [...new Set(versions.data?.find((v) => v.environment === environment)?.apps.map((a) => a.name).filter(Boolean))];
  const chosenApp = apps.includes(app) ? app : apps[0] ?? "";
  const groups = useLogGroups(environment, source === "aws" && environment !== "");
  const logs = useServiceLogs(item.id, index);
  const keep = useAddCaseRun();
  if (!source) return null;
  const page = logs.data;
  const ready = source === "argocd" ? chosenApp !== "" : source === "aws" ? group.trim() !== "" : true;

  return (
    <section aria-label={t("env.logs")} className="border-line flex min-w-0 flex-col gap-3 rounded-lg border p-4">
      <h2 className="text-sm font-semibold">{t("env.logs")}</h2>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
        e.preventDefault();
        logs.mutate({ source, environment, text, minutes, limit: LINES, errors_only: source === "opensearch" && errorsOnly, app: source === "argocd" ? chosenApp : "", group: source === "aws" ? group : "" });
      }}>
        <Choice label={t("env.logs.source")} value={source} options={sources.map((value) => ({ value, label: SOURCE_NAME[value] }))} onChange={(value) => { setSource(value as LogSource); logs.reset(); }} />
        <Choice label={t("env.column.environment")} value={environment} options={environments.map(({ name }) => ({ value: name, label: name }))} onChange={(value) => { setEnvironment(value); logs.reset(); }} />
        {source === "argocd" && (apps.length > 0
          ? <Choice label={t("env.logs.app")} value={chosenApp} options={apps.map((value) => ({ value, label: value }))} onChange={setApp} />
          : <span className="text-muted-fg text-sm">{t(versions.isPending ? "env.versions.loading" : "env.logs.noApp")}</span>)}
        {source === "aws" && (
          <>
            <Input className="min-w-56 flex-1 font-mono text-xs" aria-label={t("env.logs.group")} placeholder={t("env.logs.group")} list={groupsId} value={group} onChange={(e) => setGroup(e.target.value)} />
            <datalist id={groupsId}>{groups.data?.map((name) => <option key={name} value={name} />)}</datalist>
          </>
        )}
        <Choice label={t("env.logs.period")} value={String(minutes)} options={LOG_MINUTES.map((value) => ({ value: String(value), label: t(`env.logs.minutes.${value}`) }))} onChange={(value) => setMinutes(Number(value))} />
        <Input className="min-w-40 flex-1" aria-label={t("env.logs.text")} placeholder={t("env.logs.text")} maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
        {source === "opensearch" && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={errorsOnly} onCheckedChange={(checked) => setErrorsOnly(checked === true)}><CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator></Checkbox>
            {t("env.logs.errorsOnly")}
          </label>
        )}
        <Submit disabled={!ready || logs.isPending}><SearchIcon aria-hidden className="size-4" /> {t(logs.isPending ? "env.logs.searching" : "env.logs.search")}</Submit>
      </form>
      {source === "aws" && groups.isError && <p role="alert" className="text-failed text-sm break-words">{groups.error.message}</p>}
      {logs.isError && <p role="alert" className="text-failed text-sm break-words">{logs.error.message}</p>}
      {page && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p role="status" className="text-muted-fg me-auto text-xs">{t("env.logs.found", { count: page.lines.length })}{page.more && ` ${t(source === "aws" ? "env.logs.moreOldest" : "env.logs.moreNewest")}`}</p>
            <CopyButton text={page.command} label={t("env.logs.copyQuery")} />
            <Button className="h-auto px-2 py-1 text-xs" disabled={page.lines.length === 0 || keep.isPending} onClick={() => keep.mutate({
              id: item.id,
              run: { kind: "logs", stage, target: environment, title: t("env.logs.evidenceTitle", { source: SOURCE_NAME[source], environment }), output: logText(page) },
            }, { onSuccess: () => toast.success(t("env.logs.kept")), onError: (e) => toast.error(t("cases.error"), { description: e.message }) })}>
              <SaveIcon aria-hidden className="size-3.5" /> {t("env.logs.keep")}
            </Button>
          </div>
          {page.lines.length > 0 && (
            <ol tabIndex={0} aria-label={t("env.logs.lines")} className="bg-muted flex max-h-96 flex-col gap-1 overflow-auto rounded-md p-2 font-mono text-xs">
              {page.lines.map((line, i) => (
                <li key={i} className="break-words whitespace-pre-wrap">
                  {line.at && <time dateTime={line.at} title={line.origin} className="text-muted-fg me-2">{dateTimeShort(line.at)}</time>}
                  {line.level && <span className={cx("me-2", /err|fatal|crit/.test(line.level) ? "text-failed" : /warn/.test(line.level) ? "text-waiting" : "text-muted-fg")}>{line.level}</span>}
                  {line.text}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
