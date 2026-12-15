// O detalhe de uma pendência: o contexto primeiro, depois a recomendação com o motivo e o botão principal, depois as
// opções com o efeito de cada uma, «Outra» em texto livre e o comentário. Respondida, mostra a resposta, se seguiu a
// recomendação, como chegou à tarefa e «Corrigir» nos 2 minutos. Todo texto do agent sai como texto puro.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Textarea } from "@ui-sdk/react/textarea";
import { api, type Pending, type PendingAnswerForm } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { AnswerConfirmDialog, CancelPendingDialog, type AnswerDraft } from "@/components/pending/PendingDialogs";
import { useNow } from "@/hooks/use-now";
import { useObjectUrl } from "@/lib/attachments";
import { cx } from "@/lib/cx";
import { correctableUntil, isWaiting, optionLetter, recommendedOption } from "@/lib/daemon/pending";
import { dateTimeShort } from "@/lib/format";

const OPTION = "border-line flex items-start gap-2 rounded-md border p-2 text-sm has-[[data-checked]]:border-primary has-[[data-checked]]:ring-1 has-[[data-checked]]:ring-primary";
/** O valor do rádio de «Outra» e de «Pedir ajuste», que não são letras. */
const OTHER = "__other";
const ADJUST = "__adjust";

export function PendingDetail({ pending: p, onAnswered }: { pending: Pending; onAnswered?: (answered: Pending) => void }) {
  const { t } = useTranslation();
  const now = useNow(1000);
  const [correcting, setCorrecting] = useState(false);
  const until = correctableUntil(p, now);
  const form = isWaiting(p) || (correcting && until !== null);
  return (
    <section aria-label={t("pending.detail.label", { seq: p.seq })} className="flex flex-col gap-3 text-sm">
      <div className="flex flex-col gap-1">
        <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.detail.context")}</h3>
        <p className="whitespace-pre-wrap wrap-anywhere">{p.context}</p>
      </div>
      {p.attachments.length > 0 && <PendingImages pending={p} />}
      {p.warnings.length > 0 && isWaiting(p) && (
        <details className="text-muted-fg text-xs">
          <summary>{t("pending.detail.warnings")} ({p.warnings.length})</summary>
          <ul className="list-disc ps-5">{p.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </details>
      )}
      {p.answer && !correcting && <AnswerSummary pending={p} until={until} now={now} onCorrect={() => setCorrecting(true)} />}
      {p.cancelled && (
        <p className="text-muted-fg">
          {t(`pending.cancelled.${p.cancelled.by}`)}
          {p.cancelled.reason && <> · <span className="wrap-anywhere">{p.cancelled.reason}</span></>}
        </p>
      )}
      {form && (
        <AnswerForm pending={p} correct={correcting}
          onDone={(answered) => { setCorrecting(false); onAnswered?.(answered); }} />
      )}
    </section>
  );
}

/** A recomendação da IA: a opção por extenso, o motivo e o botão principal. Sem recomendação, não aparece. */
export function Recommendation({ pending: p, onFollow, hint }: { pending: Pending; onFollow: () => void; hint?: string }) {
  const { t } = useTranslation();
  const recommended = recommendedOption(p);
  if (p.kind === "question" && !recommended) return null;
  if (p.kind === "design" && !p.recommendation_reason) return null;
  return (
    <div className="border-primary/40 bg-primary/5 flex flex-col gap-2 rounded-md border p-3">
      <h3 className="text-primary text-xs font-semibold tracking-wide uppercase">{t("pending.detail.recommendation")}</h3>
      <p className="font-medium wrap-anywhere">
        {recommended && p.kind === "question"
          ? t("pending.detail.recommendsOption", { letter: recommended.letter, label: recommended.option.label })
          : t("pending.detail.recommendsApprove")}
      </p>
      <p className={cx("wrap-anywhere", !p.recommendation_reason && "text-muted-fg italic")}>
        {p.recommendation_reason ?? t("pending.detail.noReason")}
      </p>
      {recommended && (
        <div className="flex flex-wrap items-center gap-2">
          <Button className={PRIMARY} onClick={onFollow}>{t("pending.action.follow")}</Button>
          {hint && <span className="text-muted-fg text-xs">{hint}</span>}
        </div>
      )}
    </div>
  );
}

function AnswerForm({ pending: p, correct, onDone }: { pending: Pending; correct: boolean; onDone: (answered: Pending) => void }) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<string | null>(null);
  const [other, setOther] = useState("");
  const [comment, setComment] = useState("");
  const [confirm, setConfirm] = useState<AnswerDraft | null>(null);
  const recommended = recommendedOption(p);
  const draft = draftOf(choice, other, comment);
  const groupLabel = t("pending.detail.options");
  return (
    <div className="flex flex-col gap-3">
      {!correct && <Recommendation pending={p} onFollow={() => recommended && setConfirm({ form: "option", option: recommended.letter, text: null })} />}
      {p.kind === "question" && !recommended && (
        <span className="text-muted-fg w-fit rounded-pill border-line border px-2 py-0.5 text-xs">{t("pending.detail.noRecommendation")}</span>
      )}
      <RadioGroup aria-label={groupLabel} value={choice} onValueChange={(v) => typeof v === "string" && setChoice(v)} className="flex flex-col gap-2">
        {p.options.map((option, index) => {
          const letter = optionLetter(index);
          const label = `${letter} · ${option.label}`;
          return (
            <label key={letter} className={OPTION}>
              <Radio value={letter} aria-label={label} className="mt-0.5"><RadioIndicator /></Radio>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium wrap-anywhere">
                  {label}
                  {option.recommended && <span className="text-primary ms-2 text-xs font-normal">{t("pending.detail.recommendedTag")}</span>}
                </span>
                {option.detail && <span className="text-muted-fg text-xs whitespace-pre-wrap wrap-anywhere">{option.detail}</span>}
              </span>
            </label>
          );
        })}
        {p.allow_other && (
          <label className={OPTION}>
            <Radio value={OTHER} aria-label={t("pending.detail.other")} className="mt-0.5"><RadioIndicator /></Radio>
            <span className="font-medium">{t("pending.detail.other")}</span>
          </label>
        )}
        {p.kind === "design" && (
          <label className={OPTION}>
            <Radio value={ADJUST} aria-label={t("pending.detail.adjust")} className="mt-0.5"><RadioIndicator /></Radio>
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">{t("pending.detail.adjust")}</span>
              <span className="text-muted-fg text-xs">{t("pending.detail.adjustHint")}</span>
            </span>
          </label>
        )}
      </RadioGroup>
      {choice === OTHER && (
        <Field>
          <FieldLabel>{t("pending.detail.other")}</FieldLabel>
          <Textarea rows={3} value={other} onValueChange={setOther} placeholder={t("pending.detail.otherPlaceholder")} />
        </Field>
      )}
      <Field>
        <FieldLabel>{t(choice === ADJUST ? "pending.detail.adjustText" : "pending.detail.comment")}</FieldLabel>
        <Textarea rows={2} value={comment} onValueChange={setComment} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button data-variant="solid" disabled={!draft} onClick={() => draft && setConfirm(draft)}>
          {t(correct ? "pending.action.correct" : "pending.action.send")}
        </Button>
        {!correct && <CancelPendingDialog pending={p} />}
      </div>
      {confirm && (
        <AnswerConfirmDialog pending={p} draft={confirm} correct={correct}
          onClose={() => setConfirm(null)} onDone={(answered) => { setConfirm(null); onDone(answered); }} />
      )}
    </div>
  );
}

/** O que o formulário vai gravar, ou `null` se ainda falta escolher (ou escrever). */
function draftOf(choice: string | null, other: string, comment: string): AnswerDraft | null {
  const note = comment.trim() || null;
  if (choice === OTHER) return other.trim() ? { form: "other", option: null, text: other.trim() } : null;
  if (choice === ADJUST) return note ? { form: "adjust", option: null, text: note } : null;
  return choice ? { form: "option", option: choice, text: note } : null;
}

function AnswerSummary({ pending: p, until, now, onCorrect }: { pending: Pending; until: number | null; now: number; onCorrect: () => void }) {
  const { t } = useTranslation();
  const answer = p.answer!;
  const recommended = recommendedOption(p);
  const label = answer.option ? p.options[answer.option.charCodeAt(0) - 65]?.label : null;
  const forms: Record<PendingAnswerForm, string> = {
    option: `${answer.option ?? ""} · ${label ?? ""}`,
    other: t("pending.answer.other"),
    adjust: t("pending.answer.adjust"),
  };
  return (
    <div className="border-line flex flex-col gap-1.5 rounded-md border p-3" aria-label={t("pending.answer.title")} role="group">
      <p className="font-medium wrap-anywhere">{forms[answer.form]}</p>
      {answer.text && <p className="whitespace-pre-wrap wrap-anywhere">{answer.text}</p>}
      <p className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
        <span>{t("pending.answer.when", { when: dateTimeShort(answer.at) })}</span>
        {p.followed_recommendation
          ? <span className="text-completed">{t("pending.answer.followed")}</span>
          : recommended && <span>{t("pending.answer.different", { letter: recommended.letter })}</span>}
        {p.read_at && <span>{t("pending.answer.read")}</span>}
      </p>
      {p.answer_history.length > 0 && (
        <p className="text-muted-fg text-xs">{t("pending.answer.history", { count: p.answer_history.length })}</p>
      )}
      {p.delivery && (
        <p className={cx("text-xs", p.delivery.outcome === "failed" ? "text-failed" : "text-muted-fg")}>
          {t(`pending.delivery.${p.delivery.outcome}`, { reason: p.delivery.reason ?? "" })}
        </p>
      )}
      {until !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={onCorrect}>{t("pending.action.correct")}</Button>
          <span className="text-muted-fg text-xs">{t("pending.answer.correctFor", { seconds: Math.ceil((until - now) / 1000) })}</span>
        </div>
      )}
    </div>
  );
}

export function PendingImages({ pending: p }: { pending: Pending }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.detail.images")}</h3>
      <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(12rem,1fr))]">
        {p.attachments.map((a, n) => (
          <li key={a.sha256 + n} className="border-line flex flex-col gap-1 rounded-md border p-2">
            <PendingImage id={p.id} n={n} alt={a.caption ?? t("pending.detail.imageAlt", { n: n + 1 })} />
            {a.caption && <span className="text-xs wrap-anywhere">{a.caption}</span>}
            <span className="text-muted-fg text-xs wrap-anywhere">{a.source}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PendingImage({ id, n, alt }: { id: string; n: number; alt: string }) {
  const { t } = useTranslation();
  const image = useQuery({
    queryKey: ["pending-image", id, n],
    queryFn: () => api.pendingAttachmentBlob(id, n),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const src = useObjectUrl(image.data);
  if (image.isError) return <span className="text-muted-fg text-xs">{t("pending.detail.imageMissing")}</span>;
  return src ? <img src={src} alt={alt} className="bg-muted max-h-60 w-full rounded object-contain" /> : <span className="bg-muted h-24 rounded" />;
}
