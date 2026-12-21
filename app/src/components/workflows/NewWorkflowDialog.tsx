import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useNavigate } from "@tanstack/react-router";
import { TriangleAlertIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import type { Project, WorkflowEntry, WorkflowScope, WorkflowTemplate } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { WorkflowAssistant } from "@/components/workflows/WorkflowAssistant";
import { cx } from "@/lib/cx";
import { useCreateWorkflow, useWorkflowTemplates } from "@/lib/daemon/workflows";
import { copyName, nameProblem, namesIn, suggestName } from "@/lib/workflow-new";
import { validateRootSearch } from "@/router-search";

const OPTION =
  "border-line flex items-start gap-2 rounded-md border p-2 text-sm has-[[data-checked]]:border-primary has-[[data-checked]]:ring-1 has-[[data-checked]]:ring-primary";

/** O nome do workflow, conferido como o daemon confere (e contra os que já existem no lugar escolhido). */
export function NameField({ value, onChange, taken, hint, showError }: {
  value: string;
  onChange: (value: string) => void;
  taken: readonly string[];
  hint?: string;
  /** Só mostra o erro de nome vazio depois de a pessoa tentar. */
  showError: boolean;
}) {
  const { t } = useTranslation();
  const problem = nameProblem(value.trim(), taken);
  const visible = problem && (problem !== "empty" || showError) ? problem : null;
  return (
    <Field invalid={visible !== null}>
      <FieldLabel>{t("workflows.new.name")}</FieldLabel>
      <Input value={value} autoComplete="off" spellCheck={false} className="font-mono" onChange={(e) => onChange(e.currentTarget.value)} />
      {visible ? <FieldError match>{t(`workflows.new.name.${visible}`)}</FieldError> : <FieldDescription>{hint ?? t("workflows.new.nameHint")}</FieldDescription>}
    </Field>
  );
}

/** Onde criar: no projeto escolhido na tela (pede aprovação para rodar) ou global (roda sem aprovação: o aviso diz). */
export function ScopePicker({ scope, onChange, project }: {
  scope: WorkflowScope;
  onChange: (scope: WorkflowScope) => void;
  project: Project | undefined;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{t("workflows.new.where")}</legend>
      <RadioGroup aria-label={t("workflows.new.where")} value={scope} onValueChange={(v) => (v === "project" || v === "global") && onChange(v)}
        className="grid gap-2 sm:grid-cols-2">
        <label className={cx(OPTION, !project && "opacity-60")}>
          <Radio value="project" disabled={!project} className="mt-0.5"><RadioIndicator /></Radio>
          <span>{t("workflows.new.where.project", { name: project?.name ?? "…" })}</span>
        </label>
        <label className={OPTION}>
          <Radio value="global" className="mt-0.5"><RadioIndicator /></Radio>
          <span>{t("workflows.new.where.global")}</span>
        </label>
      </RadioGroup>
      {scope === "global" ? (
        <p role="note" className="text-waiting flex items-start gap-1.5 text-xs">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> {t("workflows.new.where.globalWarn")}
        </p>
      ) : (
        <p className="text-muted-fg text-xs">{t("workflows.new.where.projectHint")}</p>
      )}
      {!project && <p className="text-muted-fg text-xs">{t("workflows.new.where.needsProject")}</p>}
    </fieldset>
  );
}

/** Abre o editor do workflow recém-criado: o do projeto pelo projeto, o global sem ele (lê o global, não um do projeto). */
export function useOpenEditor() {
  const navigate = useNavigate();
  return (name: string, scope: WorkflowScope, project: string | null) => void navigate({
    to: "/workflows/$name/edit",
    params: { name },
    search: (s) => ({ ...validateRootSearch(s), ...(scope === "project" && project ? { project } : {}) }),
  });
}

/**
 * «Novo workflow»: a partir de um modelo ou pedindo à IA. Os dois criam o arquivo e abrem o editor; criar nunca
 * substitui nem aprova nada.
 */
export function NewWorkflowDialog({ project: given, projects = [], library, initialTab = "template", onClose }: {
  initialTab?: "template" | "ask";
  /** O projeto da tela; sem ele, a pessoa escolhe aqui (ou cria um global). */
  project: Project | undefined;
  projects?: Project[];
  library: readonly WorkflowEntry[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"template" | "ask">(initialTab);
  const [picked, setPicked] = useState<string | null>(null);
  const project = given ?? projects.find((p) => p.id === picked);
  const items = projects.map((p) => ({ value: p.id, label: p.name }));
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto">
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t("workflows.new.title")}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("workflows.new.description")}</DialogDescription>
          </div>
          {!given && projects.length > 0 && (
            <Field>
              <FieldLabel>{t("workflows.new.project")}</FieldLabel>
              <Select value={picked} items={items} placeholder={t("workflows.new.projectPick")} onValueChange={(v) => typeof v === "string" && setPicked(v)}>
                <SelectTrigger aria-label={t("workflows.new.project")} className="w-full justify-between"><SelectValue /></SelectTrigger>
                <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
              </Select>
              <FieldDescription>{t("workflows.new.projectHint")}</FieldDescription>
            </Field>
          )}
          <Tabs value={tab} onValueChange={(value) => setTab(value as "template" | "ask")} className="flex flex-col gap-3">
            <TabsList aria-label={t("workflows.new.tabs")}>
              <TabsTab value="template">{t("workflows.new.tab.template")}</TabsTab>
              <TabsTab value="ask">{t("workflows.new.tab.ask")}</TabsTab>
            </TabsList>
            <TabsPanel value="template">
              {tab === "template" && <FromTemplate key={project?.id} project={project} library={library} onClose={onClose} />}
            </TabsPanel>
            <TabsPanel value="ask">
              {tab === "ask" && <AskAi key={project?.id} project={project} library={library} onClose={onClose} />}
            </TabsPanel>
          </Tabs>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const templateTitle = (t: TFunction, template: WorkflowTemplate) =>
  t(`workflows.template.${template.id}.title`, { defaultValue: template.title ?? template.id });

function FromTemplate({ project, library, onClose }: { project: Project | undefined; library: readonly WorkflowEntry[]; onClose: () => void }) {
  const { t } = useTranslation();
  const templates = useWorkflowTemplates();
  const create = useCreateWorkflow();
  const openEditor = useOpenEditor();
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const [scope, setScope] = useState<WorkflowScope>(project ? "project" : "global");
  const [template, setTemplate] = useState("em-branco");
  // A lista da tela mostra o do projeto no lugar do global de mesmo nome: os do lugar escolhido vêm de lá.
  const taken = namesIn(library, scope, project?.id);
  const trimmed = name.trim();
  const submit = () => {
    setTried(true);
    if (nameProblem(trimmed, taken) || create.isPending) return;
    const where = scope === "project" ? project?.id ?? null : null;
    create.mutate({ name: trimmed, scope, project: where, template }, {
      onSuccess: (view) => {
        toast.success(scope === "project" ? t("workflows.new.createdProject", { name: view.name }) : t("workflows.new.created", { name: view.name }));
        onClose();
        openEditor(view.name, scope, project?.id ?? null);
      },
    });
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <NameField value={name} onChange={setName} taken={taken} showError={tried} />
      <ScopePicker scope={scope} onChange={setScope} project={project} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t("workflows.new.templates")}</legend>
        {templates.isError ? (
          <p role="alert" className="text-failed text-sm">{templates.error.message}</p>
        ) : templates.isPending ? (
          <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.new.templatesLoading")}</p>
        ) : (
          <RadioGroup aria-label={t("workflows.new.templates")} value={template} onValueChange={(v) => typeof v === "string" && setTemplate(v)}
            className="grid gap-2 sm:grid-cols-2">
            {templates.data.map((item) => {
              const title = templateTitle(t, item);
              return (
                <label key={item.id} className={OPTION}>
                  <Radio value={item.id} aria-label={t("workflows.new.templateLabel", { name: title })} className="mt-0.5"><RadioIndicator /></Radio>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium">{title}</span>
                    <span className="text-muted-fg text-xs">
                      {t(`workflows.template.${item.id}.text`, { defaultValue: item.description ?? "" })}
                    </span>
                    <span className="text-muted-fg flex flex-wrap gap-1 text-xs">
                      <span>{t("workflows.steps", { count: item.steps })}</span>
                      {item.kinds.map((kind) => (
                        <span key={kind} className="bg-muted rounded-pill px-1.5">{t(`workflows.editor.type.${kind}`)}</span>
                      ))}
                      {(item.levels ?? []).map((level) => (
                        <span key={level} className="border-line rounded-pill border px-1.5">{t(`levels.${level}`)}</span>
                      ))}
                    </span>
                  </span>
                </label>
              );
            })}
          </RadioGroup>
        )}
      </fieldset>
      {create.isError && <p role="alert" className="text-failed text-sm break-words">{create.error.message}</p>}
      <div className="flex justify-end gap-2">
        <DialogClose>{t("workflows.new.cancel")}</DialogClose>
        <Button type="submit" className={PRIMARY} disabled={create.isPending || (scope === "project" && !project)}>
          {create.isPending ? t("workflows.new.creating") : t("workflows.new.create")}
        </Button>
      </div>
    </form>
  );
}

/** Pede o workflow à IA; o rascunho só vira arquivo, e abre no editor, quando a pessoa clica. */
function AskAi({ project, library, caseStage, onClose, onCreated }: {
  project: Project | undefined;
  library: readonly WorkflowEntry[];
  caseStage?: string;
  onClose: () => void;
  onCreated?: (name: string) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const create = useCreateWorkflow();
  const openEditor = useOpenEditor();
  const [name, setName] = useState("");
  // O da etapa de um chamado vale para todos os chamados, então fica na biblioteca global.
  const [scope, setScope] = useState<WorkflowScope>(project && !caseStage ? "project" : "global");
  const taken = namesIn(library, scope, project?.id);
  const nameFor = (request: string) => {
    const typed = name.trim();
    if (typed) return nameProblem(typed, taken) ? null : typed;
    const base = suggestName(request) || "novo-workflow";
    return nameProblem(base, taken) ? copyName(base, taken) : base;
  };
  const use = (source: string, wanted: string) => {
    const final = name.trim() && !nameProblem(name.trim(), taken) ? name.trim() : wanted;
    create.mutate({ name: final, scope, project: scope === "project" ? project?.id ?? null : null, source }, {
      onSuccess: (view) => void Promise.resolve(onCreated?.(view.name)).then(() => {
        toast.success(scope === "project" ? t("workflows.new.createdProject", { name: view.name }) : t("workflows.new.created", { name: view.name }));
        onClose();
        openEditor(view.name, scope, project?.id ?? null);
      }),
    });
  };
  return (
    <div className="flex flex-col gap-4">
      <NameField value={name} onChange={setName} taken={taken} hint={t("workflows.ask.nameHint")} showError={false} />
      {!caseStage && <ScopePicker scope={scope} onChange={setScope} project={project} />}
      <WorkflowAssistant project={project?.id ?? null} nameFor={nameFor} caseStage={caseStage} useLabel={t("workflows.new.create")}
        mine={(job) => !taken.includes(job.subject ?? "")} onUse={(proposal, wanted) => use(proposal.source, wanted)} />
      {create.isError && <p role="alert" className="text-failed text-sm break-words">{create.error.message}</p>}
    </div>
  );
}

/** «Pedir para a IA» sozinho, para quem já está num lugar com destino certo (a etapa de um chamado). */
export function AskWorkflowDialog(props: Parameters<typeof AskAi>[0]) {
  const { t } = useTranslation();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto">
          <DialogTitle className="text-lg font-semibold">{t("workflows.ask.button")}</DialogTitle>
          <AskAi {...props} />
          <div className="flex justify-end"><DialogClose>{t("workflows.new.cancel")}</DialogClose></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
