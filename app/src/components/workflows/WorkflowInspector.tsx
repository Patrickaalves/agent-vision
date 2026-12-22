import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, CodeIcon, Trash2Icon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Textarea } from "@ui-sdk/react/textarea";
import { SkillChoices } from "@/components/ToolChoices";
import { explainStep } from "@/lib/workflow-explain";
import {
  normalizeText, removeStep, renameStep, setStepField, setStepNeeds, type WorkflowStepDoc,
} from "@/lib/workflow-yaml";

/** Uma edição do YAML: recebe o texto de agora e devolve o novo. */
export type YamlEdit = (source: string) => string;

/** O valor do seletor para «sem o campo» (vale o padrão). */
const UNSET = "__unset__";

const AGENTS = ["claude", "codex", "antigravity", "omp"];
const LEVELS = ["light", "standard", "strong"];
const PERMISSIONS = ["read-only", "edit", "unattended"];
/** `ask` só existe no passo de agent (e só no Claude Code: a validação avisa). */
const AGENT_PERMISSIONS = ["read-only", "edit", "ask", "unattended"];
const ON_ERROR = ["fail", "continue", "default"];
const REDUCE_OPS = ["concat", "merge", "collect", "count", "pick", "template", "filter"];
const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

/**
 * O inspector do passo escolhido no canvas. Cada mudança vira uma edição do YAML (só as linhas do campo), que continua
 * sendo a fonte da verdade: o que está aqui é sempre o que o YAML diz. Campo com estrutura (mapa, bloco que o editor não
 * entende) só se edita no texto.
 */
export function WorkflowInspector({ step, steps, onEdit, onReveal }: {
  step: WorkflowStepDoc | undefined;
  steps: readonly WorkflowStepDoc[];
  onEdit: (edit: YamlEdit) => void;
  /** Leva o editor de YAML à linha. */
  onReveal: (line: number) => void;
}) {
  const { t } = useTranslation();
  if (!step) {
    return (
      <aside aria-label={t("workflows.editor.inspector")} className="border-line rounded-lg border p-3">
        <p className="text-muted-fg text-sm">{t("workflows.editor.pickStep")}</p>
      </aside>
    );
  }
  const index = step.index;
  const set = (key: string) => (value: string | null) => onEdit((source) => setStepField(source, index, key, value));
  const text = (key: string, multiline = false) => (
    <TextField key={key} step={step} field={key} multiline={multiline} onChange={set(key)} onReveal={onReveal} />
  );
  const choice = (key: string, options: readonly string[], unsetLabel: string) => (
    <ChoiceField key={key} step={step} field={key} options={options} unsetLabel={unsetLabel} onChange={set(key)} onReveal={onReveal} />
  );
  const list = (key: string) => (
    <ListField key={key} step={step} field={key} onChange={(items) => onEdit((source) => setStepField(source, index, key, items.length ? items : null))}
      onReveal={onReveal} />
  );
  const structured = (key: string) => <StructuredField key={key} step={step} field={key} onReveal={onReveal} />;
  const title = step.name || step.id || t("workflows.editor.unnamedStep", { n: index + 1 });
  return (
    <aside aria-label={t("workflows.editor.inspector")} className="border-line flex min-h-0 flex-col gap-3 overflow-y-auto rounded-lg border p-3">
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate font-medium">{title}</h2>
          <p className="text-muted-fg text-xs">{t(`workflows.editor.type.${step.type}`)}</p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button aria-label={t("workflows.editor.revealLabel", { name: title })} title={t("workflows.editor.reveal")}
            onClick={() => onReveal(step.line)}>
            <CodeIcon aria-hidden className="size-4" />
          </Button>
          <Button aria-label={t("workflows.editor.removeStepLabel", { name: title })} title={t("workflows.editor.removeStep")}
            className="text-failed" onClick={() => onEdit((source) => removeStep(source, index))}>
            <Trash2Icon aria-hidden className="size-4" />
          </Button>
        </div>
      </header>
      <section aria-label={t("workflows.explain.title")} className="bg-muted rounded-md p-2 text-xs">
        <h3 className="mb-1 font-medium">{t("workflows.explain.title")}</h3>
        <ul className="text-muted-fg flex flex-col gap-0.5">
          {explainStep(step, steps).map((sentence, i) => <li key={i}>{t(sentence.key, sentence.values ?? {})}</li>)}
        </ul>
      </section>
      <TextField step={step} field="id" onChange={(value) => onEdit((source) => renameStep(source, index, value ?? ""))}
        onReveal={onReveal} hint={t("workflows.editor.field.idHint")} />
      {text("name")}
      {step.type === "agent" && (
        <>
          {/* O nível e a CLI com modelo são alternativas: escolher um tira o outro do YAML. */}
          <ChoiceField step={step} field="level" options={LEVELS} unsetLabel={t("workflows.editor.noLevel")} onReveal={onReveal}
            optionLabel={(value) => t(`levels.${value}`, { defaultValue: value })}
            onChange={(value) => onEdit((source) => {
              const clean = value ? ["agent", "model"].reduce((text, key) => setStepField(text, index, key, null), source) : source;
              return setStepField(clean, index, "level", value);
            })} />
          <ChoiceField step={step} field="agent" options={AGENTS} unsetLabel={t(step.fields.level ? "workflows.editor.fromLevel" : "workflows.editor.fromPreset")} onReveal={onReveal}
            onChange={(value) => onEdit((source) => setStepField(value ? setStepField(source, index, "level", null) : source, index, "agent", value))} />
          {text("preset")}
          {!step.fields.level && text("model")}
          {text("effort")}
          <SkillsField step={step} onChange={(items) => onEdit((source) => setStepField(source, index, "skills", items.length ? items : null))} onReveal={onReveal} />
          {choice("permission", AGENT_PERMISSIONS, t("workflows.editor.defaultPermission"))}
          {text("timeout")}
          {text("prompt", true)}
        </>
      )}
      {step.type === "http" && (
        <>
          {choice("method", HTTP_METHODS, t("workflows.editor.defaultMethod"))}
          {text("url")}
          {structured("headers")}
          {text("body", true)}
          {list("expect")}
          {choice("permission", PERMISSIONS, t("workflows.editor.defaultPermission"))}
          {structured("effects")}
          {text("timeout")}
        </>
      )}
      {step.type === "command" && (
        <>
          {list("run")}
          {structured("env")}
          {text("worktree")}
          {choice("permission", PERMISSIONS, t("workflows.editor.defaultPermission"))}
          {structured("effects")}
          {text("timeout")}
        </>
      )}
      {step.type === "dify" && (
        <>
          {text("app")}
          {text("app_version")}
          {structured("inputs")}
          {structured("outputs")}
          {text("timeout")}
        </>
      )}
      {step.type === "confirm" && (
        <>
          {text("message", true)}
          {text("reviews")}
        </>
      )}
      {step.type === "reduce" && choice("op", REDUCE_OPS, t("workflows.editor.default"))}
      {step.type === "unknown" && <p className="text-waiting text-sm">{t("workflows.editor.unknownType")}</p>}
      <Needs step={step} steps={steps} onEdit={onEdit} />
      {text("when")}
      {choice("on_error", ON_ERROR, t("workflows.editor.default"))}
    </aside>
  );
}

/** O texto em edição: guarda o que a pessoa digitou (a quebra no fim some no YAML) e segue o YAML quando ele muda. */
function useDraft(value: string) {
  const [state, setState] = useState({ value, draft: value });
  if (state.value !== value) setState({ value, draft: normalizeText(state.draft) === value ? state.draft : value });
  return [state.draft, (draft: string) => setState((s) => ({ ...s, draft }))] as const;
}

/** O aviso para o campo que só o YAML edita (estrutura). */
function Structured({ line, onReveal }: { line: number; onReveal: (line: number) => void }) {
  const { t } = useTranslation();
  return (
    <FieldDescription>
      {t("workflows.editor.structured")}{" "}
      <button type="button" className="text-primary underline" onClick={() => onReveal(line)}>
        {t("workflows.editor.openLine", { line })}
      </button>
    </FieldDescription>
  );
}

function TextField({ step, field, multiline, hint, onChange, onReveal }: {
  step: WorkflowStepDoc;
  field: string;
  multiline?: boolean;
  hint?: string;
  onChange: (value: string | null) => void;
  onReveal: (line: number) => void;
}) {
  const { t } = useTranslation();
  const current = step.fields[field];
  const structured = current !== undefined && current.text === undefined;
  const [draft, setDraft] = useDraft(current?.text ?? "");
  const change = (value: string) => {
    setDraft(value);
    onChange(value === "" ? null : value);
  };
  const label = t(`workflows.editor.field.${field}`);
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      {multiline ? (
        <Textarea rows={6} value={draft} disabled={structured} className="font-mono text-xs"
          onChange={(e) => change(e.currentTarget.value)} />
      ) : (
        <Input value={draft} disabled={structured} autoComplete="off" spellCheck={false}
          onChange={(e) => change(e.currentTarget.value)} />
      )}
      {structured ? <Structured line={current.line} onReveal={onReveal} /> : hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}

function ChoiceField({ step, field, options, unsetLabel, optionLabel, onChange, onReveal }: {
  step: WorkflowStepDoc;
  field: string;
  options: readonly string[];
  unsetLabel: string;
  optionLabel?: (value: string) => string;
  onChange: (value: string | null) => void;
  onReveal: (line: number) => void;
}) {
  const { t } = useTranslation();
  const current = step.fields[field];
  const value = current?.text || UNSET;
  // Um valor fora da lista (escrito à mão) aparece como está; a validação diz se ele vale.
  const values = [UNSET, ...options, ...(value !== UNSET && !options.includes(value) ? [value] : [])];
  const items = values.map((v) => ({ value: v, label: v === UNSET ? unsetLabel : optionLabel?.(v) ?? v }));
  const label = t(`workflows.editor.field.${field}`);
  if (current && current.text === undefined) {
    return (
      <Field>
        <FieldLabel>{label}</FieldLabel>
        <Structured line={current.line} onReveal={onReveal} />
      </Field>
    );
  }
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Select value={value} items={items} onValueChange={(next) => typeof next === "string" && onChange(next === UNSET ? null : next)}>
        <SelectTrigger aria-label={label} className="w-full justify-between"><SelectValue /></SelectTrigger>
        <SelectContent>
          {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  );
}

/** Uma lista de textos, um item por linha (`run`, `expect`); lista escrita de outro jeito só se edita no YAML. */
function ListField({ step, field, onChange, onReveal }: {
  step: WorkflowStepDoc;
  field: string;
  onChange: (items: string[]) => void;
  onReveal: (line: number) => void;
}) {
  const { t } = useTranslation();
  const current = step.fields[field];
  const structured = current !== undefined && current.list === undefined && current.text !== "";
  const [draft, setDraft] = useDraft((current?.list ?? []).join("\n"));
  const label = t(`workflows.editor.field.${field}`);
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Textarea rows={4} value={draft} disabled={structured} className="font-mono text-xs" spellCheck={false}
        onChange={(e) => {
          const value = e.currentTarget.value;
          setDraft(value);
          onChange(value.split("\n").map((item) => item.trim()).filter(Boolean));
        }} />
      {structured ? <Structured line={current.line} onReveal={onReveal} /> : <FieldDescription>{t(`workflows.editor.field.${field}Hint`)}</FieldDescription>}
    </Field>
  );
}

/** As skills que o agent carrega antes de começar, escolhidas da biblioteca. */
function SkillsField({ step, onChange, onReveal }: { step: WorkflowStepDoc; onChange: (items: string[]) => void; onReveal: (line: number) => void }) {
  const { t } = useTranslation();
  const current = step.fields.skills;
  if (current !== undefined && current.list === undefined && current.text !== "") return <StructuredField step={step} field="skills" onReveal={onReveal} />;
  const selected = current?.list ?? [];
  return (
    <details open={selected.length > 0} className="text-sm">
      <summary className="cursor-pointer">{t("workflows.editor.field.skills")} ({selected.length})</summary>
      <div className="mt-2 max-h-52 overflow-y-auto"><SkillChoices selected={selected} onChange={onChange} hint={t("workflows.editor.field.skillsHint")} /></div>
    </details>
  );
}

/** Um campo com estrutura (mapa): mostra se existe e leva ao YAML, onde ele se edita. */
function StructuredField({ step, field, onReveal }: { step: WorkflowStepDoc; field: string; onReveal: (line: number) => void }) {
  const { t } = useTranslation();
  const current = step.fields[field];
  return (
    <Field>
      <FieldLabel>{t(`workflows.editor.field.${field}`)}</FieldLabel>
      <FieldDescription>
        {t(`workflows.editor.field.${field}Hint`)}{" "}
        {current ? (
          <button type="button" className="text-primary underline" onClick={() => onReveal(current.line)}>
            {t("workflows.editor.openLine", { line: current.line })}
          </button>
        ) : (
          <button type="button" className="text-primary underline" onClick={() => onReveal(step.end)}>
            {t("workflows.editor.writeInYaml")}
          </button>
        )}
      </FieldDescription>
    </Field>
  );
}

/** As dependências: sem `needs` em nenhum passo, vale a ordem (cada passo depende do anterior). */
function Needs({ step, steps, onEdit }: { step: WorkflowStepDoc; steps: readonly WorkflowStepDoc[]; onEdit: (edit: YamlEdit) => void }) {
  const { t } = useTranslation();
  const graph = steps.some((s) => s.needs !== undefined);
  const current = graph ? (step.needs ?? []) : step.index > 0 ? [steps[step.index - 1]!.id] : [];
  const others = steps.filter((s) => s.index !== step.index && s.id);
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...current.filter((n) => n !== id), id] : current.filter((n) => n !== id);
    onEdit((source) => setStepNeeds(source, step.index, next));
  };
  const field = step.fields.needs;
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-sm font-medium">{t("workflows.editor.field.needs")}</legend>
      {field && field.list === undefined ? (
        <p className="text-waiting text-xs">{t("workflows.editor.needsNotList")}</p>
      ) : others.length === 0 ? (
        <p className="text-muted-fg text-xs">{t("workflows.editor.needsNone")}</p>
      ) : (
        others.map((other) => (
          <label key={other.index} className="flex items-center gap-2 text-sm">
            <Checkbox aria-label={t("workflows.editor.needsLabel", { name: other.id })} checked={current.includes(other.id)}
              onCheckedChange={(checked) => toggle(other.id, checked === true)}>
              <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
            </Checkbox>
            <span className="truncate">{other.name || other.id}</span>
          </label>
        ))
      )}
      {!graph && <p className="text-muted-fg text-xs">{t("workflows.editor.needsImplicit")}</p>}
    </fieldset>
  );
}
