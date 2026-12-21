import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon } from "lucide-react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { toast } from "@ui-sdk/react/toast";
import type { CaseCandidate, CaseSettings } from "@/api";
import { DONE, stagesOf } from "@/lib/cases";
import { useCaseCandidates, useImportCases } from "@/lib/daemon/cases";
import { Choice, Submit } from "./parts";

/** As pastas que ainda não são chamados, com a etapa sugerida. O que não foi reconhecido começa desmarcado. */
export function ImportCasesDialog({ settings, onClose }: { settings: CaseSettings; onClose: () => void }) {
  const { t } = useTranslation();
  const candidates = useCaseCandidates(!!settings.root);
  const importing = useImportCases();
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [stages, setStages] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const list = candidates.data ?? [];
  const [kinds, setKinds] = useState<Record<string, string>>({});
  const kindOf = (c: CaseCandidate) => kinds[c.folder] ?? c.kind;
  const stageOf = (c: CaseCandidate) => {
    const allowed = stagesOf(settings, kindOf(c));
    const wanted = stages[c.folder] ?? c.stage;
    return wanted === DONE ? DONE : allowed.find((s) => s.id === wanted)?.id ?? allowed[0]!.id;
  };
  const chosen = list.filter((c) => picked[c.folder] ?? c.stage !== null);
  const options = (c: CaseCandidate) => [...stagesOf(settings, kindOf(c)).map(({ id, name }) => ({ value: id, label: name })), { value: DONE, label: t("cases.done") }];

  const submit = async () => {
    setError(null);
    try {
      const done = await importing.mutateAsync(chosen.map((c) => ({ folder: c.folder, stage: stageOf(c), kind: kindOf(c) })));
      toast.success(t("cases.import.done", { count: done.length }));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("cases.error"));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-lg">
        <form className="flex min-h-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">{t("cases.import.title")}</DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("cases.import.description")}</DialogDescription>
          </div>
          {!settings.root ? <p className="text-sm">{t("cases.import.noRoot")}</p>
            : candidates.isError ? <p role="alert" className="text-failed text-sm">{candidates.error.message}</p>
            : candidates.isPending ? <p role="status" className="text-muted-fg text-sm">{t("cases.import.reading")}</p>
            : list.length === 0 ? <p className="text-muted-fg text-sm">{t("cases.import.empty")}</p>
            : (
              <ul className="border-line divide-line max-h-[55vh] divide-y overflow-y-auto rounded-lg border">
                {list.map((c) => (
                  <li key={c.folder} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <Checkbox aria-label={c.folder} checked={picked[c.folder] ?? c.stage !== null}
                      onCheckedChange={(checked) => setPicked((old) => ({ ...old, [c.folder]: checked === true }))}>
                      <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
                    </Checkbox>
                    <div className="min-w-0 flex-1 basis-60">
                      <p className="truncate text-sm font-medium" title={c.title}>{c.title}</p>
                      <p className="text-muted-fg truncate text-xs" title={c.found.join("\n") || undefined}>
                        <code>{c.folder}</code> · {c.stage === null ? t("cases.import.unknown") : t("cases.import.found", { files: c.found.map((f) => f.split("/").pop()).join(", ") || "—" })}
                      </p>
                    </div>
                    <Choice label={t("cases.import.kindOf", { folder: c.folder })} className="min-w-28" value={kindOf(c)}
                      options={settings.kinds.map(({ id, name }) => ({ value: id, label: name }))} onChange={(kind) => setKinds((old) => ({ ...old, [c.folder]: kind }))} />
                    <Choice label={t("cases.import.stageOf", { folder: c.folder })} value={stageOf(c)} options={options(c)}
                      onChange={(stage) => {
                        setStages((old) => ({ ...old, [c.folder]: stage }));
                        setPicked((old) => ({ ...old, [c.folder]: true }));
                      }} />
                  </li>
                ))}
              </ul>
            )}
          {error && <p role="alert" className="text-failed text-sm">{error}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose>{t("cases.cancel")}</DialogClose>
            <Submit disabled={chosen.length === 0 || importing.isPending}>{t("cases.import.submit", { count: chosen.length })}</Submit>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
