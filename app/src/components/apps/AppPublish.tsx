import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, EyeIcon, FileCheckIcon, PackageIcon, PlusIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Textarea } from "@ui-sdk/react/textarea";
import type { PackageResult, ReadDiagnostic, ScreenDoc } from "@/api";
import { ScreenRenderer } from "@/components/apps/ScreenRenderer";
import { PRIMARY } from "@/components/bots/BotsArea";
import { useSkills } from "@/lib/connections";
import { useAddAppSource, useAppSources, usePackageApp, usePreviewAppScreen, useValidateAppManifest } from "@/lib/daemon/apps";
import { usePresets, useTemplates } from "@/lib/daemon/presets";
import { useWorkflowLibrary } from "@/lib/daemon/workflows";

const APP_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Publicar, só o empacotar local: monta um app com skills, presets, modelos e workflows daqui e grava numa loja local
 * que pode virar fonte. Também confere um `app.yaml` e mostra a prévia de uma tela, sem gravar nada.
 */
export function AppPublish() {
  return (
    <div className="flex flex-col gap-6">
      <PackageForm />
      <ValidateManifest />
      <ScreenPreview />
    </div>
  );
}

function Block({ id, title, hint, children }: { id: string; title: string; hint: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="border-line flex flex-col gap-3 rounded-lg border p-3">
      <div className="space-y-0.5">
        <h2 id={id} className="text-sm font-semibold">{title}</h2>
        <p className="text-muted-fg text-xs">{hint}</p>
      </div>
      {children}
    </section>
  );
}

function Pick({ label, items, chosen, onToggle, empty }: {
  label: string;
  items: { id: string; name: string; hint?: string }[];
  chosen: Set<string>;
  onToggle: (id: string) => void;
  empty: string;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5 text-sm">
      <legend className="text-muted-fg mb-1 text-xs font-semibold tracking-wide uppercase">{label}</legend>
      {items.length === 0 ? (
        <p className="text-muted-fg text-xs">{empty}</p>
      ) : (
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
          {items.map((item) => (
            <li key={item.id}>
              <label className="flex items-start gap-2">
                <Checkbox aria-label={item.name} checked={chosen.has(item.id)} onCheckedChange={() => onToggle(item.id)}>
                  <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
                </Checkbox>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{item.name}</span>
                  {item.hint && <span className="text-muted-fg truncate text-xs">{item.hint}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

function useToggleSet() {
  const [set, setSet] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setSet((old) => {
    const next = new Set(old);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  return [set, toggle] as const;
}

function PackageForm() {
  const { t } = useTranslation();
  const skills = useSkills();
  const presets = usePresets();
  const templates = useTemplates();
  const workflows = useWorkflowLibrary(null);
  const pack = usePackageApp();
  const [id, setId] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [skillSet, toggleSkill] = useToggleSet();
  const [presetSet, togglePreset] = useToggleSet();
  const [templateSet, toggleTemplate] = useToggleSet();
  const [workflowSet, toggleWorkflow] = useToggleSet();
  const total = skillSet.size + presetSet.size + templateSet.size + workflowSet.size;
  const idOk = APP_ID.test(id.trim());
  const versionOk = SEMVER.test(version.trim());
  const ready = idOk && versionOk && !!name.trim() && !!summary.trim() && total > 0 && !pack.isPending;

  const submit = () =>
    pack.mutate({
      id: id.trim(),
      version: version.trim(),
      name: name.trim(),
      summary: summary.trim(),
      description: description.trim() || undefined,
      skills: [...skillSet],
      presets: [...presetSet],
      templates: [...templateSet],
      workflows: [...workflowSet].map((w) => ({ name: w })),
    });

  return (
    <Block id="apps-publish-package" title={t("apps.publish.package")} hint={t("apps.publish.packageHint")}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field>
          <FieldLabel>{t("apps.publish.id")}</FieldLabel>
          <Input value={id} onChange={(e) => setId(e.currentTarget.value)} autoComplete="off" spellCheck={false} placeholder="meu-app" />
          <FieldDescription className={id && !idOk ? "text-failed" : undefined}>{t("apps.publish.idHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>{t("apps.publish.version")}</FieldLabel>
          <Input value={version} onChange={(e) => setVersion(e.currentTarget.value)} autoComplete="off" spellCheck={false} />
          <FieldDescription className={version && !versionOk ? "text-failed" : undefined}>{t("apps.publish.versionHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>{t("apps.publish.name")}</FieldLabel>
          <Input value={name} onChange={(e) => setName(e.currentTarget.value)} autoComplete="off" />
        </Field>
        <Field>
          <FieldLabel>{t("apps.publish.summary")}</FieldLabel>
          <Input value={summary} onChange={(e) => setSummary(e.currentTarget.value)} autoComplete="off" />
        </Field>
      </div>
      <Field>
        <FieldLabel>{t("apps.publish.description")}</FieldLabel>
        <Textarea rows={2} value={description} onValueChange={setDescription} />
      </Field>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Pick label={t("apps.itemType.skill")} empty={t("apps.publish.noSkills")} chosen={skillSet} onToggle={toggleSkill}
          items={(skills.data ?? []).map((s) => ({ id: s.name, name: s.name, hint: s.description }))} />
        <Pick label={t("apps.itemType.preset")} empty={t("apps.publish.noPresets")} chosen={presetSet} onToggle={togglePreset}
          items={(presets.data ?? []).map((p) => ({ id: p.id, name: p.name, hint: p.description }))} />
        <Pick label={t("apps.itemType.template")} empty={t("apps.publish.noTemplates")} chosen={templateSet} onToggle={toggleTemplate}
          items={(templates.data ?? []).map((tpl) => ({ id: tpl.id, name: tpl.name }))} />
        <Pick label={t("apps.itemType.workflow")} empty={t("apps.publish.noWorkflows")} chosen={workflowSet} onToggle={toggleWorkflow}
          items={(workflows.data ?? []).filter((w) => w.scope === "global").map((w) => ({ id: w.name, name: w.title ?? w.name, hint: w.name }))} />
      </div>
      <p className="text-muted-fg text-xs">{t("apps.publish.noConnections")}</p>
      {pack.isError && <p role="alert" className="text-failed text-sm">{pack.error.message}</p>}
      <div className="flex items-center justify-end gap-2">
        <span className="text-muted-fg text-xs">{t("apps.publish.chosen", { count: total })}</span>
        <Button className={PRIMARY} disabled={!ready} onClick={submit}>
          <PackageIcon aria-hidden className="size-4" /> <span>{t("apps.publish.packageConfirm")}</span>
        </Button>
      </div>
      {pack.data && <Packaged result={pack.data} />}
    </Block>
  );
}

/** O que foi gravado, com o atalho para cadastrar a loja local como fonte. */
function Packaged({ result }: { result: PackageResult }) {
  const { t } = useTranslation();
  const sources = useAppSources();
  const add = useAddAppSource();
  const known = (sources.data ?? []).some((s) => s.location === result.location);
  return (
    <div role="status" className="border-line flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <p className="text-completed flex items-center gap-1.5 font-medium">
        <CheckIcon aria-hidden className="size-4" /> {t("apps.publish.done", { app: result.app, version: result.version })}
      </p>
      <p className="text-muted-fg text-xs break-all">{t("apps.publish.where", { location: result.location })}</p>
      {result.warnings.length > 0 && (
        <ul className="text-muted-fg list-disc pl-5 text-xs">{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
      )}
      <details>
        <summary className="cursor-pointer text-xs">{t("apps.publish.manifest", { count: result.files.length })}</summary>
        <pre className="bg-muted mt-2 max-h-64 overflow-auto rounded p-2 font-mono text-xs">{result.manifest}</pre>
      </details>
      {known ? (
        <p className="text-muted-fg text-xs">{t("apps.publish.sourceKnown")}</p>
      ) : (
        <div>
          <Button disabled={add.isPending} onClick={() => add.mutate({ name: "local", location: result.location })}>
            <PlusIcon aria-hidden className="size-4" /> <span>{t("apps.publish.addSource")}</span>
          </Button>
        </div>
      )}
      {add.isError && <p role="alert" className="text-failed text-xs">{add.error.message}</p>}
    </div>
  );
}

function Diagnostics({ list }: { list: ReadDiagnostic[] }) {
  const { t } = useTranslation();
  if (list.length === 0) return null;
  return (
    <ul aria-label={t("apps.publish.problems")} className="flex flex-col gap-1 text-sm">
      {list.map((d, i) => (
        <li key={i} className={d.severity === "error" ? "text-failed" : "text-muted-fg"}>
          <span className="font-mono text-xs">{d.line > 0 ? `${d.line}:${d.col} ` : ""}{d.path}</span> {d.message}
          {d.fix && <span className="text-muted-fg block text-xs">{d.fix}</span>}
        </li>
      ))}
    </ul>
  );
}

function ValidateManifest() {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const check = useValidateAppManifest();
  const result = check.data;
  return (
    <Block id="apps-publish-validate" title={t("apps.publish.validate")} hint={t("apps.publish.validateHint")}>
      <Textarea aria-label={t("apps.publish.manifestText")} rows={8} value={text} onValueChange={setText} className="font-mono text-xs" spellCheck={false} />
      <div className="flex justify-end">
        <Button disabled={!text.trim() || check.isPending} onClick={() => check.mutate(text)}>
          <FileCheckIcon aria-hidden className="size-4" /> <span>{t("apps.publish.validateConfirm")}</span>
        </Button>
      </div>
      {check.isError && <p role="alert" className="text-failed text-sm">{check.error.message}</p>}
      {result && (
        result.value && result.diagnostics.every((d) => d.severity !== "error") ? (
          <p role="status" className="text-completed text-sm">
            {t("apps.publish.valid", { name: result.value.name, version: result.value.version, count: result.value.items.length })}
          </p>
        ) : null
      )}
      {result && <Diagnostics list={result.diagnostics} />}
    </Block>
  );
}

function ScreenPreview() {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [hosts, setHosts] = useState("");
  const preview = usePreviewAppScreen();
  const hostList = hosts.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean);
  const screen: ScreenDoc | undefined = preview.data?.value;
  return (
    <Block id="apps-publish-screen" title={t("apps.publish.screen")} hint={t("apps.publish.screenHint")}>
      <Textarea aria-label={t("apps.publish.screenText")} rows={8} value={text} onValueChange={setText} className="font-mono text-xs" spellCheck={false} />
      <Field>
        <FieldLabel>{t("apps.publish.hosts")}</FieldLabel>
        <Input value={hosts} onChange={(e) => setHosts(e.currentTarget.value)} autoComplete="off" spellCheck={false} placeholder="github.com" />
        <FieldDescription>{t("apps.publish.hostsHint")}</FieldDescription>
      </Field>
      <div className="flex justify-end">
        <Button disabled={!text.trim() || preview.isPending} onClick={() => preview.mutate({ text, hosts: hostList })}>
          <EyeIcon aria-hidden className="size-4" /> <span>{t("apps.publish.previewConfirm")}</span>
        </Button>
      </div>
      {preview.isError && <p role="alert" className="text-failed text-sm">{preview.error.message}</p>}
      {preview.data && <Diagnostics list={preview.data.diagnostics} />}
      {screen && (
        <div aria-label={t("apps.screens.content")} className="border-line rounded-lg border border-dashed p-4">
          <ScreenRenderer screen={screen} hosts={hostList} context={{ app: { name: "app", version: "0.0.0" }, config: {}, items: [] }} />
        </div>
      )}
    </Block>
  );
}
