import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { BotMessageSquareIcon, CalendarClockIcon, PlugZapIcon, SparklesIcon, StoreIcon, WorkflowIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { runAction } from "@/lib/actions";
import { validateRootSearch } from "@/router-search";

const OPTIONS = [
  ["ask", SparklesIcon],
  ["workflow", WorkflowIcon],
  ["bot", BotMessageSquareIcon],
  ["schedule", CalendarClockIcon],
  ["dify", PlugZapIcon],
  ["store", StoreIcon],
] as const;

/** «Nova automação»: a pessoa escolhe pelo que quer que aconteça, e cada opção abre o assistente que já existe para ela. */
export function NewAutomationDialog({ onClose, onWorkflow }: { onClose: () => void; onWorkflow: (tab: "template" | "ask") => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pick = (option: (typeof OPTIONS)[number][0]) => {
    onClose();
    if (option === "ask") onWorkflow("ask");
    else if (option === "workflow") onWorkflow("template");
    else if (option === "bot") runAction("bots.new");
    else if (option === "schedule") runAction("schedules.new");
    else void navigate({ to: option === "dify" ? "/dify" : "/apps", search: (s) => validateRootSearch(s) });
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-lg gap-4">
        <div className="space-y-1">
          <DialogTitle className="text-lg font-semibold">{t("automations.new")}</DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t("automations.new.description")}</DialogDescription>
        </div>
        <ul aria-label={t("automations.new.options")} className="grid gap-2 sm:grid-cols-2">
          {OPTIONS.map(([id, Icon]) => (
            <li key={id} className="flex">
              <Button onClick={() => pick(id)} className="flex h-auto w-full flex-col items-start justify-start gap-1 p-3 text-left whitespace-normal">
                <span className="flex items-center gap-2 text-sm font-semibold"><Icon aria-hidden className="text-muted-fg size-4" /> {t(`automations.new.${id}.title`)}</span>
                <span className="text-muted-fg text-xs font-normal">{t(`automations.new.${id}.text`)}</span>
              </Button>
            </li>
          ))}
        </ul>
        <div className="flex justify-end"><DialogClose>{t("workflows.new.cancel")}</DialogClose></div>
      </DialogContent>
    </Dialog>
  );
}
