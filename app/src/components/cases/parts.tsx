import { useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { toast } from "@ui-sdk/react/toast";
import { ApiError, type CaseSettings, type CaseView } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { DONE } from "@/lib/cases";
import { cx } from "@/lib/cx";
import { useProjects } from "@/lib/daemon";
import { useMoveCase } from "@/lib/daemon/cases";

export function useStageName(settings: CaseSettings | undefined) {
  const { t } = useTranslation();
  return (id: string) => id === DONE ? t("cases.done") : settings?.stages.find((stage) => stage.id === id)?.name ?? id;
}

export function Choice({ label, value, options, onChange, className, placeholder }: {
  label: string;
  placeholder?: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <Select value={value || null} items={options} onValueChange={(next) => typeof next === "string" && onChange(next)}>
      <SelectTrigger aria-label={label} className={cx("min-w-40 justify-between", className)}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/** O projeto em que os workflows rodam. Opcional: uma análise pode não ter código. */
export function ProjectChoice({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const { t } = useTranslation();
  const projects = useProjects().data ?? [];
  if (projects.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span aria-hidden>{t("cases.project")}</span>
      <Choice label={t("cases.project")} value={value ?? "none"} onChange={(id) => onChange(id === "none" ? null : id)}
        options={[{ value: "none", label: t("cases.project.none") }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
    </div>
  );
}

export function Submit(props: Omit<ComponentProps<typeof Button>, "type" | "className">) {
  return <Button type="submit" className={PRIMARY} {...props} />;
}

/** Muda a etapa. Se o daemon disser que há passo em aberto, `dialog` mostra quais e pergunta se move assim mesmo. */
export function useCaseMove(settings: CaseSettings | undefined) {
  const { t } = useTranslation();
  const move = useMoveCase();
  const stageName = useStageName(settings);
  const [open, setOpen] = useState<{ item: CaseView; stage: string; missing: string[] } | null>(null);
  const run = async (item: CaseView, stage: string, confirm = false) => {
    try {
      await move.mutateAsync({ id: item.id, stage, confirm });
      setOpen(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === "case_incomplete") setOpen({ item, stage, missing: e.message.split("\n") });
      else toast.error(t("cases.error"), { description: e instanceof Error ? e.message : undefined });
    }
  };
  const dialog = (
    <Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
      <DialogBackdrop />
      {open && (
        <DialogContent className="modal-confirm">
          <DialogTitle>{t("cases.incomplete.title")}</DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t("cases.incomplete.text", { stage: stageName(open.stage) })}</DialogDescription>
          <ul className="max-h-60 list-disc overflow-y-auto ps-5 text-sm">
            {open.missing.map((step) => <li key={step}>{step}</li>)}
          </ul>
          <div className="flex justify-end gap-2">
            <DialogClose>{t("cases.cancel")}</DialogClose>
            <Button disabled={move.isPending} onClick={() => void run(open.item, open.stage, true)}>{t("cases.incomplete.confirm")}</Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
  return { move: run, pending: move.isPending, dialog };
}
