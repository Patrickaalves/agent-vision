import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Link2Icon } from "lucide-react";
import { api, type CaseLink, type CaseSettings } from "@/api";
import { detailsOf, folderSlug, formOf, parseLinks, stagesOf } from "@/lib/cases";
import { projectIntegrationsQuery, useProjects } from "@/lib/daemon";
import { useCreateCase } from "@/lib/daemon/cases";
import { CaseFields } from "./CaseFields";
import { Choice, ProjectChoice, Submit } from "./parts";

/** O que já se sabe do chamado quando o diálogo abre: o item da Entrada e a etapa em que ele foi solto. */
export interface CaseDraft {
  title: string;
  links: CaseLink[];
  stage?: string;
}

/** As fontes dos projetos, uma vez cada, com o projeto que serve para lê-la. */
function useSources() {
  const projects = useProjects().data ?? [];
  const queries = useQueries({ queries: projects.map((project) => projectIntegrationsQuery(project.id)) });
  const sources = new Map<string, { projectId: string; provider: string; label: string }>();
  projects.forEach((project, i) => {
    for (const info of queries[i]?.data ?? []) {
      const key = `${info.provider} ${info.label}`;
      if (info.available && !sources.has(key)) sources.set(key, { projectId: project.id, provider: info.provider, label: `${info.name}: ${info.label}` });
    }
  });
  return sources;
}

export function NewCaseDialog({ draft, settings, onClose, onCreated }: {
  draft: CaseDraft;
  settings: CaseSettings;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const create = useCreateCase();
  const sources = useSources();
  const [text, setText] = useState(() => draft.links.map((link) => link.url || link.id).join("\n"));
  const [known, setKnown] = useState(draft.links);
  const [title, setTitle] = useState(draft.title);
  const [folder, setFolder] = useState<string | null>(null);
  const [kind, setKind] = useState(settings.kinds[0]!.id);
  const [goal, setGoal] = useState("");
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [linking, setLinking] = useState(false);
  const form = formOf(settings, kind);
  const [project, setProject] = useState<string | null>(null);
  const [wanted, setStage] = useState(draft.stage);
  const stages = stagesOf(settings, kind);
  const stage = stages.find((s) => s.id === wanted)?.id ?? stages[0]!.id;
  const [chosen, setChosen] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // O que a fonte já disse (provedor e endereço) vale mais que o número solto que a pessoa digitou.
  const links = parseLinks(text).map((link) => known.find((k) => k.id === link.id && (!link.url || k.url === link.url)) ?? link);
  // O que a pessoa já digitou não some ao trocar o tipo.
  const showLinks = form?.items || linking || !!text.trim();
  const folderName = folder ?? (links.map((link) => link.id).join("_") || folderSlug(title));
  const sourceKey = chosen && sources.has(chosen) ? chosen : sources.keys().next().value;
  const source = sourceKey === undefined ? undefined : sources.get(sourceKey);

  const lookup = async () => {
    if (!source) return;
    setReading(true);
    setError(null);
    try {
      const items = await Promise.all(links.map((link) => api.workItem(source.projectId, source.provider, link.id)));
      setKnown(items.map((item) => ({ provider: item.provider, id: item.id, url: item.url })));
      setTitle((now) => now.trim() || (items[0]?.title ?? ""));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("cases.error"));
    } finally {
      setReading(false);
    }
  };

  const submit = async () => {
    setError(null);
    try {
      const created = await create.mutateAsync({ title, links, folder: settings.root ? folderName : "", stage, kind, goal, details: detailsOf(form, texts), project_id: project });
      onCreated(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("cases.error"));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t("cases.new")}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("cases.new.description")}</DialogDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span aria-hidden>{t("cases.kind")}</span>
            <Choice label={t("cases.kind")} value={kind} onChange={setKind} options={settings.kinds.map(({ id, name }) => ({ value: id, label: name }))} />
          </div>
          {showLinks && (
            <Field>
              <FieldLabel>{t("cases.new.links")}</FieldLabel>
              <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
          )}
          {showLinks && source && (
            <div className="flex flex-wrap items-center gap-2">
              {sources.size > 1 && (
                <Choice label={t("cases.new.source")} value={sourceKey!} onChange={setChosen}
                  options={[...sources].map(([value, { label }]) => ({ value, label }))} />
              )}
              <Button type="button" disabled={links.length === 0 || reading} onClick={() => void lookup()}>{t("cases.new.lookup")}</Button>
            </div>
          )}
          <Field>
            <FieldLabel>{t("cases.new.name")}</FieldLabel>
            <Input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <CaseFields form={form} goal={goal} onGoal={setGoal} texts={texts} onText={(id, value) => setTexts((old) => ({ ...old, [id]: value }))} />
          {!showLinks && (
            <Button type="button" className="text-muted-fg self-start border-transparent bg-transparent shadow-none" onClick={() => setLinking(true)}>
              <Link2Icon aria-hidden className="size-4" /> {t("cases.new.addLink")}
            </Button>
          )}
          <ProjectChoice value={project} onChange={setProject} />
          <details className="text-sm">
            <summary className="cursor-pointer">
              {t("cases.new.more")}
              <span className="text-muted-fg"> · {[settings.root && folderName, stages.find((s) => s.id === stage)?.name].filter(Boolean).join(" · ")}</span>
            </summary>
            <div className="mt-3 flex flex-col gap-4">
              {settings.root ? (
                <Field>
                  <FieldLabel>{t("cases.new.folder")}</FieldLabel>
                  <Input value={folderName} onChange={(e) => setFolder(e.target.value)} />
                  <FieldDescription className="text-muted-fg text-xs break-all">{t("cases.new.folderHint", { root: settings.root })}</FieldDescription>
                </Field>
              ) : <p className="text-muted-fg text-xs">{t("cases.new.noRoot")}</p>}
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span aria-hidden>{t("cases.new.stage")}</span>
                <Choice label={t("cases.new.stage")} value={stage} onChange={setStage}
                  options={stages.map(({ id, name }) => ({ value: id, label: name }))} />
              </div>
            </div>
          </details>
          {error && <p role="alert" className="text-failed text-sm">{error}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose>{t("cases.cancel")}</DialogClose>
            <Submit disabled={!title.trim() || create.isPending}>{t("cases.new.submit")}</Submit>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
