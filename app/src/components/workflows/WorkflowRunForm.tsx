import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { PlayIcon, ShieldCheckIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import { api, type ApprovalSummary as Summary, type WorkflowEntry, type WorkflowInput } from "@/api";
import { ApprovalSummary } from "@/components/approvals/ApprovalSummary";
import { AttachButton, AttachmentStrip, useAttachmentDraft } from "@/components/ComposerParts";
import { PRIMARY } from "@/components/bots/BotsArea";
import { Requirements } from "@/components/Requirements";
import { useRunWorkflow } from "@/lib/daemon/workflows";

/** Os valores iniciais: o padrão de cada entrada (o `bool` sem padrão começa desligado). */
export function initialValues(inputs: readonly WorkflowInput[]): Record<string, string> {
  return Object.fromEntries(inputs.map((input) => [input.id, input.default ?? (input.type === "bool" ? "false" : "")]));
}

/** As obrigatórias ainda vazias (a regra completa é do daemon; aqui só evita o envio que com certeza falha). */
export function missingInputs(inputs: readonly WorkflowInput[], values: Record<string, string>): string[] {
  return inputs.filter((input) => input.required && !(values[input.id] ?? "").trim()).map((input) => input.id);
}

/**
 * O formulário de execução, gerado das `inputs` do workflow: linha de texto (`string` e `path`), texto longo (`text`),
 * lista (`choice`) e chave (`bool`), mais anexos (colar, arrastar ou o clipe), que o primeiro passo de agent recebe.
 * Sem aprovação (o conteúdo mudou desde a lista), mostra o resumo e o caminho para a tela Aprovações; nada roda.
 */
export function WorkflowRunForm({ workflow, project, known, start, onStarted, initial, submitLabel }: {
  workflow: WorkflowEntry;
  project: string;
  /** O valor que quem abriu já sabe para uma entrada (o chamado aberto); vale mais que o padrão dela. */
  known?: (input: string) => string | undefined;
  /**
   * Dispara por outro caminho (o painel do plano, que liga a execução a ele) em vez da rota do workflow; devolve o id
   * da execução. Ali a falta de aprovação volta como erro, com o caminho para Aprovações no texto.
   */
  start?: (inputs: Record<string, string>, attachments: string[]) => Promise<string>;
  onStarted: (run: string) => void;
  /** Valores que já vêm preenchidos (o pedido de uma conversa); valem mais que `known` e o padrão. */
  initial?: Record<string, string>;
  submitLabel?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const direct = useRunWorkflow();
  const other = useMutation({ mutationFn: ({ inputs, attachments }: { inputs: Record<string, string>; attachments: string[] }) => start!(inputs, attachments) });
  const run = start ? other : direct;
  const draft = useAttachmentDraft((file) => api.uploadPendingAttachment(file));
  const [values, setValues] = useState(() => {
    const values = initialValues(workflow.inputs);
    return Object.fromEntries(Object.entries(values).map(([id, value]) => [id, initial?.[id] ?? known?.(id) ?? value]));
  });
  const [needsApproval, setNeedsApproval] = useState<Summary>();
  const missing = missingInputs(workflow.inputs, values);
  const set = (id: string, value: string) => setValues((current) => ({ ...current, [id]: value }));
  const name = workflow.title || workflow.name;

  const submit = () => {
    if (missing.length > 0 || run.isPending || draft.uploading) return;
    setNeedsApproval(undefined);
    const attachments = draft.ready.map((a) => a.name);
    if (start) {
      other.mutate({ inputs: values, attachments }, {
        onSuccess: (id) => {
          toast.success(t("workflows.run.started", { name }));
          onStarted(id);
        },
      });
      return;
    }
    direct.mutate({ name: workflow.name, project, inputs: values, attachments }, {
      onSuccess: (result) => {
        if (result.status === "needs_approval") {
          setNeedsApproval(result.summary);
          return;
        }
        toast.success(t("workflows.run.started", { name }));
        onStarted(result.run.id);
      },
    });
  };

  return (
    <form aria-label={t("workflows.run.formLabel", { name })} className="border-line flex flex-col gap-3 rounded-lg border p-3"
      onDragOver={draft.onDragOver} onDrop={draft.onDrop}
      onPaste={(e) => draft.onPaste(e as unknown as Parameters<typeof draft.onPaste>[0])}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}>
      {/* Falta de programa avisa, não bloqueia: o agent pode dar outro jeito, e a pessoa decide (ADR 0060). */}
      <Requirements workflows={[workflow.name]} project={project} />
      {workflow.inputs.length === 0 && <p className="text-muted-fg text-sm">{t("workflows.run.noInputs")}</p>}
      {workflow.inputs.map((input) => (
        <InputField key={input.id} input={input} value={values[input.id] ?? ""} onChange={(value) => set(input.id, value)} />
      ))}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <AttachButton draft={draft} className="h-auto px-2 py-1 text-xs">{t("workflows.run.attach")}</AttachButton>
          <span className="text-muted-fg text-xs">{t("workflows.run.attachHint")}</span>
        </div>
        <AttachmentStrip draft={draft} />
        {draft.error && <p role="alert" className="text-failed text-sm">{draft.error}</p>}
      </div>
      {needsApproval && (
        <div role="alert" className="flex flex-col gap-2">
          <p className="text-waiting text-sm">{t("workflows.run.needsApproval")}</p>
          <ApprovalSummary summary={needsApproval} />
          <Button className="self-start" onClick={() => void navigate({ to: "/approvals" })}>
            <ShieldCheckIcon aria-hidden className="size-4" /> <span>{t("workflows.openApprovals")}</span>
          </Button>
        </div>
      )}
      {run.isError && <p role="alert" className="text-failed text-sm break-words">{run.error.message}</p>}
      <div className="flex items-center justify-end gap-2">
        {missing.length > 0 && <span className="text-muted-fg text-xs">{t("workflows.run.missing", { count: missing.length })}</span>}
        <Button type="submit" className={PRIMARY} disabled={missing.length > 0 || run.isPending || draft.uploading}>
          <PlayIcon aria-hidden className="size-4" /> <span>{submitLabel ?? t("workflows.run.submit")}</span>
        </Button>
      </div>
    </form>
  );
}

export function InputField({ input, value, onChange }: { input: WorkflowInput; value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  const label = input.prompt?.trim() || input.id;
  const hint = input.required ? t("workflows.input.required") : t("workflows.input.optional");
  if (input.type === "bool") {
    return (
      <Field className="flex-row items-center gap-2">
        <Switch aria-label={label} checked={value === "true"} onCheckedChange={(checked) => onChange(checked ? "true" : "false")}>
          <SwitchThumb />
        </Switch>
        <FieldLabel>{label}</FieldLabel>
      </Field>
    );
  }
  if (input.type === "choice") {
    const items = (input.choices ?? []).map((choice) => ({ value: choice, label: choice }));
    return (
      <Field>
        <FieldLabel>{label}</FieldLabel>
        <Select value={value || null} items={items} placeholder={t("workflows.input.choose")}
          onValueChange={(next) => typeof next === "string" && onChange(next)}>
          <SelectTrigger aria-label={label} className="w-full justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>
            {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <FieldDescription>{hint}</FieldDescription>
      </Field>
    );
  }
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      {input.type === "text" ? (
        <Textarea rows={4} value={value} onChange={(e) => onChange(e.currentTarget.value)} />
      ) : (
        <Input value={value} onChange={(e) => onChange(e.currentTarget.value)} autoComplete="off" spellCheck={input.type !== "path"}
          placeholder={input.type === "path" ? t("workflows.input.pathPlaceholder") : undefined} />
      )}
      <FieldDescription>{hint}</FieldDescription>
    </Field>
  );
}
