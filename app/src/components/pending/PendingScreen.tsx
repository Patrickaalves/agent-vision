// `#/decisions`: as decisões que as tarefas pediram à pessoa. Vencidas primeiro, depois as abertas da mais antiga
// para a mais nova (a esquecida sobe). Cada linha diz quem pediu, quantas opções e qual a recomendada, com «Seguir a
// recomendação» e «Responder»; o detalhe abre na própria linha. Duas ou mais do mesmo grupo viram um cartão da série.
// Responder é sempre um clique da pessoa, confirmado. Os pedidos do assistente que esperam o clique (ADR 0039) ficam
// no topo, para uma caixa só do que precisa da pessoa.
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ImageIcon, MessageCircleQuestionIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Link } from "@tanstack/react-router";
import type { Pending } from "@/api";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { PendingDetail } from "@/components/pending/PendingDetail";
import { AnswerConfirmDialog, FollowAllDialog, type AnswerDraft } from "@/components/pending/PendingDialogs";
import { PendingGroupCard } from "@/components/pending/PendingGroupCard";
import { AssistantRequest } from "@/components/AssistantActions";
import { toast } from "@ui-sdk/react/toast";
import type { AssistantAction } from "@/api";
import { useAssistantOpenActions, useDecideAssistantAction } from "@/lib/assistant";
import { validateRootSearch } from "@/router-search";
import { useNow } from "@/hooks/use-now";
import { cx } from "@/lib/cx";
import { canFollow, isWaiting, recommendedOption, usePendingBySeq, usePendingList, useTaskNames } from "@/lib/daemon/pending";
import { useProjects } from "@/lib/daemon";
import { age } from "@/lib/format";
import {
  ALL, ANY_ORIGIN, KIND_FILTERS, NO_PROJECT, STATE_FILTERS, answerChoice, buildRows, filterPending, kindCounts, origins,
  type KindFilter, type OriginFilter, type StateFilter,
} from "@/lib/pending-list";

export { KIND_FILTERS, STATE_FILTERS, filterPending, type KindFilter, type StateFilter };

/** O estado em que uma pendência aparece na lista. */
const stateOf = (p: Pending): StateFilter => (isWaiting(p) ? "open" : p.state === "answered" ? "answered" : "cancelled");

export function PendingScreen({ open }: { open?: number }) {
  const { t } = useTranslation();
  const list = usePendingList();
  const [kind, setKind] = useState<KindFilter>("all");
  const [state, setState] = useState<StateFilter>("open");
  const [origin, setOrigin] = useState<OriginFilter>(ANY_ORIGIN);
  const [following, setFollowing] = useState(false);
  const all = list.data ?? [];
  // `?open=<n>`: abre a decisão no filtro em que ela está; fora da lista (antiga), aparece em destaque no topo.
  const target = open === undefined ? undefined : all.find((p) => p.seq === open);
  const extra = usePendingBySeq(open !== undefined && list.isSuccess && !target ? open : null);
  const targetState = target ? stateOf(target) : null;
  useEffect(() => {
    if (targetState) setState(targetState);
  }, [targetState]);
  const shown = filterPending(all, kind, state, origin);
  const counts = kindCounts(all, state, origin);
  const waiting = all.filter(isWaiting);
  const overdue = waiting.filter((p) => p.state === "expired").length;
  const filtered = kind !== "all" || origin !== ANY_ORIGIN;
  // Conta só as perguntas com recomendação; desenhos nunca entram.
  const followable = all.filter(canFollow);
  const actions: ReactNode = followable.length > 0 && kind !== "design" ? (
    <Button className={PRIMARY} onClick={() => setFollowing(true)}>{t("pending.followAll.button", { count: followable.length })}</Button>
  ) : null;
  return (
    <AreaPage title={t("pending.screen.title")} subtitle={t("pending.screen.subtitle")} actions={actions}>
      {following && <FollowAllDialog pending={all} onClose={() => setFollowing(false)} />}
      {state === "open" && <AssistantRequests />}
      {list.isSuccess && waiting.length > 0 && (
        <p className="text-sm font-medium">
          {t("pending.screen.waiting", { count: waiting.length })}
          {overdue > 0 && <> · <span className="text-failed">{t("pending.screen.overdue", { count: overdue })}</span></>}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl aria-label={t("pending.filter.kind")} value={kind}
          onValueChange={(v) => { const next = KIND_FILTERS.find((k) => k === v); if (next) setKind(next); }}>
          <SegmentedControlIndicator />
          {KIND_FILTERS.map((k) => (
            <SegmentedControlItem key={k} value={k}>
              {t(`pending.filter.kind.${k}`)}
              {list.isSuccess && counts[k] > 0 && <span aria-hidden className="text-muted-fg ms-1.5 tabular-nums">{counts[k]}</span>}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <SegmentedControl aria-label={t("pending.filter.state")} value={state}
          onValueChange={(v) => { const next = STATE_FILTERS.find((s) => s === v); if (next) setState(next); }}>
          <SegmentedControlIndicator />
          {STATE_FILTERS.map((s) => <SegmentedControlItem key={s} value={s}>{t(`pending.filter.state.${s}`)}</SegmentedControlItem>)}
        </SegmentedControl>
        <OriginFilters list={all} state={state} origin={origin} onChange={setOrigin} />
      </div>
      {open !== undefined && !target && extra.data && (
        <section aria-label={t("pending.screen.opened", { seq: open })} className="flex flex-col gap-1">
          <h2 className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("pending.screen.opened", { seq: open })}</h2>
          <ul className="border-primary/40 rounded-lg border"><PendingRow pending={extra.data} initiallyOpen /></ul>
        </section>
      )}
      {list.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-failed wrap-anywhere">{t("pending.error", { error: list.error.message })}</span>
          <Button onClick={() => void list.refetch()}>{t("pending.retry")}</Button>
        </div>
      ) : list.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("pending.loading")}</p>
      ) : shown.length === 0 ? (
        <div className="text-muted-fg flex flex-col gap-1 text-sm">
          <p>{t(state === "open" && !filtered ? "pending.empty" : "pending.emptyFiltered")}</p>
          {state === "open" && !filtered && <p className="text-xs">{t("pending.emptyHint")}</p>}
        </div>
      ) : (
        <>
          <ul aria-label={t("pending.screen.title")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
            {buildRows(shown).map((row) => row.kind === "single"
              ? <PendingRow key={row.pending.id} pending={row.pending} initiallyOpen={row.pending.seq === open} />
              : <PendingGroupCard key={`${row.items[0]!.project_id ?? ""}:${row.key}`} groupKey={row.key} title={row.title} items={row.items} />)}
          </ul>
          <p className="text-muted-fg text-xs">{t("pending.refreshNote")}</p>
        </>
      )}
    </AreaPage>
  );
}

/** Os filtros de origem: o projeto e a tarefa que pediu. Só aparecem quando há mais de um para escolher. */
function OriginFilters({ list, state, origin, onChange }: {
  list: readonly Pending[];
  state: StateFilter;
  origin: OriginFilter;
  onChange: (origin: OriginFilter) => void;
}) {
  const { t } = useTranslation();
  const projects = useProjects().data ?? [];
  const found = origins(list, state);
  const names = useTaskNames(found.tasks);
  const projectItems = [
    { value: ALL, label: t("pending.filter.project.all") },
    ...found.projects.map((id) => ({
      value: id,
      label: id === NO_PROJECT ? t("pending.filter.project.none") : projects.find((p) => p.id === id)?.name ?? id.slice(0, 8),
    })),
  ];
  const taskItems = [
    { value: ALL, label: t("pending.filter.task.all") },
    ...found.tasks.map((id) => ({ value: id, label: names.get(id) ?? t("pending.task.unnamed", { id: id.slice(0, 8) }) })),
  ];
  const projectLabel = t("pending.filter.project");
  const taskLabel = t("pending.filter.task");
  return (
    <>
      {(found.projects.length > 1 || origin.project !== ALL) && (
        <Select value={origin.project} items={projectItems}
          onValueChange={(v) => typeof v === "string" && onChange({ ...origin, project: v })}>
          <SelectTrigger aria-label={projectLabel} title={projectLabel} className="min-w-44 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{projectItems.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectContent>
        </Select>
      )}
      {(found.tasks.length > 1 || origin.task !== ALL) && (
        <Select value={origin.task} items={taskItems}
          onValueChange={(v) => typeof v === "string" && onChange({ ...origin, task: v })}>
          <SelectTrigger aria-label={taskLabel} title={taskLabel} className="max-w-72 min-w-44 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{taskItems.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectContent>
        </Select>
      )}
    </>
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

/** Quem pediu: o nome da tarefa, com o link para ela. */
export function AskedBy({ pending: p, prefix = true }: { pending: Pending; prefix?: boolean }) {
  const { t } = useTranslation();
  const name = useTaskNames([p.task_id]).get(p.task_id) ?? t("pending.task.unnamed", { id: p.task_id.slice(0, 8) });
  return (
    <Link to="/tasks/$taskId" params={{ taskId: p.task_id }} search={(s) => validateRootSearch(s)} className="max-w-64 truncate">
      {prefix ? t("pending.askedBy", { task: name }) : name}
    </Link>
  );
}

/** Depois de fechada: «respondida há 2 h · escolheu B · Postgres · seguiu a recomendação · a tarefa já leu». */
function ClosedMeta({ pending: p, now }: { pending: Pending; now: number }) {
  const { t } = useTranslation();
  if (p.cancelled) return <span>{t("pending.closed.cancelled", { age: age(p.cancelled.at, now) })}</span>;
  const choice = answerChoice(p);
  if (!choice || !p.answer) return null;
  const line = choice.form === "option" ? t("pending.closed.chose", { letter: choice.letter ?? "", label: choice.label ?? "" })
    : choice.form === "other" ? t("pending.closed.other") : t("pending.closed.adjust");
  const recommended = recommendedOption(p);
  return (
    <>
      <span>{t("pending.closed.answered", { age: age(p.answer.at, now) })}</span>
      <span aria-hidden>·</span>
      <span className="wrap-anywhere">{line}</span>
      {p.followed_recommendation ? (
        <><span aria-hidden>·</span><span className="text-completed">{t("pending.answer.followed")}</span></>
      ) : recommended && p.kind === "question" ? (
        <><span aria-hidden>·</span><span>{t("pending.answer.different", { letter: recommended.letter })}</span></>
      ) : null}
      <span aria-hidden>·</span>
      <span>{t(p.read_at ? "pending.closed.read" : "pending.closed.notRead")}</span>
    </>
  );
}

export function PendingRow({ pending: p, initiallyOpen = false }: { pending: Pending; initiallyOpen?: boolean }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const [open, setOpen] = useState(initiallyOpen);
  const [confirm, setConfirm] = useState<AnswerDraft | null>(null);
  useEffect(() => {
    if (initiallyOpen) setOpen(true);
  }, [initiallyOpen]);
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
              <AskedBy pending={p} />
              {isWaiting(p) ? (
                <>
                  <span aria-hidden>·</span>
                  <span>{t("pending.age", { age: age(p.created_at, now) })}</span>
                  <span aria-hidden>·</span>
                  <span className={cx(recommended && "text-primary")}>{recommendationSummary(p, t)}</span>
                </>
              ) : (
                <><span aria-hidden>·</span><ClosedMeta pending={p} now={now} /></>
              )}
              {p.state === "expired" && <span className="text-failed font-medium">{t("pending.expired")}</span>}
              {p.action && isWaiting(p) && <span className="bg-muted rounded-pill px-2">{t("pending.systemAction.tag")}</span>}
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

/** Os pedidos do assistente que esperam o clique, de todas as conversas, com o caminho para a conversa de cada um. */
function AssistantRequests() {
  const { t } = useTranslation();
  const open = useAssistantOpenActions().data ?? [];
  if (!open.length) return null;
  return (
    <section aria-label={t("pending.assistant.title")} className="flex flex-col gap-1.5">
      <h2 className="text-sm font-semibold">{t("pending.assistant.title")}</h2>
      <ul className="flex flex-col gap-1.5">
        {open.map((action) => <OpenRequest key={action.id} action={action} />)}
      </ul>
    </section>
  );
}

function OpenRequest({ action }: { action: AssistantAction }) {
  const { t } = useTranslation();
  const decide = useDecideAssistantAction(action.task_id);
  const answer = (approve: boolean) =>
    decide.mutate({ action, approve }, { onError: (e) => void toast.error(t("assistant.decideError"), { description: e.message }) });
  return (
    <AssistantRequest action={action} busy={decide.isPending} onAnswer={answer}>
      <Link to="/tasks/$taskId" params={{ taskId: action.task_id }} search={(s) => validateRootSearch(s)} className="text-xs">
        {t("pending.assistant.open")}
      </Link>
    </AssistantRequest>
  );
}
