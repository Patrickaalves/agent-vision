import { useTranslation } from "react-i18next";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Textarea } from "@ui-sdk/react/textarea";
import type { CaseForm } from "@/api";

/** O objetivo e os campos que só este tipo de trabalho pede, com o nome que ele dá a cada um. */
export function CaseFields({ form, goal, onGoal, texts, onText }: {
  form: CaseForm | undefined;
  goal: string;
  onGoal: (text: string) => void;
  /** O texto de cada campo, pelo id. */
  texts: Record<string, string>;
  onText: (id: string, text: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Field>
        <FieldLabel>{form?.goal || t("cases.goal")}</FieldLabel>
        <Textarea rows={2} maxLength={4000} value={goal} placeholder={form?.goal_hint || t("cases.goal.hint")} onValueChange={onGoal} />
      </Field>
      {form?.fields.map((field) => (
        <Field key={field.id}>
          <FieldLabel>{field.name}</FieldLabel>
          <Textarea rows={2} maxLength={4000} value={texts[field.id] ?? ""} placeholder={field.hint} onValueChange={(text) => onText(field.id, text)} />
        </Field>
      ))}
    </>
  );
}
