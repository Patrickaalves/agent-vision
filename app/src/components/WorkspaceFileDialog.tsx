import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { FolderOpenIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import { api, ApiError, type Workspace } from "@/api";
import { invalidateProjects } from "@/lib/daemon/projects";
import { canPickDirectory, pickDirectory, pickWorkspaceFile } from "@/lib/projects";
import { setProjectScope } from "@/lib/workspaces";
import { FolderBrowser } from "./FolderBrowser";

/** Importa um `.code-workspace` do VS Code ou, com `space`, exporta o espaço para um. */
export function WorkspaceFileDialog({ space, close }: { space?: Workspace; close: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [path, setPath] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [pickError, setPickError] = useState("");
  const run = useMutation({
    mutationFn: async (overwrite: boolean) => {
      if (space) {
        const saved = await api.exportWorkspace(space.id, path, overwrite);
        return () => toast.success(t("ws.exported"), { description: saved.path });
      }
      const done = await api.importWorkspace(path);
      await invalidateProjects(qc);
      setProjectScope(`workspace:${done.workspace.id}`);
      const added = t("ws.imported", { name: done.workspace.name, count: done.added });
      return () => done.missing.length
        ? toast.warning(added, { description: t("ws.importMissing", { folders: done.missing.join(", ") }) })
        : toast.success(added);
    },
    onSuccess: (notify) => { notify(); close(); },
  });
  const exists = !!space && run.error instanceof ApiError && run.error.status === 409;
  const change = (next: string) => { setPath(next); setPickError(""); run.reset(); };
  const browse = async () => {
    if (!canPickDirectory()) return setBrowsing(!browsing);
    try {
      const title = t(space ? "ws.exportFolder" : "ws.importFile");
      const picked = await (space ? pickDirectory(title) : pickWorkspaceFile(title));
      if (picked) change(picked);
    } catch (e) {
      setPickError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !run.isPending) close(); }}>
      <DialogBackdrop />
      <DialogContent className={browsing ? "modal-lg" : "modal-sm"}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (path && !run.isPending && !exists) run.mutate(false); }}>
          <DialogTitle className="text-lg font-semibold">{t(space ? "ws.export" : "ws.import")}</DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t(space ? "ws.exportHint" : "ws.importHint")}</DialogDescription>
          <Field>
            <FieldLabel>{t(space ? "ws.exportFolder" : "ws.importFile")}</FieldLabel>
            <div className="flex gap-2">
              <Input autoFocus value={path} onValueChange={change} spellCheck={false} className="min-w-0 flex-1 font-mono text-xs"
                placeholder={space ? "~/workspaces" : "~/workspaces/app.code-workspace"} />
              <Button type="button" aria-expanded={canPickDirectory() ? undefined : browsing} disabled={run.isPending} onClick={() => void browse()}>
                <FolderOpenIcon aria-hidden /> {t(space ? "projects.browse" : "ws.importPick")}
              </Button>
            </div>
          </Field>
          {browsing && <FolderBrowser start={space ? path : ""} files={!space} onCancel={() => setBrowsing(false)}
            onChoose={(picked) => { change(picked); setBrowsing(false); }} />}
          {exists ? <p role="alert" className="text-sm">{t("ws.exportExists")}</p>
            : (pickError || run.error) && <p role="alert" className="text-failed text-sm wrap-anywhere">{pickError || run.error?.message}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose disabled={run.isPending}>{t("projects.cancel")}</DialogClose>
            {exists
              ? <Button type="button" className="bg-primary text-primary-fg" disabled={run.isPending} onClick={() => run.mutate(true)}>{t("ws.exportReplace")}</Button>
              : <Button type="submit" className="bg-primary text-primary-fg" disabled={!path || run.isPending}>{t(space ? "ws.exportSave" : "ws.importSave")}</Button>}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
