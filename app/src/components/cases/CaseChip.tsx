import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { TicketIcon } from "lucide-react";
import type { Task } from "@/api";
import { DONE, linkedItem } from "@/lib/cases";
import { cx } from "@/lib/cx";
import { useCases } from "@/lib/daemon/cases";
import { validateRootSearch } from "@/router-search";

const CHIP = "border-line text-muted-fg hover:text-fg relative z-1 inline-flex max-w-full shrink-0 items-center gap-1 rounded-pill border px-1.5 py-0.5 text-xs no-underline";

/** O item do Quadro que já é um chamado: diz em que etapa está e leva a ele. */
export function ItemCaseChip({ provider, id, url }: { provider: string; id: string; url: string }) {
  const { t } = useTranslation();
  const board = useCases().data;
  const item = board && linkedItem(board.cases, provider, id, url);
  if (!item) return null;
  const stage = item.stage === DONE ? t("cases.done") : board.settings.stages.find((s) => s.id === item.stage)?.name ?? item.stage;
  return (
    <Link to="/cases/$caseId" params={{ caseId: item.id }} search={(s) => validateRootSearch(s)} draggable={false}
      title={t("cases.chipTitle", { title: item.title, stage })} className={CHIP}>
      <TicketIcon aria-hidden className="size-3 shrink-0" /> <span className="truncate">{t("cases.chip")} · {stage}</span>
    </Link>
  );
}

/** A conversa ou a execução aberta de dentro de um chamado, no cabeçalho da tarefa. */
export function TaskCaseChip({ task, className }: { task: Pick<Task, "meta">; className?: string }) {
  const id = task.meta?.["case.id"];
  return id ? <TaskCase id={id} className={className} /> : null;
}

function TaskCase({ id, className }: { id: string; className?: string }) {
  const { t } = useTranslation();
  const item = useCases().data?.cases.find((c) => c.id === id);
  if (!item) return null;
  return (
    <Link to="/cases/$caseId" params={{ caseId: id }} search={(s) => validateRootSearch(s)}
      title={t("cases.ofTask", { title: item.title })} className={cx(CHIP, "max-w-72", className)}>
      <TicketIcon aria-hidden className="size-3 shrink-0" /> <span className="truncate">{item.title}</span>
    </Link>
  );
}
