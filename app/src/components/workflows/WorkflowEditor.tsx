import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, CircleAlertIcon, InfoIcon, SaveIcon, ShieldCheckIcon, SparklesIcon, TriangleAlertIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { toast } from "@ui-sdk/react/toast";
import type { WorkflowApprovalState, WorkflowDiagnostic, WorkflowYaml } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { AddStepMenu } from "@/components/workflows/AddStepMenu";
import { WorkflowAssistant } from "@/components/workflows/WorkflowAssistant";
import { WorkflowCanvas } from "@/components/workflows/WorkflowCanvas";
import { WorkflowInspector, type YamlEdit } from "@/components/workflows/WorkflowInspector";
import { cx } from "@/lib/cx";
import { useRequestWorkflowApproval, useSaveWorkflowYaml, useValidateWorkflow, useWorkflowYaml } from "@/lib/daemon/workflows";
import { readWorkflowDoc, stepOfPath } from "@/lib/workflow-yaml";
import { validateRootSearch } from "@/router-search";


/** Quanto esperar depois da última tecla antes de pedir a validação ao daemon. */
const VALIDATE_DELAY_MS = 400;

function useDelayed<T>(value: T, ms: number): T {
  const [delayed, setDelayed] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return delayed;
}

/**
 * `#/workflows/<nome>/edit`: o editor visual. O YAML, à direita, é a fonte da verdade: o canvas e o inspector são lidos
 * dele a cada mudança, e editar no inspector reescreve só as linhas do campo no YAML. O daemon valida o texto enquanto a
 * pessoa edita (problemas com a linha, que leva o editor até ela). Salvar grava o arquivo; o conteúdo novo de um workflow
 * do projeto só roda depois de aprovado de novo.
 */
export function WorkflowEditor({ name, project }: { name: string; project: string | null }) {
  const { t } = useTranslation();
  const loaded = useWorkflowYaml(name, project);
  if (loaded.isError) {
    return (
      <EditorFrame name={name} project={project} dirty={false}>
        <p role="alert" className="text-failed text-sm">{loaded.error.message}</p>
      </EditorFrame>
    );
  }
  if (loaded.isPending) {
    return (
      <EditorFrame name={name} project={project} dirty={false}>
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.editor.loading")}</p>
      </EditorFrame>
    );
  }
  return <EditorBody key={`${project}:${name}`} initial={loaded.data} project={project} />;
}

/** A moldura da tela: voltar, o nome e as ações. Voltar com mudanças não salvas pede confirmação. */
function EditorFrame({ name, project, dirty, meta, actions, children }: {
  name: string;
  project: string | null;
  dirty: boolean;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  const back = () => void navigate({
    to: "/automations",
    search: (s) => ({ ...validateRootSearch(s), type: "workflow", ...(project ? { project } : {}) }),
  });
  return (
    <section aria-label={t("workflows.editor.title", { name })} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 md:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <Button aria-label={t("workflows.editor.back")} title={t("workflows.editor.back")} onClick={() => (dirty ? setLeaving(true) : back())}>
            <ArrowLeftIcon aria-hidden className="size-4" />
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold">{t("workflows.editor.title", { name })}</h1>
            {meta}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
      <AlertDialog open={leaving} onOpenChange={setLeaving}>
        <AlertDialogBackdrop />
        <AlertDialogContent className="modal-confirm">
          <div className="space-y-1">
            <AlertDialogTitle className="text-lg font-semibold">{t("workflows.editor.leaveTitle")}</AlertDialogTitle>
            <AlertDialogDescription className="text-muted-fg text-sm">{t("workflows.editor.leaveDescription")}</AlertDialogDescription>
          </div>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>{t("workflows.editor.keepEditing")}</AlertDialogClose>
            <Button className="text-failed" data-agent-confirm={t("workflows.editor.leaveTitle")} onClick={back}>
              {t("workflows.editor.discard")}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function EditorBody({ initial, project }: { initial: WorkflowYaml; project: string | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const save = useSaveWorkflowYaml();
  const request = useRequestWorkflowApproval();
  const [source, setSource] = useState(initial.source);
  const [saved, setSaved] = useState(initial.source);
  const [approval, setApproval] = useState<WorkflowApprovalState>();
  const [selected, setSelected] = useState<number | null>(null);
  const [goto, setGoto] = useState<{ line: number; at: number }>();
  const [asking, setAsking] = useState(false);
  const dirty = source !== saved;

  const doc = useMemo(() => readWorkflowDoc(source), [source]);
  const step = selected !== null && selected < doc.steps.length ? selected : doc.steps.length > 0 ? 0 : null;

  const checked = useDelayed(source, VALIDATE_DELAY_MS);
  const validation = useValidateWorkflow(initial.name, checked);
  const diagnostics = validation.data?.diagnostics ?? initial.diagnostics;
  const checking = checked !== source || validation.isFetching;
  const problems = useMemo(() => {
    const byStep = new Map<number, number>();
    for (const d of diagnostics) {
      const index = stepOfPath(d.path);
      if (index !== undefined && d.severity !== "hint") byStep.set(index, (byStep.get(index) ?? 0) + 1);
    }
    return byStep;
  }, [diagnostics]);

  const reveal = useCallback((line: number) => setGoto({ line, at: Date.now() }), []);
  const edit = useCallback((change: YamlEdit) => setSource((current) => change(current)), []);
  const select = useCallback((index: number) => setSelected(index), []);

  const write = () => {
    if (!dirty || save.isPending) return;
    const sent = source;
    save.mutate({ name: initial.name, project, scope: initial.scope, source: sent }, {
      onSuccess: (view) => {
        setSaved(sent);
        setApproval(view.approval.state);
        toast.success(t("workflows.editor.saved", { name: initial.name }));
      },
    });
  };
  const askApproval = () => {
    if (!project) return;
    request.mutate({ name: initial.name, project }, { onSuccess: () => void navigate({ to: "/approvals" }) });
  };

  const errors = diagnostics.filter((d) => d.severity === "error").length;
  return (
    <EditorFrame name={initial.name} project={project} dirty={dirty}
      meta={
        <p className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
          {doc.title && <span>{doc.title}</span>}
          <span>{t(`workflows.scope.${initial.scope}`)}</span>
          <span>· {t("workflows.steps", { count: doc.steps.length })}</span>
          <span className={cx(dirty && "text-waiting font-medium")}>· {dirty ? t("workflows.editor.unsaved") : t("workflows.editor.upToDate")}</span>
        </p>
      }
      actions={
        <>
          {initial.scope === "project" && <span className="text-muted-fg max-w-72 text-xs">{t("workflows.editor.saveHint")}</span>}
          {initial.scope === "global" && <span className="text-waiting max-w-72 text-xs">{t("workflows.editor.globalHint")}</span>}
          <Button onClick={() => setAsking(true)}>
            <SparklesIcon aria-hidden className="size-4" /> <span>{t("workflows.ask.button")}</span>
          </Button>
          <AddStepMenu steps={doc.steps} onAdd={(change, index) => {
            edit(change);
            setSelected(index);
          }} />
          <Button className={PRIMARY} disabled={!dirty || save.isPending} onClick={write}>
            <SaveIcon aria-hidden className="size-4" /> <span>{t("workflows.editor.save")}</span>
          </Button>
        </>
      }>
      {save.isError && <p role="alert" className="text-failed text-sm break-words">{save.error.message}</p>}
      {asking && (
        <Dialog open onOpenChange={setAsking}>
          <DialogBackdrop />
          <DialogContent className="modal-lg">
            <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto">
              <DialogTitle className="text-lg font-semibold">{t("workflows.ask.button")}</DialogTitle>
              {/* Troca só o texto do editor: salvar continua sendo da pessoa, e desfazer no editor volta ao de antes. */}
              <WorkflowAssistant project={project} nameFor={() => initial.name} current={source} mine={(job) => job.subject === initial.name}
                useLabel={t("workflows.ask.apply")} onUse={(proposal) => { setSource(proposal.source); setAsking(false); }} />
              <div className="flex justify-end"><DialogClose>{t("workflows.new.cancel")}</DialogClose></div>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {approval && approval !== "approved" && !dirty && (
        <div role="status" className="border-line flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
          <p className="text-waiting text-sm">{t("workflows.editor.needsApproval")}</p>
          {project && approval === "needs_approval" && (
            <Button disabled={errors > 0 || request.isPending} onClick={askApproval}>
              <ShieldCheckIcon aria-hidden className="size-4" /> <span>{t("workflows.editor.askApproval")}</span>
            </Button>
          )}
          {approval === "pending" && (
            <Button onClick={() => void navigate({ to: "/approvals" })}>
              <ShieldCheckIcon aria-hidden className="size-4" /> <span>{t("workflows.openApprovals")}</span>
            </Button>
          )}
        </div>
      )}
      {request.isError && <p role="alert" className="text-failed text-sm">{request.error.message}</p>}
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1fr)_18rem_minmax(0,1fr)]">
        <WorkflowCanvas steps={doc.steps} problems={problems} selected={step} onSelect={select} />
        <WorkflowInspector key={step ?? "none"} step={step === null ? undefined : doc.steps[step]} steps={doc.steps}
          onEdit={edit} onReveal={reveal} />
        <div className="border-line h-[60vh] min-h-72 overflow-hidden rounded-lg border lg:h-auto">
          <YamlField label={t("workflows.editor.yaml")} value={source} goto={goto} onChange={setSource} onSave={write} />
        </div>
      </div>
      <ProblemsPanel diagnostics={diagnostics} checking={checking} onOpen={(d) => {
        if (d.line > 0) reveal(d.line);
        const index = stepOfPath(d.path);
        if (index !== undefined) setSelected(index);
      }} />
    </EditorFrame>
  );
}

const SEVERITY = {
  error: { Icon: CircleAlertIcon, className: "text-failed" },
  warning: { Icon: TriangleAlertIcon, className: "text-waiting" },
  hint: { Icon: InfoIcon, className: "text-muted-fg" },
} as const;

/** Os problemas da validação; a linha leva o editor de YAML até ela (e escolhe o passo, quando é de um passo). */
function ProblemsPanel({ diagnostics, checking, onOpen }: {
  diagnostics: readonly WorkflowDiagnostic[];
  checking: boolean;
  onOpen: (d: WorkflowDiagnostic) => void;
}) {
  const { t } = useTranslation();
  return (
    <section aria-label={t("workflows.errors")} className="border-line flex max-h-48 shrink-0 flex-col gap-1 overflow-y-auto rounded-lg border p-3">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        {t("workflows.errors")}
        <span className="text-muted-fg text-xs font-normal">
          {checking ? t("workflows.editor.checking") : t("workflows.editor.problems", { count: diagnostics.length })}
        </span>
      </h2>
      {diagnostics.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("workflows.editor.noProblems")}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm">
          {diagnostics.map((d, i) => {
            const { Icon, className } = SEVERITY[d.severity] ?? SEVERITY.error;
            return (
              <li key={i} className="flex items-start gap-2">
                <Icon aria-hidden className={cx("mt-0.5 size-4 shrink-0", className)} />
                <span className="min-w-0">
                  {d.line > 0 && (
                    <button type="button" className="text-primary mr-1 tabular-nums underline" onClick={() => onOpen(d)}>
                      {t("workflows.errorLine", { line: d.line, col: d.col })}
                    </button>
                  )}
                  <span>{d.message}</span>
                  {d.fix && <span className="text-muted-fg"> {d.fix}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * O YAML do workflow num campo de texto: o editor de código do app (Monaco) é só leitura. `goto` põe o cursor no começo
 * da linha (um problema clicado); Ctrl+S (⌘S) salva, como no editor.
 */
function YamlField({ label, value, goto, onChange, onSave }: {
  label: string;
  value: string;
  goto?: { line: number; at: number };
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = area.current;
    if (!el || !goto) return;
    const lines = el.value.split("\n");
    const line = Math.min(goto.line, lines.length);
    const start = lines.slice(0, line - 1).reduce((n, text) => n + text.length + 1, 0);
    el.focus();
    el.setSelectionRange(start, start);
    // Rola até a linha: a altura de uma linha vezes as linhas antes dela, com a linha no meio.
    const height = parseFloat(getComputedStyle(el).lineHeight) || 18;
    el.scrollTop = Math.max(0, (line - 1) * height - el.clientHeight / 2);
  }, [goto?.line, goto?.at]);
  return (
    <textarea
      ref={area}
      aria-label={label}
      value={value}
      spellCheck={false}
      onChange={(event) => onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "s") {
          event.preventDefault();
          onSave();
        }
      }}
      className="bg-bg text-fg h-full w-full resize-none p-3 font-mono text-xs leading-5 outline-none"
    />
  );
}
