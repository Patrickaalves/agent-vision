// O detalhe de um app do Dify, aberto na linha da lista: as entradas que o passo do workflow manda (com tipo, se é
// obrigatória e as opções), as saídas que ele lê, onde os workflows usam o app, a chave no cofre e «Testar o app»,
// que roda o app de verdade com as entradas digitadas e mostra o que voltou. Nada do teste fica guardado no app.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { PlayIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Textarea } from "@ui-sdk/react/textarea";
import type { DifyAppDetail as Detail, DifyRunResult, DifyStatus } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { cx } from "@/lib/cx";
import { useDifyApp, useRunDifyApp } from "@/lib/daemon/dify";
import { validateRootSearch } from "@/router-search";

type AppInput = Detail["inputs"][number];

/** As entradas como o Dify espera: número vira número; opcional vazia fica de fora. */
export function runInputs(inputs: readonly AppInput[], values: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const input of inputs) {
    const value = values[input.variable] ?? "";
    if (value.trim() === "" && !input.required) continue;
    out[input.variable] = input.kind === "number" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return out;
}

export function DifyAppDetail({ id, status }: { id: string; status: DifyStatus | undefined }) {
  const { t } = useTranslation();
  const detail = useDifyApp(id);
  if (detail.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-failed break-words">{detail.error.message}</span>
        <Button onClick={() => void detail.refetch()}>{t("dify.retry")}</Button>
      </div>
    );
  }
  if (detail.isPending) return <p role="status" className="av-shimmer text-muted-fg text-sm">{t("dify.app.loading")}</p>;
  const { info, inputs, outputs, version, notes, has_key } = detail.data;
  const uses = detail.data.used_by ?? [];
  const keyName = status?.apps.find((a) => a.app === id)?.key;
  const keyDefined = keyName ? status?.secrets.find((s) => s.name === keyName)?.defined ?? false : false;
  return (
    <div className="bg-muted/40 flex flex-col gap-4 rounded-md p-3 text-sm">
      {info && (info.author || info.tags.length > 0) && (
        <p className="text-muted-fg flex flex-wrap gap-x-3 text-xs">
          {info.author && <span>{t("dify.app.author", { author: info.author })}</span>}
          {info.tags.length > 0 && <span>{t("dify.app.tags", { tags: info.tags.join(", ") })}</span>}
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-label={t("dify.app.inputs")} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline gap-2">
              <h4 className="text-xs font-semibold">{t("dify.app.inputs")}</h4>
              <span className="text-muted-fg text-xs">{t("dify.app.inputsNote")}</span>
            </div>
            {inputs.length === 0 ? (
              <p className="text-muted-fg text-xs">{t("dify.app.noInputs")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-muted-fg text-start">
                    <tr>
                      <th className="py-1 pe-3 text-start font-medium">{t("dify.app.col.name")}</th>
                      <th className="py-1 pe-3 text-start font-medium">{t("dify.app.col.type")}</th>
                      <th className="py-1 pe-3 text-start font-medium">{t("dify.app.col.required")}</th>
                      <th className="py-1 text-start font-medium">{t("dify.app.col.description")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-line divide-y">
                    {inputs.map((input) => (
                      <tr key={input.variable}>
                        <td className="py-1 pe-3 font-mono">{input.variable}</td>
                        <td className="text-muted-fg py-1 pe-3">{input.kind}</td>
                        <td className={cx("py-1 pe-3", input.required ? "" : "text-muted-fg")}>{t(input.required ? "dify.app.required" : "dify.app.optional")}</td>
                        <td className="py-1 break-words">
                          {input.label && input.label !== input.variable ? input.label : ""}
                          {input.options && input.options.length > 0 && <span className="text-muted-fg block break-all">{input.options.join(" | ")}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section aria-label={t("dify.app.outputs")} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline gap-2">
              <h4 className="text-xs font-semibold">{t("dify.app.outputs")}</h4>
              <span className="text-muted-fg text-xs">{t("dify.app.outputsNote")}</span>
            </div>
            {outputs.length === 0 ? (
              <p className="text-muted-fg text-xs">{t("dify.app.noOutputs")}</p>
            ) : (
              <ul className="flex flex-col gap-0.5 text-xs">
                {outputs.map((output) => (
                  <li key={output.variable} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono">{output.variable}</span>
                    {output.kind && <span className="text-muted-fg">{output.kind}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {has_key ? <RunTest id={id} inputs={inputs} /> : <p className="text-muted-fg text-xs">{t("dify.run.noKey")}</p>}
        </div>
        <aside className="flex flex-col gap-4">
          <section aria-label={t("dify.app.usedBy")} className="flex flex-col gap-1">
            <h4 className="text-xs font-semibold">{t("dify.app.usedBy")}</h4>
            {uses.length === 0 ? (
              <p className="text-muted-fg text-xs">{t("dify.app.noUses")}</p>
            ) : (
              <>
                <ul className="flex flex-col gap-0.5 text-xs">
                  {uses.map((use) => (
                    <li key={`${use.project ?? ""}/${use.workflow}/${use.step}`} className="break-words">
                      <Link to="/workflows/$name/edit" params={{ name: use.workflow }}
                        search={(s) => ({ ...validateRootSearch(s), ...(use.project ? { project: use.project } : {}) })}
                        title={t("dify.app.openWorkflow", { workflow: use.workflow })} className="font-medium">{use.workflow}</Link>
                      <span className="text-muted-fg"> · {t("dify.app.step", { step: use.step })} · {use.project_name ?? t("dify.app.global")}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-muted-fg text-xs">{t("dify.app.usedByNote")}</p>
              </>
            )}
          </section>
          <section aria-label={t("dify.app.connection")} className="flex flex-col gap-1">
            <h4 className="text-xs font-semibold">{t("dify.app.connection")}</h4>
            <dl className="grid grid-cols-[fit-content(6rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-fg">{t("dify.app.version")}</dt>
              <dd className={cx("break-all", version ? "font-mono" : "text-muted-fg")}>{version ?? t("dify.app.noVersion")}</dd>
              <dt className="text-muted-fg">{t("dify.app.key")}</dt>
              <dd className="break-all">
                {keyName ? (
                  <><span className="font-mono">{keyName}</span> · <span className={keyDefined ? "text-muted-fg" : "text-failed"}>{t(keyDefined ? "dify.secret.defined" : "dify.secret.missing")}</span></>
                ) : (
                  <span className="text-muted-fg">{t("dify.apps.noKey")}</span>
                )}
              </dd>
              <dt className="text-muted-fg">{t("dify.app.id")}</dt>
              <dd className="font-mono break-all">{id}</dd>
            </dl>
          </section>
        </aside>
      </div>
      {notes.length > 0 && (
        <ul aria-label={t("dify.apps.notes")} className="text-muted-fg flex flex-col gap-0.5 text-xs">
          {notes.map((note) => <li key={note} className="break-words">{note}</li>)}
        </ul>
      )}
    </div>
  );
}

/** «Testar o app»: um campo por entrada, o prazo e o botão que roda. Mostra o resultado ou o erro do Dify. */
/** Roda o app. `known`: o valor que quem abriu já sabe para uma entrada; `onResult`: o que fazer com a saída. */
export function RunTest({ id, inputs, known, onResult }: {
  id: string;
  inputs: readonly AppInput[];
  known?: (input: string) => string | undefined;
  onResult?: (result: DifyRunResult) => void;
}) {
  const { t } = useTranslation();
  const run = useRunDifyApp();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(inputs.map((input) => [input.variable, known?.(input.variable)?.slice(0, input.max_length) ?? ""])));
  const [timeout, setTimeoutSecs] = useState("50");
  const [result, setResult] = useState<DifyRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const missing = inputs.filter((i) => i.required && !(values[i.variable] ?? "").trim()).map((i) => i.variable);
  const set = (variable: string, value: string) => setValues((v) => ({ ...v, [variable]: value }));
  const submit = () => {
    setError(null);
    setResult(null);
    const secs = Number(timeout);
    run.mutate(
      { id, inputs: runInputs(inputs, values), timeout: Number.isFinite(secs) && secs >= 1 ? Math.min(secs, 300) : undefined },
      { onSuccess: (done) => { setResult(done); onResult?.(done); }, onError: (e) => setError(e.message) },
    );
  };
  return (
    <form aria-label={t("dify.run.title")} className="border-line flex flex-col gap-3 rounded-md border p-3"
      onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="flex flex-col gap-0.5">
        <h4 className="text-xs font-semibold">{t("dify.run.title")}</h4>
        <p className="text-muted-fg text-xs">{t("dify.run.text")}</p>
      </div>
      {inputs.map((input) => {
        const label = input.label && input.label !== input.variable ? `${input.label} (${input.variable})` : input.variable;
        const value = values[input.variable] ?? "";
        return (
          <Field key={input.variable}>
            <FieldLabel>{label}{input.required ? " *" : ""}</FieldLabel>
            {input.options && input.options.length > 0 ? (
              <Select value={value} items={input.options.map((o) => ({ value: o, label: o }))}
                onValueChange={(v) => typeof v === "string" && set(input.variable, v)}>
                <SelectTrigger aria-label={label} className="justify-between"><SelectValue placeholder={t("dify.run.choose")} /></SelectTrigger>
                <SelectContent>{input.options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
              </Select>
            ) : input.kind === "paragraph" ? (
              <Textarea rows={3} value={value} maxLength={input.max_length} onValueChange={(v) => set(input.variable, v)} />
            ) : (
              <Input type={input.kind === "number" ? "number" : "text"} value={value} maxLength={input.max_length}
                onChange={(e) => set(input.variable, e.currentTarget.value)} />
            )}
            <FieldDescription>{t(`dify.run.kind.${input.kind}`, { defaultValue: t("dify.run.kind.other", { kind: input.kind }) })}</FieldDescription>
          </Field>
        );
      })}
      <Field>
        <FieldLabel>{t("dify.run.timeout")}</FieldLabel>
        <Input type="number" min={1} max={300} value={timeout} onChange={(e) => setTimeoutSecs(e.currentTarget.value)} className="w-28" />
        <FieldDescription>{t("dify.run.timeoutHint")}</FieldDescription>
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" className={PRIMARY} disabled={run.isPending || missing.length > 0}>
          <PlayIcon aria-hidden className="size-4" /> {t(run.isPending ? "dify.run.running" : "dify.run.submit")}
        </Button>
        {missing.length > 0 && <span className="text-muted-fg text-xs">{t("dify.run.missing", { list: missing.join(", ") })}</span>}
      </div>
      {error && <p role="alert" className="text-failed text-sm break-words">{error}</p>}
      {result && <RunResult result={result} />}
    </form>
  );
}

function RunResult({ result }: { result: DifyRunResult }) {
  const { t } = useTranslation();
  const ok = result.status === "succeeded";
  const text = typeof result.outputs === "string" ? result.outputs : JSON.stringify(result.outputs, null, 2);
  return (
    <section aria-label={t("dify.run.result")} role="status" className="flex flex-col gap-1.5">
      <p className={cx("text-sm font-medium", ok ? "text-completed" : "text-failed")}>{t("dify.run.status", { status: result.status })}</p>
      <p className="text-muted-fg flex flex-wrap gap-x-3 text-xs">
        {result.elapsed_secs != null && <span>{t("dify.run.elapsed", { secs: result.elapsed_secs.toFixed(1) })}</span>}
        {result.total_tokens != null && <span>{t("dify.run.tokens", { count: result.total_tokens })}</span>}
        {result.version && <span className="font-mono">{t("dify.run.version", { version: result.version })}</span>}
        {result.nodes.length > 0 && <span>{t("dify.run.nodes", { list: result.nodes.join(" → ") })}</span>}
      </p>
      <pre className="bg-muted max-h-72 overflow-auto rounded-md p-2 text-xs whitespace-pre-wrap"><code>{text}</code></pre>
      {result.truncated && <p className="text-muted-fg text-xs">{t("dify.run.truncated")}</p>}
      <p className="text-muted-fg text-xs">{t("dify.run.outsideNote")}</p>
    </section>
  );
}
