// O cartão de uma série na lista de Decisões: duas ou mais decisões do mesmo grupo à vista viram um cartão só, com
// o título da série, os números, quantas perguntas e desenhos, a barra do que já foi respondido (a série inteira, lida
// do daemon) e o que falta, cada uma com a recomendação. «Responder em sequência» abre a série na primeira que falta;
// «Seguir as recomendações do grupo» passa pelo resumo com o que entra e o que fica de fora.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { ArrowRightIcon, LayersIcon, SparklesIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import type { Pending } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { FollowAllDialog } from "@/components/pending/PendingDialogs";
import { AskedBy, KindIcon, recommendationSummary } from "@/components/pending/PendingScreen";
import { loadSkipped, nextToAnswer } from "@/components/pending/PendingSeries";
import { validateRootSearch } from "@/router-search";
import { useNow } from "@/hooks/use-now";
import { cx } from "@/lib/cx";
import { isWaiting, recommendedOption, usePendingSeries } from "@/lib/daemon/pending";
import { age } from "@/lib/format";
import { followPlan } from "@/lib/pending-list";

export function PendingGroupCard({ groupKey, title, items }: { groupKey: string; title: string; items: Pending[] }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const series = usePendingSeries(groupKey);
  const [following, setFollowing] = useState(false);
  // A série inteira (todas, em todos os estados) quando chegar; antes, o que a lista mostrou.
  const full = series.data && series.data.length > 0 ? series.data : items;
  const skipped = loadSkipped(groupKey);
  const live = full.filter((p) => p.state !== "cancelled");
  const answered = live.filter((p) => p.state === "answered").length;
  const left = live.filter(isWaiting).length;
  const questions = items.filter((p) => p.kind === "question").length;
  const designs = items.length - questions;
  const withRecommendation = items.filter((p) => isWaiting(p) && recommendedOption(p) !== null).length;
  const seqs = items.map((p) => p.seq);
  const oldest = items.reduce((a, b) => (Date.parse(a.created_at) <= Date.parse(b.created_at) ? a : b));
  const start = nextToAnswer(full, skipped);
  const plan = followPlan(items, skipped);
  const label = t("pending.groupCard.label", { title });
  return (
    <li aria-label={label} className="flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <LayersIcon aria-hidden className="text-muted-fg mt-0.5 size-4 shrink-0" />
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
              <span className="wrap-anywhere">{title}</span>
              <span className="border-line text-muted-fg rounded-pill border px-2 text-xs font-normal">
                {t("pending.groupCard.series", { count: full.length })}
              </span>
            </p>
            <p className="text-muted-fg flex flex-wrap items-center gap-x-2 text-xs">
              <AskedBy pending={oldest} />
              <span aria-hidden>·</span>
              <span>{t("pending.age", { age: age(oldest.created_at, now) })}</span>
              <span aria-hidden>·</span>
              <span className="tabular-nums">{t("pending.groupCard.range", { first: Math.min(...seqs), last: Math.max(...seqs) })}</span>
              <span aria-hidden>·</span>
              <span>{t("pending.groupCard.kinds", { questions: t("pending.groupCard.questions", { count: questions }), designs: t("pending.groupCard.designs", { count: designs }) })}</span>
              {withRecommendation > 0 && (
                <><span aria-hidden>·</span><span className="text-primary">{t("pending.groupCard.withRecommendation", { count: withRecommendation })}</span></>
              )}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {left > 0 && (
            <Button className={PRIMARY} render={<Link to="/decisions/series/$key" params={{ key: groupKey }} search={(s) => validateRootSearch(s)} />}>
              <ArrowRightIcon aria-hidden className="size-4" /> {t("pending.groupCard.answerSeries")}
            </Button>
          )}
          {plan.items.length > 0 && (
            <Button onClick={() => setFollowing(true)}>
              <SparklesIcon aria-hidden className="size-4" /> {t("pending.groupCard.follow", { count: plan.items.length })}
            </Button>
          )}
        </div>
      </div>
      {live.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="bg-muted flex h-1.5 gap-0.5 overflow-hidden rounded-pill" aria-hidden>
            {live.map((p) => (
              <span key={p.id} className={cx("flex-1", p.state === "answered" ? "bg-completed" : skipped.includes(p.seq) ? "bg-waiting/40" : "bg-line")} />
            ))}
          </div>
          <p className="text-muted-fg text-xs">{t("pending.groupCard.progress", { answered, total: live.length, left })}</p>
        </div>
      )}
      {start && isWaiting(start) && <p className="text-muted-fg text-xs">{t("pending.groupCard.startsAt", { seq: start.seq })}</p>}
      {items.some(isWaiting) && (
        <section aria-label={t("pending.groupCard.missing")} className="flex flex-col gap-1">
          <h3 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.groupCard.missing")}</h3>
          <ul className="flex flex-col gap-1">
            {items.filter(isWaiting).map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                <KindIcon kind={p.kind} className="text-muted-fg" />
                <Link to="/decisions/series/$key" params={{ key: groupKey }} search={(s) => ({ ...validateRootSearch(s), n: p.seq })}
                  className="min-w-0 wrap-anywhere">
                  <span className="text-muted-fg tabular-nums">#{p.seq}</span> {p.title}
                </Link>
                {p.state === "expired" && <span className="text-failed text-xs font-medium">{t("pending.expired")}</span>}
                {skipped.includes(p.seq) && <span className="text-muted-fg text-xs">{t("pending.series.state.skipped")}</span>}
                <span className={cx("text-xs", recommendedOption(p) ? "text-primary" : "text-muted-fg")}>{recommendationSummary(p, t)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {following && <FollowAllDialog pending={items} skipped={skipped} groupTitle={title} onClose={() => setFollowing(false)} />}
    </li>
  );
}
