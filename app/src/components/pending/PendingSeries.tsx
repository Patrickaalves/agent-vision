// `#/decisions/series/$key`: as decisões de um grupo, uma por vez («Pergunta 3 de 8»). Cada uma continua
// independente: responder uma não muda as outras. O botão principal diz o que grava e para onde vai («Enviar B e ir
// para a #50»): é ele a confirmação, sem diálogo por pergunta. «Pular por agora» é só navegação, guardada neste
// navegador; a pendência continua aberta e a tarefa não fica sabendo. Voltar abre na primeira que falta e não foi pulada.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Textarea } from "@ui-sdk/react/textarea";
import type { Pending, PendingAnswerInput } from "@/api";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { PendingDetail, PendingImages, Recommendation } from "@/components/pending/PendingDetail";
import { KindIcon } from "@/components/pending/PendingScreen";
import { validateRootSearch } from "@/router-search";
import { cx } from "@/lib/cx";
import { isWaiting, optionLetter, recommendedOption, useAnswerPending, usePendingSeries } from "@/lib/daemon/pending";

const OPTION = "border-line flex items-start gap-2 rounded-md border p-2 text-sm has-[[data-checked]]:border-primary has-[[data-checked]]:ring-1 has-[[data-checked]]:ring-primary";
const OTHER = "__other";
const ADJUST = "__adjust";

/** Onde as puladas de cada série ficam neste navegador. */
const skippedKey = (key: string) => `av.pending.skipped.${key}`;

export function loadSkipped(key: string): number[] {
  try {
    const raw = JSON.parse(localStorage.getItem(skippedKey(key)) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((n): n is number => typeof n === "number") : [];
  } catch {
    return [];
  }
}

function saveSkipped(key: string, skipped: readonly number[]) {
  try {
    localStorage.setItem(skippedKey(key), JSON.stringify(skipped));
  } catch {
    // Sem armazenamento: pular vale só enquanto a tela está aberta.
  }
}

/** A primeira que ainda espera, na ordem do agent, sem as puladas; a partir de `after` quando dado. */
export function nextToAnswer(series: readonly Pending[], skipped: readonly number[], after?: number): Pending | null {
  const start = after === undefined ? 0 : series.findIndex((p) => p.seq === after) + 1;
  const waiting = (p: Pending) => isWaiting(p) && !skipped.includes(p.seq);
  return series.slice(start).find(waiting) ?? series.slice(0, start).find(waiting) ?? null;
}

export function PendingSeries({ seriesKey, current, onOpen }: {
  seriesKey: string;
  /** O número aberto; `undefined` abre na primeira que falta, `null` no resumo. */
  current: number | null | undefined;
  onOpen: (seq: number | null) => void;
}) {
  const { t } = useTranslation();
  const series = usePendingSeries(seriesKey);
  const [skipped, setSkipped] = useState(() => loadSkipped(seriesKey));
  const list = series.data ?? [];
  const title = list[0]?.group?.title ?? seriesKey;
  const shown = current === null ? null
    : current === undefined ? nextToAnswer(list, skipped)
      : list.find((p) => p.seq === current) ?? null;
  const index = shown ? list.indexOf(shown) : -1;
  const skip = (seq: number) => {
    const next = [...skipped.filter((n) => n !== seq), seq];
    setSkipped(next);
    saveSkipped(seriesKey, next);
    onOpen(nextToAnswer(list, next, seq)?.seq ?? null);
  };
  const unskip = (seq: number) => {
    const next = skipped.filter((n) => n !== seq);
    setSkipped(next);
    saveSkipped(seriesKey, next);
  };
  return (
    <AreaPage
      title={title}
      subtitle={t("pending.series.subtitle")}
      nav={(
        <Link to="/decisions" search={(s) => validateRootSearch(s)} className="text-muted-fg flex w-fit items-center gap-1 text-sm no-underline hover:underline">
          <ArrowLeftIcon aria-hidden className="size-4" /> {t("pending.series.back")}
        </Link>
      )}
    >
      {series.isError ? (
        <p role="alert" className="text-failed text-sm">{series.error.message}</p>
      ) : series.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("pending.loading")}</p>
      ) : list.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("pending.series.empty")}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
          <SeriesSide list={list} skipped={skipped} shown={shown} onOpen={onOpen} />
          {shown ? (
            <section aria-label={t("pending.series.position", { n: index + 1, total: list.length })} className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <p className="text-muted-fg text-xs font-semibold tracking-wide uppercase">
                  {t("pending.series.position", { n: index + 1, total: list.length })}
                </p>
                <div className="bg-muted flex h-1.5 gap-0.5 overflow-hidden rounded-pill" aria-hidden>
                  {list.map((p) => (
                    <span key={p.id} className={cx("flex-1", p.state === "answered" ? "bg-completed" : p === shown ? "bg-primary" : skipped.includes(p.seq) ? "bg-waiting/40" : "bg-line")} />
                  ))}
                </div>
                <h2 className="text-base font-semibold wrap-anywhere"><span className="text-muted-fg tabular-nums">#{shown.seq}</span> {shown.title}</h2>
              </div>
              {isWaiting(shown) ? (
                <SeriesCard key={shown.id} pending={shown} next={nextToAnswer(list, skipped, shown.seq)} onAnswered={() => {
                  // A própria respondida não conta mais como espera: a próxima vem da lista sem ela.
                  const rest = list.map((p) => (p.id === shown.id ? { ...p, state: "answered" as const } : p));
                  onOpen(nextToAnswer(rest, skipped, shown.seq)?.seq ?? null);
                }} />
              ) : (
                <PendingDetail pending={shown} />
              )}
              <div className="border-line flex flex-wrap items-center gap-2 border-t pt-3">
                <Button disabled={index <= 0} onClick={() => onOpen(list[index - 1]!.seq)}>
                  <ChevronLeftIcon aria-hidden /> {t("pending.series.previous")}
                </Button>
                <Button onClick={() => onOpen(index + 1 < list.length ? list[index + 1]!.seq : null)}>
                  {t("pending.series.next")} <ChevronRightIcon aria-hidden />
                </Button>
                {isWaiting(shown) && (skipped.includes(shown.seq)
                  ? <Button data-variant="ghost" onClick={() => unskip(shown.seq)}>{t("pending.series.unskip")}</Button>
                  : <Button data-variant="ghost" onClick={() => skip(shown.seq)}>{t("pending.series.skip")}</Button>)}
              </div>
            </section>
          ) : (
            <SeriesSummary list={list} skipped={skipped} onOpen={onOpen} />
          )}
        </div>
      )}
    </AreaPage>
  );
}

/** O estado de cada uma na lista lateral. */
function stateLabel(p: Pending, skipped: readonly number[]) {
  if (p.state === "answered") return p.answer?.form === "adjust" ? "adjust" : "answered";
  if (p.state === "cancelled") return "cancelled";
  return skipped.includes(p.seq) ? "skipped" : "open";
}

function SeriesSide({ list, skipped, shown, onOpen }: {
  list: readonly Pending[];
  skipped: readonly number[];
  shown: Pending | null;
  onOpen: (seq: number | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t("pending.series.list", { count: list.length })} className="flex flex-col gap-1">
      <p className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.series.list", { count: list.length })}</p>
      <ol className="flex flex-col gap-1">
        {list.map((p) => (
          <li key={p.id}>
            <button type="button" aria-current={p === shown ? "step" : undefined} onClick={() => onOpen(p.seq)}
              className={cx("hover:bg-muted flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm", p === shown && "bg-muted")}>
              <KindIcon kind={p.kind} className="text-muted-fg mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block truncate"><span className="text-muted-fg tabular-nums">#{p.seq}</span> {p.title}</span>
                <span className="text-muted-fg text-xs">{t(`pending.series.state.${stateLabel(p, skipped)}`)}</span>
              </span>
            </button>
          </li>
        ))}
        <li>
          <button type="button" aria-current={shown === null ? "step" : undefined} onClick={() => onOpen(null)}
            className={cx("hover:bg-muted w-full rounded-md px-2 py-1.5 text-start text-sm", shown === null && "bg-muted")}>
            {t("pending.series.summary")}
          </button>
        </li>
      </ol>
    </nav>
  );
}

/** A pergunta aberta na série: o contexto, a recomendação e as opções, com o botão que diz o que grava. */
function SeriesCard({ pending: p, next, onAnswered }: { pending: Pending; next: Pending | null; onAnswered: () => void }) {
  const { t } = useTranslation();
  const answer = useAnswerPending();
  const [choice, setChoice] = useState<string | null>(null);
  const [other, setOther] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const recommended = recommendedOption(p);
  const nextSeq = next && next.seq !== p.seq ? next.seq : null;
  const where = nextSeq ? t("pending.series.goTo", { seq: nextSeq }) : t("pending.series.goSummary");
  const note = comment.trim() || null;
  const input: PendingAnswerInput | null = choice === OTHER ? (other.trim() ? { form: "other", option: null, text: other.trim() } : null)
    : choice === ADJUST ? (note ? { form: "adjust", option: null, text: note } : null)
      : choice ? { form: "option", option: choice, text: note } : null;
  const send = (value: PendingAnswerInput) => {
    setError(null);
    answer.mutate({ id: p.id, input: value }, {
      onSuccess: onAnswered,
      onError: (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
    });
  };
  const sendLabel = !input ? t("pending.action.send")
    : input.form === "option" ? t("pending.series.sendOption", { letter: input.option, where })
      : input.form === "adjust" ? t("pending.series.sendAdjust", { where })
        : t("pending.series.sendOther", { where });
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="whitespace-pre-wrap wrap-anywhere">{p.context}</p>
      {p.attachments.length > 0 && <PendingImages pending={p} />}
      <Recommendation pending={p} hint={recommended ? t("pending.series.followHint", { letter: recommended.letter, where }) : undefined}
        onFollow={() => recommended && send({ form: "option", option: recommended.letter, text: null })} />
      <RadioGroup aria-label={t("pending.detail.options")} value={choice} onValueChange={(v) => typeof v === "string" && setChoice(v)} className="flex flex-col gap-2">
        {p.options.map((option, index) => {
          const label = `${optionLetter(index)} · ${option.label}`;
          return (
            <label key={label} className={OPTION}>
              <Radio value={optionLetter(index)} aria-label={label} className="mt-0.5"><RadioIndicator /></Radio>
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
            <span className="font-medium">{t("pending.detail.adjust")}</span>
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
      {error && <p role="alert" className="text-failed wrap-anywhere">{error}</p>}
      <div>
        <Button className={PRIMARY} disabled={!input || answer.isPending} onClick={() => input && send(input)}>{sendLabel}</Button>
      </div>
    </div>
  );
}

/** O fim da série: quantas respondidas, puladas e abertas, e a resposta de cada uma. */
function SeriesSummary({ list, skipped, onOpen }: { list: readonly Pending[]; skipped: readonly number[]; onOpen: (seq: number) => void }) {
  const { t } = useTranslation();
  const states = list.map((p) => stateLabel(p, skipped));
  const tally = (state: string) => states.filter((s) => s === state).length;
  const pick = (p: Pending) => (p.answer?.option ? `${p.answer.option} · ${p.options[p.answer.option.charCodeAt(0) - 65]?.label ?? ""}` : p.answer?.text ?? "");
  return (
    <section aria-label={t("pending.series.summary")} className="flex min-w-0 flex-col gap-3">
      <h2 className="text-base font-semibold">{t("pending.series.summary")}</h2>
      <p className="text-muted-fg flex flex-wrap gap-x-3 text-sm">
        <span>{t("pending.series.tally.answered", { count: tally("answered") + tally("adjust") })}</span>
        <span>{t("pending.series.tally.skipped", { count: tally("skipped") })}</span>
        <span>{t("pending.series.tally.open", { count: tally("open") })}</span>
      </p>
      <ul className="border-line divide-line flex flex-col divide-y rounded-lg border">
        {list.map((p, i) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm">
            <span className="min-w-0">
              <span className="text-muted-fg tabular-nums">#{p.seq}</span> {p.title}
              <span className="text-muted-fg block text-xs wrap-anywhere">
                {t(`pending.series.state.${states[i]}`)}{p.answer && ` · ${pick(p)}`}
                {p.answer && (p.followed_recommendation ? ` · ${t("pending.answer.followed")}` : "")}
              </span>
            </span>
            {isWaiting(p) && <Button onClick={() => onOpen(p.seq)}>{t("pending.action.answer")}</Button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
