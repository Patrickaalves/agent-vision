// `#/decisions`: as decisões que as tarefas pediram à pessoa. Vencidas primeiro, depois as abertas da mais antiga
// para a mais nova (a esquecida sobe). Cada linha diz quantas opções e qual a recomendada, com «Seguir a
// recomendação» e «Responder»; o detalhe abre na própria linha. Responder é sempre um clique da pessoa, confirmado.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ImageIcon, MessageCircleQuestionIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import type { Pending } from "@/api";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { PendingDetail } from "@/components/pending/PendingDetail";
import { AnswerConfirmDialog, FollowAllDialog, type AnswerDraft } from "@/components/pending/PendingDialogs";
import { Link } from "@tanstack/react-router";
import { validateRootSearch } from "@/router-search";
import { useNow } from "@/hooks/use-now";
import { cx } from "@/lib/cx";
import { canFollow, isWaiting, recommendedOption, usePendingList } from "@/lib/daemon/pending";
import { age } from "@/lib/format";

export const KIND_FILTERS = ["all", "question", "design"] as const;
export const STATE_FILTERS = ["open", "answered", "cancelled"] as const;
export type KindFilter = (typeof KIND_FILTERS)[number];
export type StateFilter = (typeof STATE_FILTERS)[number];

/** As pendências que o filtro mostra; «Abertas» inclui as vencidas. A ordem é a do daemon. */
export function filterPending(list: readonly Pending[], kind: KindFilter, state: StateFilter) {
  return list.filter((p) => (kind === "all" || p.kind === kind) && (state === "open" ? isWaiting(p) : p.state === state));
}

export function PendingScreen() {
  const { t } = useTranslation();
  const list = usePendingList();
  const [kind, setKind] = useState<KindFilter>("all");
  const [state, setState] = useState<StateFilter>("open");
  const [following, setFollowing] = useState(false);
  const shown = filterPending(list.data ?? [], kind, state);
  // Conta só as perguntas com recomendação; desenhos nunca entram.
  const followable = (list.data ?? []).filter(canFollow);
  const actions: ReactNode = followable.length > 0 && kind !== "design" ? (
    <Button className={PRIMARY} onClick={() => setFollowing(true)}>{t("pending.followAll.button", { count: followable.length })}</Button>
  ) : null;
  return (
    <AreaPage title={t("pending.screen.title")} subtitle={t("pending.screen.subtitle")} actions={actions}>
      {following && <FollowAllDialog pending={list.data ?? []} onClose={() => setFollowing(false)} />}
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl aria-label={t("pending.filter.kind")} value={kind}
          onValueChange={(v) => { const next = KIND_FILTERS.find((k) => k === v); if (next) setKind(next); }}>
          <SegmentedControlIndicator />
          {KIND_FILTERS.map((k) => <SegmentedControlItem key={k} value={k}>{t(`pending.filter.kind.${k}`)}</SegmentedControlItem>)}
        </SegmentedControl>
        <SegmentedControl aria-label={t("pending.filter.state")} value={state}
          onValueChange={(v) => { const next = STATE_FILTERS.find((s) => s === v); if (next) setState(next); }}>
          <SegmentedControlIndicator />
          {STATE_FILTERS.map((s) => <SegmentedControlItem key={s} value={s}>{t(`pending.filter.state.${s}`)}</SegmentedControlItem>)}
        </SegmentedControl>
      </div>
      {list.isError ? (
        <p role="alert" className="text-failed text-sm">{list.error.message}</p>
      ) : list.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("pending.loading")}</p>
      ) : shown.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(state === "open" && kind === "all" ? "pending.empty" : "pending.emptyFiltered")}</p>
      ) : (
        <ul aria-label={t("pending.screen.title")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
          {shown.map((p) => <PendingRow key={p.id} pending={p} />)}
        </ul>
      )}
    </AreaPage>
  );
}

/** «3 opções · recomenda B», «3 opções · sem recomendação» ou, no desenho, «Recomendo aprovar». */
export function recommendationSummary(p: Pending, t: TFunction) {
  if (p.kind === "design") return p.recommendation_reason ? t("pending.detail.recommendsApprove") : t("pending.detail.noRecommendation");
  if (p.options.length === 0) return t("pending.summary.freeText");
  const recommended = recommendedOption(p);
  return recommended
    ? t("pending.summary.recommends", { count: p.options.length, letter: recommended.letter })
    : t("pending.summary.noRecommendation", { count: p.options.length });
}

export function KindIcon({ kind, className }: { kind: Pending["kind"]; className?: string }) {
  const Icon = kind === "design" ? ImageIcon : MessageCircleQuestionIcon;
  return <Icon aria-hidden className={cx("size-4 shrink-0", className)} />;
}

function PendingRow({ pending: p }: { pending: Pending }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<AnswerDraft | null>(null);
  const recommended = recommendedOption(p);
  const title = `#${p.seq} ${p.title}`;
  return (
    <li aria-label={title} className="flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <KindIcon kind={p.kind} className={cx("mt-0.5", p.state === "expired" ? "text-failed" : "text-muted-fg")} />
          <div className="min-w-0">
            <p className="text-sm font-medium wrap-anywhere">
              <span className="text-muted-fg tabular-nums">#{p.seq}</span> {p.title}
            </p>
            <p className="text-muted-fg flex flex-wrap items-center gap-x-2 text-xs">
              <span>{t(`pending.kind.${p.kind}`)}</span>
              <span aria-hidden>·</span>
              <span>{t("pending.age", { age: age(p.created_at, now) })}</span>
              {isWaiting(p) && <><span aria-hidden>·</span><span>{recommendationSummary(p, t)}</span></>}
              {p.state === "expired" && <span className="text-failed font-medium">{t("pending.expired")}</span>}
              {p.group && (
                <>
                  <span aria-hidden>·</span>
                  <Link to="/decisions/series/$key" params={{ key: p.group.key }} search={(s) => validateRootSearch(s)}>
                    {t("pending.group", { title: p.group.title })}
                  </Link>
                </>
              )}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {canFollow(p) && recommended && (
            <Button className={PRIMARY} onClick={() => setConfirm({ form: "option", option: recommended.letter, text: null })}>
              {t("pending.action.follow")}
            </Button>
          )}
          <Button aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {t(open ? "pending.action.hide" : isWaiting(p) ? "pending.action.answer" : "pending.action.view")}
          </Button>
        </div>
      </div>
      {open && <PendingDetail pending={p} />}
      {confirm && <AnswerConfirmDialog pending={p} draft={confirm} onClose={() => setConfirm(null)} />}
    </li>
  );
}
