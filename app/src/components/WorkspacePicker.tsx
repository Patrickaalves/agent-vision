import { useCallback, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CheckIcon, LayersIcon, PencilIcon, PlusIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { api, type Project, type ProjectDefaults, type Workspace } from "@/api";
import { invalidateProjects } from "@/lib/daemon/projects";
import { useProjects } from "@/lib/daemon";
import { setProjectScope, useScope, useWorkspaces, type ProjectScope } from "@/lib/workspaces";
import { ConnectionChoices, SkillChoices } from "./ToolChoices";
import { ProjectDefaultsForm } from "./ProjectDefaultsForm";

function Choice({ label, value, items, change }: {
  label: string; value: string; items: { value: string; label: string }[]; change: (value: string) => void;
}) {
  return (
    <Select items={items} value={value} onValueChange={v => { if (v) change(v); }}>
      <SelectTrigger aria-label={label} className="min-w-0 flex-1 justify-between text-xs">
        <SelectValue className="min-w-0 truncate" />
      </SelectTrigger>
      <SelectContent>{items.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
  );
}

function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (value: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex min-w-0 items-center gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={value => onChange(value === true)}>
        <CheckboxIndicator><CheckIcon aria-hidden className="size-3" /></CheckboxIndicator>
      </Checkbox>
      {children}
    </label>
  );
}

export function WorkspacePicker({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const { spaces, scope } = useScope();
  const [edit, setEdit] = useState<Workspace | "new" | null>(null);
  const current = spaces.find(w => scope === `workspace:${w.id}`);
  const items = [
    { value: "all", label: t("ws.all") },
    ...spaces.map(w => ({ value: `workspace:${w.id}`, label: w.name })),
    { value: "unassigned", label: t("ws.unassigned") },
  ];
  return (
    <div className="flex min-w-0 items-center gap-1">
      <LayersIcon aria-hidden className="text-muted-fg size-4" />
      <Choice value={scope} label={t("ws.scope")} items={items} change={v => setProjectScope(v as ProjectScope)} />
      {current && <Button className="size-7 p-0" disabled={disabled} aria-label={t("ws.edit")} title={t("ws.edit")} onClick={() => setEdit(current)}>
        <PencilIcon aria-hidden className="size-3.5" />
      </Button>}
      <Button className="size-7 p-0" disabled={disabled} aria-label={t("ws.new")} title={t("ws.new")} onClick={() => setEdit("new")}>
        <PlusIcon aria-hidden className="size-4" />
      </Button>
      {edit && <WorkspaceEditor initial={edit === "new" ? undefined : edit} close={() => setEdit(null)} />}
    </div>
  );
}

function WorkspaceEditor({ initial, close }: { initial?: Workspace; close: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const projects = useProjects().data ?? [];
  const [draft, setDraft] = useState<Partial<Workspace>>(initial ?? { name: "", projects: [] });
  const [confirm, setConfirm] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const updateDefaults = useCallback((defaults: ProjectDefaults, invalid: boolean) => {
    setDraft(previous => ({ ...previous, defaults }));
    setInvalid(invalid);
  }, []);
  const selected = draft.projects ?? [];
  const patch = (change: Partial<Workspace>) => setDraft(previous => ({ ...previous, ...change }));
  const save = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove && initial) { await api.deleteWorkspace(initial.id); return null; }
      return api.saveWorkspace(draft);
    },
    onSuccess: async result => {
      await invalidateProjects(qc);
      setProjectScope(result ? `workspace:${result.id}` : "all");
      close();
    },
  });
  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) close(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-lg flex max-h-[85vh] flex-col gap-4">
        <DialogTitle className="text-lg font-semibold">{t(initial ? "ws.edit" : "ws.new")}</DialogTitle>
        <DialogDescription className="text-muted-fg text-sm">{t("ws.hint")}</DialogDescription>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-1 py-1">
          <Field><FieldLabel>{t("ws.name")}</FieldLabel>
            <Input value={draft.name ?? ""} maxLength={100} onValueChange={name => patch({ name })} />
          </Field>
          <fieldset className="border-line flex max-h-52 shrink-0 flex-col gap-2 overflow-y-auto rounded-md border p-3">
            <legend>{t("sidebar.projects")}</legend>
            {projects.map(p => (
              <Toggle key={p.id} checked={selected.includes(p.id)}
                onChange={on => patch({ projects: on ? [...selected, p.id] : selected.filter(id => id !== p.id) })}>
                <span className="truncate">{p.name} <span className="text-muted-fg text-xs">{p.path}</span></span>
              </Toggle>
            ))}
          </fieldset>
          {initial?.primary_for.some(id => !selected.includes(id)) && <p role="status">{t("ws.unlink")}</p>}
          <label className="flex flex-col gap-1 text-sm">{t("ws.instructions")}
            <textarea className="border-line bg-bg min-h-24 rounded-md border p-2" maxLength={20000}
              value={draft.instructions ?? ""} onChange={e => patch({ instructions: e.target.value })} />
          </label>
          <Toggle checked={!!draft.paused} onChange={paused => patch({ paused })}>{t("ws.pause")}</Toggle>
          <Toggle checked={!!draft.local_summaries} onChange={local_summaries => patch({ local_summaries })}>{t("ws.local")}</Toggle>
          <ProjectDefaultsForm project={{ id: "workspace", defaults: initial?.defaults }} onDraft={updateDefaults} />
          <ConnectionChoices selected={draft.connections ?? []} onChange={connections => patch({ connections })} hint={t("ws.tools")} />
          <SkillChoices selected={draft.skills ?? []} onChange={skills => patch({ skills })} hint={t("ws.tools")} />
        </div>
        {save.error && <p role="alert" className="text-failed text-sm">{save.error.message}</p>}
        {confirm && <p role="alert" className="text-sm">{t("ws.deleteHint")}</p>}
        <div className="flex items-center gap-2">
          {initial && <Button className="text-failed" disabled={save.isPending} onClick={() => confirm ? save.mutate(true) : setConfirm(true)}>
            {t(confirm ? "ws.confirm" : "ws.delete")}
          </Button>}
          <DialogClose className="ml-auto" disabled={save.isPending}>{t("projects.cancel")}</DialogClose>
          {!confirm && <Button className="bg-primary text-primary-fg" disabled={invalid || !draft.name?.trim() || save.isPending}
            onClick={() => save.mutate(false)}>{t("ws.save")}</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function WorkspaceSource({ project }: { project: Project }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const spaces = useWorkspaces().data?.filter(w => w.projects.includes(project.id)) ?? [];
  const current = spaces.find(w => w.primary_for.includes(project.id));
  const update = useMutation({
    mutationFn: (value: string) => api.workspaceSource(project.id, value === "none" ? null : value),
    onSuccess: () => invalidateProjects(qc),
  });
  if (!spaces.length) return null;
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h2 className="font-medium">{t("ws.source")}</h2>
      <Choice label={t("ws.source")} value={current?.id ?? "none"} change={value => update.mutate(value)}
        items={[{ value: "none", label: t("ws.only") }, ...spaces.map(w => ({ value: w.id, label: w.name }))]} />
      {current && <p className="text-muted-fg">{t("ws.inherited", { name: current.name })}</p>}
      {spaces.filter(w => w.paused || w.local_summaries || w.defaults.max_daily_cost).map(w =>
        <p key={w.id}>{w.name} · {[w.paused && t("ws.pause"), w.local_summaries && t("ws.local"),
          w.defaults.max_daily_cost && t("projectDefaults.dailyCap")].filter(Boolean).join(" · ")}</p>)}
      {update.error && <p role="alert" className="text-failed">{update.error.message}</p>}
    </section>
  );
}
