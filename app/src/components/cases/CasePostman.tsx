// O teste de API do chamado: roda uma coleção da pasta dele pelo Postman CLI. As requisições são de verdade.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PlayIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import type { CaseView, PostmanReport } from "@/api";
import { cx } from "@/lib/cx";
import { useCasePostman, useRunPostman } from "@/lib/daemon/environments";
import { useVault } from "@/lib/daemon/vault";
import { isRunning, useCancelJob, useLatestJob } from "@/lib/jobs";
import { Choice, Submit } from "./parts";

const NONE = "none";

export function CasePostman({ item }: { item: CaseView }) {
  const { t } = useTranslation();
  const files = useCasePostman(item.id, item.path !== null);
  const vault = useVault();
  const run = useRunPostman(item.id);
  const job = useLatestJob("postman.run", item.id);
  const cancel = useCancelJob();
  const [wanted, setCollection] = useState("");
  const [environment, setEnvironment] = useState(NONE);
  const [secret, setSecret] = useState(NONE);
  const [variable, setVariable] = useState("token");
  const collections = files.data?.collections ?? [];
  const collection = collections.includes(wanted) ? wanted : collections[0] ?? "";
  const running = job !== undefined && isRunning(job);
  const report = job?.status === "done" ? job.result as PostmanReport : null;
  return (
    <section aria-label={t("env.postman")} className="border-line flex min-w-0 flex-col gap-3 rounded-lg border p-4">
      <h2 className="text-sm font-semibold">{t("env.postman")}</h2>
      {files.isError && <p role="alert" className="text-failed text-sm">{files.error.message}</p>}
      {collection === "" ? <p className="text-muted-fg text-sm">{t(files.isFetching ? "env.loading" : "env.postman.empty")}</p> : (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
          e.preventDefault();
          run.mutate({ collection, environment: environment === NONE ? null : environment, secret: secret === NONE ? null : secret, variable: secret === NONE ? null : variable });
        }}>
          <Choice label={t("env.postman.collection")} value={collection} options={collections.map((value) => ({ value, label: value }))} onChange={setCollection} />
          <Choice label={t("env.postman.environment")} value={environment} onChange={setEnvironment}
            options={[{ value: NONE, label: t("env.postman.noEnvironment") }, ...(files.data?.environments ?? []).map((value) => ({ value, label: value }))]} />
          <Choice label={t("env.postman.secret")} value={secret} onChange={setSecret}
            options={[{ value: NONE, label: t("env.postman.noSecret") }, ...(vault.data?.secrets ?? []).map(({ name }) => ({ value: name, label: name }))]} />
          {secret !== NONE && <Input className="w-32" aria-label={t("env.postman.variable")} title={t("env.postman.variable")} maxLength={100} value={variable} onChange={(e) => setVariable(e.target.value)} />}
          <Submit disabled={running || run.isPending || (secret !== NONE && !variable.trim())}><PlayIcon aria-hidden className="size-4" /> {t(running ? "env.postman.running" : "cases.run")}</Submit>
          {running && <Button disabled={cancel.isPending} onClick={() => cancel.mutate(job.id)}>{t("cases.cancel")}</Button>}
        </form>
      )}
      {collection !== "" && <p className="text-muted-fg text-xs">{t("env.postman.hint")}</p>}
      {run.isError && <p role="alert" className="text-failed text-sm break-words">{run.error.message}</p>}
      {job?.status === "failed" && <p role="alert" className="text-failed text-sm break-words">{job.error}</p>}
      {report && (
        <>
          <p role="status" className={cx("text-sm font-medium", report.failed > 0 ? "text-failed" : "text-completed")}>{t("env.postman.result", { passed: report.passed, failed: report.failed })}</p>
          <ul className="flex flex-col gap-2">
            {report.requests.map((request, i) => (
              <li key={i} className="border-line border-t pt-2 text-sm">
                <p className="font-medium">{request.name}</p>
                <p className="text-muted-fg font-mono text-xs break-all">{request.method} {request.url} → {request.code ?? t("env.postman.noAnswer")}{request.ms !== null && ` · ${request.ms} ms`}</p>
                <ul>{request.tests.map((test, k) => <li key={k} className={cx("text-xs", test.passed ? "text-completed" : "text-failed")}>{t(test.passed ? "env.postman.passed" : "env.postman.failed")}: {test.name}{test.error && ` (${test.error})`}</li>)}</ul>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
