import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Textarea } from "@ui-sdk/react/textarea";
import type { CaseKind, CaseSettings, CaseStage, CaseStep } from "@/api";
import { FolderBrowser } from "@/components/FolderBrowser";
import { SkillChoices } from "@/components/ToolChoices";
import { usePresets } from "@/lib/daemon";
import { useSaveCaseSettings } from "@/lib/daemon/cases";
import { newId } from "@/lib/cases";
import { KindForm } from "./KindForm";
import { Choice, Submit } from "./parts";

const ICON = "size-7 shrink-0 p-0";
/** Id novo: o nome pode mudar depois sem soltar os chamados que já estão na etapa. */

/** As etapas do processo e a pasta dos chamados. Quem confere tudo é o daemon, que também recusa tirar etapa em uso. */
export function CaseSettingsDialog({ settings, onClose }: { settings: CaseSettings; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useSaveCaseSettings();
  const [root, setRoot] = useState(settings.root);
  const [stages, setStages] = useState(settings.stages);
  const [kinds, setKinds] = useState(settings.kinds);
  const [memory, setMemory] = useState(settings.memory);
  const [memoryProject, setMemoryProject] = useState(settings.memory_project);
  const presets = usePresets().data ?? [];
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (at: number, patch: Partial<CaseStage>) => setStages((old) => old.map((stage, i) => i === at ? { ...stage, ...patch } : stage));
  const changeStep = (at: number, step: number, patch: Partial<CaseStep>) =>
    change(at, { steps: stages[at]!.steps.map((s, i) => i === step ? { ...s, ...patch } : s) });
  const changeKind = (at: number, patch: Partial<CaseKind>) => setKinds((old) => old.map((kind, i) => i === at ? { ...kind, ...patch } : kind));
  /** Sem lista, o tipo passa por todas; marcar todas volta a ser isso, para uma etapa nova entrar sozinha. */
  const toggleStage = (at: number, id: string, on: boolean) => {
    const now = kinds[at]!.stages.length === 0 ? stages.map((s) => s.id) : kinds[at]!.stages;
    const next = stages.map((s) => s.id).filter((s) => s === id ? on : now.includes(s));
    if (next.length > 0) changeKind(at, { stages: next.length === stages.length ? [] : next });
  };
  const shift = (at: number, by: -1 | 1) => setStages((old) => {
    const next = [...old];
    const [stage] = next.splice(at, 1);
    next.splice(at + by, 0, stage!);
    return next;
  });
  const submit = async () => {
    setError(null);
    try {
      await save.mutateAsync({ ...settings, root, stages, kinds, memory, memory_project: memoryProject });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("cases.error"));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <form className="flex min-h-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t("cases.settings.title")}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("cases.settings.description")}</DialogDescription>
          </div>
          <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pe-1">
            <Field>
              <FieldLabel>{t("cases.settings.root")}</FieldLabel>
              <div className="flex gap-2">
                <Input className="min-w-0 flex-1" value={root} onChange={(e) => setRoot(e.target.value)} />
                <Button type="button" aria-expanded={browsing} onClick={() => setBrowsing((open) => !open)}>{t("cases.settings.browse")}</Button>
              </div>
              <FieldDescription className="text-muted-fg text-xs">{t("cases.settings.rootHint")}</FieldDescription>
            </Field>
            {browsing && <FolderBrowser start={root} onCancel={() => setBrowsing(false)} onChoose={(path) => { setRoot(path); setBrowsing(false); }} />}
            <fieldset aria-label={t("cases.settings.kinds")} className="border-line flex flex-col gap-2 rounded-lg border p-3">
              <h3 className="text-sm font-semibold">{t("cases.settings.kinds")}</h3>
              <p className="text-muted-fg text-xs">{t("cases.settings.kindsHint")}</p>
              {kinds.map((kind, at) => (
                <div key={kind.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Input aria-label={t("cases.settings.kindName")} className="w-36" value={kind.name} onChange={(e) => changeKind(at, { name: e.target.value })} />
                  {stages.map((stage) => (
                    <label key={stage.id} className="flex items-center gap-1 text-xs">
                      <Checkbox aria-label={`${kind.name}: ${stage.name}`} checked={kind.stages.length === 0 || kind.stages.includes(stage.id)} onCheckedChange={(on) => toggleStage(at, stage.id, on === true)}>
                        <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
                      </Checkbox>
                      {stage.name}
                    </label>
                  ))}
                  <Button type="button" className={`${ICON} ms-auto`} disabled={kinds.length === 1} aria-label={t("cases.settings.removeKind", { name: kind.name })} onClick={() => setKinds((old) => old.filter((_, i) => i !== at))}><XIcon aria-hidden className="size-3.5" /></Button>
                  <KindForm name={kind.name} form={kind.form} onChange={(form) => changeKind(at, { form })} />
                </div>
              ))}
              <Button type="button" className="text-muted-fg self-start border-transparent bg-transparent shadow-none" onClick={() => setKinds((old) => [...old, { id: newId(), name: t("cases.settings.newKind"), stages: [], form: { items: true, goal: "", goal_hint: "", fields: [] } }])}>
                <PlusIcon aria-hidden className="size-3.5" /> {t("cases.settings.addKind")}
              </Button>
            </fieldset>
            <fieldset aria-label={t("cases.memory")} className="border-line flex flex-col gap-2 rounded-lg border p-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={memory} onCheckedChange={(on) => setMemory(on === true)}><CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator></Checkbox>
                {t("cases.settings.memory")}
              </label>
              {memory && <Input aria-label={t("cases.settings.memoryProject")} placeholder={t("cases.settings.memoryProject")} title={t("cases.settings.memoryProject")} value={memoryProject} onChange={(e) => setMemoryProject(e.target.value)} />}
            </fieldset>
            {stages.map((stage, at) => (
              <fieldset key={stage.id} aria-label={stage.name} className="border-line flex flex-col gap-2 rounded-lg border p-3">
                <div className="flex items-center gap-1.5">
                  <Input aria-label={t("cases.settings.stageName")} className="min-w-0 flex-1 font-medium" value={stage.name} onChange={(e) => change(at, { name: e.target.value })} />
                  <Button type="button" className={ICON} disabled={at === 0} aria-label={t("cases.settings.up", { name: stage.name })} onClick={() => shift(at, -1)}><ArrowUpIcon aria-hidden className="size-3.5" /></Button>
                  <Button type="button" className={ICON} disabled={at === stages.length - 1} aria-label={t("cases.settings.down", { name: stage.name })} onClick={() => shift(at, 1)}><ArrowDownIcon aria-hidden className="size-3.5" /></Button>
                  <Button type="button" className={ICON} disabled={stages.length === 1} aria-label={t("cases.settings.removeStage", { name: stage.name })} onClick={() => setStages((old) => old.filter((_, i) => i !== at))}><Trash2Icon aria-hidden className="size-3.5" /></Button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input aria-label={t("cases.settings.stageDescription")} placeholder={t("cases.settings.stageDescription")} value={stage.description} onChange={(e) => change(at, { description: e.target.value })} />
                  <Input title={t("cases.settings.stageFolder")} aria-label={t("cases.settings.stageFolder")} placeholder={t("cases.settings.stageFolder")} value={stage.folder} onChange={(e) => change(at, { folder: e.target.value })} />
                </div>
                {stage.steps.map((step, i) => (
                  <div key={step.id} className="flex flex-wrap items-center gap-1.5 ps-3">
                    <Input aria-label={t("cases.settings.step")} placeholder={t("cases.settings.step")} className="min-w-0 flex-1" value={step.title} onChange={(e) => changeStep(at, i, { title: e.target.value })} />
                    <Input title={t("cases.settings.file")} aria-label={t("cases.settings.file")} placeholder={t("cases.settings.file")} className="min-w-0 flex-1" value={step.file} onChange={(e) => changeStep(at, i, { file: e.target.value })} />
                    <Button type="button" className={ICON} aria-label={t("cases.settings.removeStep", { name: step.title })} onClick={() => change(at, { steps: stage.steps.filter((_, n) => n !== i) })}><XIcon aria-hidden className="size-3.5" /></Button>
                    {step.kinds.length > 0 && <p className="text-muted-fg basis-full text-xs">{t("cases.settings.stepKinds", { list: kinds.filter((k) => step.kinds.includes(k.id)).map((k) => k.name).join(", ") })}</p>}
                  </div>
                ))}
                <Button type="button" className="text-muted-fg self-start border-transparent bg-transparent shadow-none" onClick={() => change(at, { steps: [...stage.steps, { id: newId(), title: "", file: "", kinds: [] }] })}>
                  <PlusIcon aria-hidden className="size-3.5" /> {t("cases.settings.addStep")}
                </Button>
                <details className="text-sm">
                  <summary className="cursor-pointer">{t("cases.settings.chat")}</summary>
                  <div className="mt-2 flex flex-col gap-3">
                    <Field>
                      <FieldLabel>{t("cases.settings.prompt")}</FieldLabel>
                      <Textarea rows={3} maxLength={4000} value={stage.prompt} onValueChange={(prompt) => change(at, { prompt })} />
                      <FieldDescription className="text-muted-fg text-xs">{t("cases.settings.promptHint", { marks: "{title}, {items}, {goal}, {folder}" })}</FieldDescription>
                    </Field>
                    {presets.length > 0 && (
                      <Choice label={t("cases.settings.preset")} className="self-start" value={stage.preset_id ?? "none"} onChange={(id) => change(at, { preset_id: id === "none" ? null : id })}
                        options={[{ value: "none", label: t("cases.settings.noPreset") }, ...presets.map((p) => ({ value: p.id, label: p.name }))]} />
                    )}
                    <div className="max-h-56 overflow-y-auto">
                      <SkillChoices selected={stage.skills} onChange={(skills) => change(at, { skills })} hint={t("cases.settings.skillsHint")} />
                    </div>
                  </div>
                </details>
              </fieldset>
            ))}
            <Button type="button" className="self-start" onClick={() => setStages((old) => [...old, { id: newId(), name: t("cases.settings.newStage"), description: "", folder: "", steps: [], prompt: "", preset_id: null, skills: [], workflows: [], dify: [] }])}>
              <PlusIcon aria-hidden className="size-3.5" /> {t("cases.settings.addStage")}
            </Button>
          </div>
          {error && <p role="alert" className="text-failed text-sm">{error}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose>{t("cases.cancel")}</DialogClose>
            <Submit disabled={save.isPending}>{t("cases.save")}</Submit>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
