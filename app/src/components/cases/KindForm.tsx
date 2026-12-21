import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Input } from "@ui-sdk/react/input";
import { CheckIcon, PlusIcon, XIcon } from "lucide-react";
import type { CaseField, CaseForm } from "@/api";
import { newId } from "@/lib/cases";

/** O que o "Novo chamado" pergunta para um tipo: o nome do objetivo, os campos próprios e se começa por um item da fonte. */
export function KindForm({ name, form, onChange }: { name: string; form: CaseForm; onChange: (form: CaseForm) => void }) {
  const { t } = useTranslation();
  const changeField = (at: number, patch: Partial<CaseField>) =>
    onChange({ ...form, fields: form.fields.map((field, i) => i === at ? { ...field, ...patch } : field) });
  const text = (label: string, value: string, set: (value: string) => void) => (
    <Input aria-label={label} title={label} placeholder={label} className="min-w-0 flex-1" value={value} onChange={(e) => set(e.target.value)} />
  );
  return (
    <details className="basis-full text-xs">
      <summary aria-label={t("cases.settings.formOf", { name })} className="text-muted-fg cursor-pointer">{t("cases.settings.form")}</summary>
      <div className="mt-2 flex flex-col gap-1.5 ps-3">
        <label className="flex items-center gap-2">
          <Checkbox checked={form.items} onCheckedChange={(on) => onChange({ ...form, items: on === true })}>
            <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
          </Checkbox>
          {t("cases.settings.formItems")}
        </label>
        <div className="flex flex-wrap gap-1.5">
          {text(t("cases.settings.formGoal"), form.goal, (goal) => onChange({ ...form, goal }))}
          {text(t("cases.settings.formHint"), form.goal_hint, (goal_hint) => onChange({ ...form, goal_hint }))}
        </div>
        {form.fields.map((field, at) => (
          <div key={field.id} className="flex flex-wrap items-center gap-1.5">
            {text(t("cases.settings.fieldName"), field.name, (value) => changeField(at, { name: value }))}
            {text(t("cases.settings.formHint"), field.hint, (hint) => changeField(at, { hint }))}
            <Button type="button" className="text-muted-fg h-auto border-transparent bg-transparent p-1 shadow-none" aria-label={t("cases.settings.removeField", { name: field.name })}
              onClick={() => onChange({ ...form, fields: form.fields.filter((_, i) => i !== at) })}><XIcon aria-hidden className="size-3.5" /></Button>
          </div>
        ))}
        <Button type="button" className="text-muted-fg self-start border-transparent bg-transparent shadow-none"
          onClick={() => onChange({ ...form, fields: [...form.fields, { id: newId(), name: "", hint: "" }] })}>
          <PlusIcon aria-hidden className="size-3.5" /> {t("cases.settings.addField")}
        </Button>
      </div>
    </details>
  );
}
