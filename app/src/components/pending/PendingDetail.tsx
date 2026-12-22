// O detalhe de uma pendência: o contexto primeiro, depois a recomendação com o motivo e o botão principal, depois as
// opções com o efeito de cada uma, «Outra» em texto livre e o comentário. Respondida, mostra a resposta, se seguiu a
// recomendação, como chegou à tarefa e «Corrigir» nos 2 minutos. Todo texto do agent sai como texto puro.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Textarea } from "@ui-sdk/react/textarea";
import { api, type Pending, type PendingAnswer } from "@/api";
import { AskedBy } from "@/components/pending/PendingScreen";
import { AttachButton, AttachmentStrip, useAttachmentDraft } from "@/components/ComposerParts";
import { validateRootSearch } from "@/router-search";
import { useProjects } from "@/lib/daemon";
import { PRIMARY } from "@/components/bots/BotsArea";
import { AnswerConfirmDialog, CancelPendingDialog, type AnswerDraft } from "@/components/pending/PendingDialogs";
import { useNow } from "@/hooks/use-now";
import { useObjectUrl } from "@/lib/attachments";
import { cx } from "@/lib/cx";
import { correctableUntil, isWaiting, optionLetter, recommendedOption } from "@/lib/daemon/pending";
import { age, dateTimeShort } from "@/lib/format";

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
    <section aria-label={t("pending.detail.label", { seq: p.seq })} className="grid gap-4 text-sm lg:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.detail.context")}</h3>
        <p className="whitespace-pre-wrap wrap-anywhere">{p.context}</p>
      </div>
      {p.replaces !== null && <RoundNote seq={p.replaces} />}
      {p.action && <SystemAction pending={p} />}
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
      </div>
      <RequestFacts pending={p} />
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
  // Imagens e arquivos (colar, arrastar ou o clipe) vão junto da resposta: para o agent ou para o passo refeito.
  const files = useAttachmentDraft((file) => api.uploadPendingAttachment(file), correct);
  const recommended = recommendedOption(p);
  const text = draftOf(choice, other, comment);
  const draft = text && (files.ready.length ? { ...text, attachments: files.ready.map((a) => a.name) } : text);
  const groupLabel = t("pending.detail.options");
  return (
    <div className="flex flex-col gap-3">
      {!correct && <Recommendation pending={p} hint={t("pending.detail.confirmFirst")}
        onFollow={() => recommended && setConfirm({ form: "option", option: recommended.letter, text: null })} />}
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
          <Textarea rows={3} value={other} onValueChange={setOther} onPaste={files.onPaste} placeholder={t("pending.detail.otherPlaceholder")} />
        </Field>
      )}
      <Field onDragOver={files.onDragOver} onDrop={files.onDrop}>
        <FieldLabel>{t(choice === ADJUST ? "pending.detail.adjustText" : "pending.detail.comment")}</FieldLabel>
        <Textarea rows={2} value={comment} onValueChange={setComment} onPaste={files.onPaste} />
      </Field>
      {!correct && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <AttachButton draft={files} className="h-auto px-2 py-1 text-xs">{t("pending.detail.attach")}</AttachButton>
            <span className="text-muted-fg text-xs">{t("pending.detail.attachHint")}</span>
          </div>
          <AttachmentStrip draft={files} />
          {files.error && <p role="alert" className="text-failed text-sm">{files.error}</p>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button data-variant="solid" disabled={!draft || files.uploading} onClick={() => draft && setConfirm(draft)}>
          {t(correct ? "pending.action.correct" : "pending.action.send")}
        </Button>
        {!draft && <span className="text-muted-fg text-xs">{t(choice === ADJUST ? "pending.detail.adjustHint" : "pending.detail.sendHint")}</span>}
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
  return (
    <div className="border-line flex flex-col gap-1.5 rounded-md border p-3" aria-label={t("pending.answer.title")} role="group">
      <p className="font-medium wrap-anywhere">{answerText(p, answer, t)}</p>
      {answer.text && <p className="whitespace-pre-wrap wrap-anywhere">{answer.text}</p>}
      <p className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
        <span>{t("pending.answer.when", { when: dateTimeShort(answer.at) })}</span>
        {p.followed_recommendation
          ? <span className="text-completed">{t("pending.answer.followed")}</span>
          : recommended && <span>{t("pending.answer.different", { letter: recommended.letter })}</span>}
        {p.read_at && <span>{t("pending.answer.read")}</span>}
      </p>
      {p.answer_history.length > 0 && (
        <details className="text-muted-fg text-xs">
          <summary>{t("pending.answer.history", { count: p.answer_history.length })}</summary>
          <ol aria-label={t("pending.answer.historyList")} className="mt-1 flex flex-col gap-0.5 ps-4">
            {p.answer_history.map((old) => (
              <li key={old.at} className="wrap-anywhere">
                <span className="tabular-nums">{dateTimeShort(old.at)}</span> · {answerText(p, old, t)}
                {old.text && old.form === "option" && <> · «{old.text}»</>}
              </li>
            ))}
          </ol>
        </details>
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
  const [viewing, setViewing] = useState<number | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.detail.images")}</h3>
      <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(12rem,1fr))]">
        {p.attachments.map((a, n) => (
          <li key={a.sha256 + n} className="border-line flex flex-col gap-1 rounded-md border p-2">
            <button type="button" aria-label={t("pending.images.open", { n: n + 1, total: p.attachments.length })}
              onClick={() => setViewing(n)} className="cursor-zoom-in rounded">
              <PendingImage id={p.id} n={n} alt={a.caption ?? t("pending.detail.imageAlt", { n: n + 1 })} />
            </button>
            {a.caption && <span className="text-xs wrap-anywhere">{a.caption}</span>}
            <span className="text-muted-fg text-xs wrap-anywhere">{a.source}</span>
          </li>
        ))}
      </ul>
      {viewing !== null && <ImageViewer pending={p} n={viewing} onMove={setViewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

/** A imagem ampliada, com anterior e próxima (botões e setas do teclado dentro do diálogo). */
function ImageViewer({ pending: p, n, onMove, onClose }: { pending: Pending; n: number; onMove: (n: number) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const total = p.attachments.length;
  const a = p.attachments[n]!;
  const go = (delta: number) => onMove((n + delta + total) % total);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-lg"
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
          if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
        }}>
        <DialogTitle className="wrap-anywhere">#{p.seq} · {p.title}</DialogTitle>
        <DialogDescription>{t("pending.images.position", { n: n + 1, total })}{a.caption ? ` · ${a.caption}` : ""}</DialogDescription>
        <PendingImage key={n} id={p.id} n={n} alt={a.caption ?? t("pending.detail.imageAlt", { n: n + 1 })} large />
        <p className="text-muted-fg text-xs wrap-anywhere">{t("pending.images.origin", { source: a.source })}</p>
        <p className="text-muted-fg text-xs">{t("pending.images.copyNote")}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-fg text-xs">{t("pending.images.keys")}</span>
          <div className="flex gap-2">
            <Button disabled={total < 2} onClick={() => go(-1)} aria-label={t("pending.images.previous")}><ChevronLeftIcon aria-hidden /></Button>
            <Button disabled={total < 2} onClick={() => go(1)} aria-label={t("pending.images.next")}><ChevronRightIcon aria-hidden /></Button>
            <DialogClose>{t("pending.images.close")}</DialogClose>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PendingImage({ id, n, alt, large = false }: { id: string; n: number; alt: string; large?: boolean }) {
  const { t } = useTranslation();
  const image = useQuery({
    queryKey: ["pending-image", id, n],
    queryFn: () => api.pendingAttachmentBlob(id, n),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const src = useObjectUrl(image.data);
  if (image.isError) return <span className="text-muted-fg text-xs">{t("pending.detail.imageMissing")}</span>;
  return src
    ? <img src={src} alt={alt} className={cx("bg-muted w-full rounded object-contain", large ? "max-h-[70vh]" : "max-h-60")} />
    : <span className={cx("bg-muted block rounded", large ? "h-64" : "h-24")} />;
}

/** A resposta numa frase: «B · Postgres», «Outra (texto livre)» ou «Ajuste pedido». */
function answerText(p: Pending, answer: PendingAnswer, t: TFunction) {
  if (answer.form === "other") return t("pending.answer.other");
  if (answer.form === "adjust") return t("pending.answer.adjust");
  const label = answer.option ? p.options[answer.option.charCodeAt(0) - 65]?.label ?? "" : "";
  return `${answer.option ?? ""} · ${label}`;
}

/** «Rodada»: esta decisão substitui outra, já fechada, que se abre pelo número. */
function RoundNote({ seq }: { seq: number }) {
  const { t } = useTranslation();
  return (
    <p className="border-line rounded-md border p-2 text-xs">
      <span className="font-semibold">{t("pending.detail.round")}</span> {t("pending.detail.roundText", { seq })}{" "}
      <Link to="/decisions" search={(s) => ({ ...validateRootSearch(s), open: seq })}>{t("pending.detail.roundSee", { seq })}</Link>
    </p>
  );
}

/** A ação do sistema presa à decisão (importar um app no Dify): o que a resposta dispara e, depois, o resultado. */
function SystemAction({ pending: p }: { pending: Pending }) {
  const { t } = useTranslation();
  const action = p.action!;
  const known = action.kind === "dify_import";
  return (
    <div role="note" className="border-line bg-muted/40 flex flex-col gap-1 rounded-md border p-3">
      <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.systemAction.title")}</h3>
      <p>{known ? t("pending.systemAction.difyImport", { letter: action.on }) : t("pending.systemAction.other", { letter: action.on })}</p>
      <p className="text-muted-fg text-xs">{t("pending.systemAction.others")}</p>
      {action.result && (
        <p className={cx("text-xs wrap-anywhere", action.result.done ? "text-completed" : "text-failed")}>
          {t(action.result.done ? "pending.systemAction.done" : "pending.systemAction.failed", { text: action.result.text, when: dateTimeShort(action.result.at) })}
        </p>
      )}
    </div>
  );
}

/** A coluna «Pedido»: quem pediu, o projeto, quando, o prazo e a série. */
function RequestFacts({ pending: p }: { pending: Pending }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const project = useProjects().data?.find((x) => x.id === p.project_id);
  return (
    <aside aria-label={t("pending.detail.request")} className="flex flex-col gap-1">
      <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.detail.request")}</h3>
      <dl className="grid grid-cols-[fit-content(8rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-fg">{t("pending.detail.askedBy")}</dt>
        <dd className="min-w-0"><AskedBy pending={p} prefix={false} /></dd>
        <dt className="text-muted-fg">{t("pending.detail.project")}</dt>
        <dd className="wrap-anywhere">{project?.name ?? t("pending.filter.project.none")}</dd>
        <dt className="text-muted-fg">{t("pending.detail.created")}</dt>
        <dd>{t("pending.detail.ago", { age: age(p.created_at, now) })}</dd>
        {p.due_at && (
          <>
            <dt className="text-muted-fg">{t("pending.detail.due")}</dt>
            <dd className={cx(p.state === "expired" && "text-failed")}>{dateTimeShort(p.due_at)}</dd>
          </>
        )}
        {p.group && (
          <>
            <dt className="text-muted-fg">{t("pending.detail.series")}</dt>
            <dd className="wrap-anywhere">{p.group.title}</dd>
          </>
        )}
      </dl>
      <p className="text-muted-fg mt-1 text-xs">{t("pending.detail.textNote")}</p>
    </aside>
  );
}
