// Os diálogos das pendências: o resumo do que será gravado antes de responder (é ele a confirmação) e o cancelar.
// «Seguir a recomendação» nunca envia sozinho: passa por aqui com a opção por extenso.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import { toast } from "@ui-sdk/react/toast";
import type { Pending, PendingAnswerInput } from "@/api";
import { recommendedOption, useAnswerPending, useCancelPending } from "@/lib/daemon/pending";

/** A resposta montada pela tela, ainda não gravada. */
export type AnswerDraft = { form: PendingAnswerInput["form"]; option: string | null; text: string | null };

export function AnswerConfirmDialog({ pending: p, draft, correct = false, onClose, onDone }: {
  pending: Pending;
  draft: AnswerDraft;
  correct?: boolean;
  onClose: () => void;
  onDone?: (answered: Pending) => void;
}) {
  const { t } = useTranslation();
  const answer = useAnswerPending();
  const [error, setError] = useState<string | null>(null);
  const recommended = recommendedOption(p);
  const option = draft.option ? p.options[draft.option.charCodeAt(0) - 65] : undefined;
  const followed = draft.form === "option" && recommended?.letter === draft.option;
  const submit = () => {
    setError(null);
    answer.mutate(
      { id: p.id, input: { form: draft.form, option: draft.option, text: draft.text }, correct },
      {
        onSuccess: (answered) => {
          toast.success(t("pending.toast.answered"));
          onClose();
          onDone?.(answered);
        },
        onError: (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
      },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !answer.isPending) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-sm">
        <DialogTitle>{t(correct ? "pending.confirm.correctTitle" : "pending.confirm.title")}</DialogTitle>
        <DialogDescription className="wrap-anywhere">#{p.seq} {p.title}</DialogDescription>
        <div className="flex flex-col gap-2 text-sm">
          {draft.form === "option" && option && (
            <p className="font-medium wrap-anywhere">{t("pending.confirm.option", { letter: draft.option, label: option.label })}</p>
          )}
          {draft.form === "other" && <p className="font-medium">{t("pending.confirm.other")}</p>}
          {draft.form === "adjust" && <p className="font-medium">{t("pending.confirm.adjust")}</p>}
          {draft.form === "option" && draft.text && <p className="text-muted-fg">{t("pending.confirm.comment")}</p>}
          {draft.text && <p className="border-line border-s-2 ps-2 whitespace-pre-wrap wrap-anywhere">{draft.text}</p>}
          {recommended && p.kind === "question" && (
            <p className={followed ? "text-completed" : "text-muted-fg"}>
              {followed ? t("pending.confirm.followed") : t("pending.confirm.different", { letter: recommended.letter })}
            </p>
          )}
          {recommended?.option && followed && p.recommendation_reason && (
            <p className="text-muted-fg wrap-anywhere">{p.recommendation_reason}</p>
          )}
          <p className="text-muted-fg text-xs">{t("pending.confirm.delivery")}</p>
          {error && <p role="alert" className="text-failed wrap-anywhere">{error}</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose disabled={answer.isPending}>{t("pending.confirm.back")}</DialogClose>
          <Button data-variant="solid" disabled={answer.isPending} onClick={submit}>{t("pending.confirm.submit")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** «Cancelar esta pendência», com a confirmação forte (não dá para desfazer). */
export function CancelPendingDialog({ pending: p }: { pending: Pending }) {
  const { t } = useTranslation();
  const cancel = useCancelPending();
  const text = t("pending.cancelConfirm.text");
  return (
    <AlertDialog>
      <AlertDialogTrigger data-variant="ghost" className="text-muted-fg">{t("pending.action.cancel")}</AlertDialogTrigger>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <AlertDialogTitle>{t("pending.cancelConfirm.title", { seq: p.seq })}</AlertDialogTitle>
        <AlertDialogDescription>{text}</AlertDialogDescription>
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("pending.confirm.back")}</AlertDialogClose>
          <AlertDialogClose data-variant="solid" value="confirm" data-agent-confirm={text}
            onClick={() => cancel.mutate({ id: p.id }, {
              onSuccess: () => toast.success(t("pending.toast.cancelled")),
              onError: (cause) => toast.error(cause instanceof Error ? cause.message : String(cause)),
            })}>
            {t("pending.cancelConfirm.submit")}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
