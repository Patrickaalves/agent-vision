import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Textarea } from "@ui-sdk/react/textarea";
import type { CaseSettings, CaseView } from "@/api";
import { detailsOf, editOf, formOf, parseLinks } from "@/lib/cases";
import { useEditCase } from "@/lib/daemon/cases";
import { CaseFields } from "./CaseFields";
import { ProjectChoice, Submit } from "./parts";

/** Título, objetivo, itens e projeto: um trabalho que nasceu sem item pode ganhar um depois. */
export function EditCaseDialog({ item, settings, onClose }: { item: CaseView; settings: CaseSettings; onClose: () => void }) {
  const { t } = useTranslation();
  const edit = useEditCase();
  const [title, setTitle] = useState(item.title);
  const [goal, setGoal] = useState(item.goal);
  const form = formOf(settings, item.kind);
  const [texts, setTexts] = useState<Record<string, string>>(() => Object.fromEntries(item.details.map(({ id, text }) => [id, text])));
  const [text, setText] = useState(() => item.links.map((link) => link.url || link.id).join("\n"));
  const [project, setProject] = useState(item.project_id);
  const links = parseLinks(text).map((link) => item.links.find((k) => k.id === link.id && (!link.url || k.url === link.url)) ?? link);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          edit.mutate({ id: item.id, edit: editOf(item, { title, goal, details: detailsOf(form, texts, item.details), links, project_id: project }) }, { onSuccess: onClose });
        }}>
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t("cases.edit")}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("cases.edit.description")}</DialogDescription>
          </div>
          <Field><FieldLabel>{t("cases.new.name")}</FieldLabel><Input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} /></Field>
          <CaseFields form={form} goal={goal} onGoal={setGoal} texts={texts} onText={(id, value) => setTexts((old) => ({ ...old, [id]: value }))} />
          <Field><FieldLabel>{t("cases.new.links")}</FieldLabel><Textarea rows={2} value={text} onValueChange={setText} /></Field>
          <ProjectChoice value={project} onChange={setProject} />
          {edit.isError && <p role="alert" className="text-failed text-sm">{edit.error.message}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose>{t("cases.cancel")}</DialogClose>
            <Submit disabled={!title.trim() || edit.isPending}>{t("cases.save")}</Submit>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
