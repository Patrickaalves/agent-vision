import { Link } from "@tanstack/react-router";
import { ActivityIcon, CircleCheckIcon, InboxIcon, SignpostIcon, WalletIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ongoingCount } from "@/api";
import { useNow } from "@/hooks/use-now";
import { useCostDisplay } from "@/lib/cost";
import { usageCostToday } from "@/lib/cost-today";
import { useTaskCounts, useUsage } from "@/lib/daemon";
import { usePendingCount } from "@/lib/daemon/pending";
import { count, dayMonth, money } from "@/lib/format";
import { useUserSettings } from "@/lib/settings-context";

export function HomeOverview({ attention }: { attention: number }) {
  const { t } = useTranslation();
  const { showCostToday } = useUserSettings();
  const counts = useTaskCounts().data;
  const metrics = [
    { label: t("home.running"), value: counts && ongoingCount(counts), icon: ActivityIcon, color: "text-running" },
    { label: t("home.attention"), value: attention, icon: InboxIcon, color: attention ? "text-waiting" : "text-muted-fg" },
    { label: t("home.completed"), value: counts && counts.completed + counts.review, icon: CircleCheckIcon, color: "text-completed" },
  ];
  return (
    <div className="flex flex-col gap-3">
    <PendingCard />
    <dl aria-label={t("home.overview")} className={`grid gap-3 ${showCostToday ? "grid-cols-2 @3xl:grid-cols-4" : "@sm:grid-cols-3"}`}>
      {metrics.map(({ label, value, icon: Icon, color }) => (
        <div key={label} className="border-line rounded-lg border px-4 py-3">
          <dt className="text-muted-fg flex items-center gap-2 text-xs font-medium">
            <Icon aria-hidden className={`size-4 shrink-0 ${color}`} />{label}
          </dt>
          <dd data-av-figure className="mt-1 text-xl font-semibold tabular-nums">{value == null ? "—" : count(value)}</dd>
        </div>
      ))}
      {showCostToday && <DailyCost />}
    </dl>
    </div>
  );
}

/** «Precisa de você»: as decisões que esperam a pessoa, com o atalho para a tela. Some quando não há nenhuma. */
function PendingCard() {
  const { t } = useTranslation();
  const pending = usePendingCount().data;
  if (!pending?.open) return null;
  return (
    <section aria-label={t("pending.home.title")}
      className="border-waiting/50 bg-waiting/5 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3">
      <div className="flex items-center gap-2 text-sm">
        <SignpostIcon aria-hidden className="text-waiting size-4 shrink-0" />
        <span className="font-semibold">{t("pending.home.title")}</span>
        <span>{t("pending.home.count", { count: pending.open })}</span>
        {pending.expired > 0 && <span className="text-failed">· {t("pending.home.expired", { count: pending.expired })}</span>}
      </div>
      <Link to="/decisions" search={(s) => s} className="text-sm font-medium">{t("pending.home.open")}</Link>
    </section>
  );
}

function DailyCost() {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const mode = useCostDisplay();
  const tasks = useUsage(7);
  const sessions = useUsage(7, "sessions");
  const rows = [...(tasks.data ?? []), ...(sessions.data ?? [])];
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(now);
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - 6 + i);
    return { date: date.toISOString(), total: usageCostToday(rows, date.getTime(), mode).total };
  });
  const peak = Math.max(...week.map(({ total }) => total ?? 0));
  const today = tasks.isSuccess && sessions.isSuccess ? week.at(-1)?.total : null;
  return (
    <div className="border-line relative rounded-lg border px-4 py-3">
      <dt className="text-muted-fg flex items-center gap-2 text-xs font-medium">
        <WalletIcon aria-hidden className="size-4" />
        <Link to="/usage" search={(s) => s} className="no-underline hover:underline">{t("home.today")}</Link>
      </dt>
      <dd className="mt-1 flex flex-wrap items-end justify-between gap-1">
        <span data-av-figure className="text-xl font-semibold tabular-nums">{today == null ? "—" : money(today)}</span>
        {peak > 0 && tasks.isSuccess && sessions.isSuccess && (
          <span className="flex h-7 items-end gap-1" role="img" aria-label={week.map(({ date, total }) => `${dayMonth(date)} ${money(total ?? 0)}`).join(", ")}>
            {week.map(({ date, total }) => (
              <span key={date} title={`${dayMonth(date)} · ${money(total ?? 0)}`} className="bg-primary/50 last:bg-primary w-1.5 rounded-sm"
                style={{ height: `${(total ?? 0) / peak * 100}%` }} />
            ))}
          </span>
        )}
      </dd>
    </div>
  );
}
