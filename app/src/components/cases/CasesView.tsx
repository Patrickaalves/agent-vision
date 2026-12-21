// A visão Chamados do Quadro (ADR 0055 e 0058). A etapa é do daemon: soltar um cartão só pede a mudança.
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { FolderInputIcon, PlusIcon, SlidersHorizontalIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/react/progress";
import { Toggle } from "@ui-sdk/react/toggle";
import type { CaseView } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import type { BoardScreenProps } from "@/components/board/board-screen";
import { BoardCard, BoardList, BoardRoot } from "@/components/board/board-parts";
import type { InboxEntry } from "@/components/board/work/model";
import { useInbox } from "@/components/board/work/use-inbox";
import { CARD, ExternalNumber } from "@/components/board/work/WorkCard";
import { useNow } from "@/hooks/use-now";
import { CASE_FILTERS, DONE, ENTRY, caseProgress, casesOnBoard, filterCases, linkedItem, stageSince, type CaseFilter } from "@/lib/cases";
import { cx } from "@/lib/cx";
import { useProjects } from "@/lib/daemon";
import { useCases } from "@/lib/daemon/cases";
import { age, count } from "@/lib/format";
import { useWorkIndex } from "@/lib/planned-work";
import { CaseSettingsDialog } from "./CaseSettingsDialog";
import { ImportCasesDialog } from "./ImportCasesDialog";
import { NewCaseDialog, type CaseDraft } from "./NewCaseDialog";
import { useCaseMove, useStageName } from "./parts";

/** Cartões da Entrada à vista: ela mostra o que chegou, não é a lista da fonte. */
const ENTRY_LIMIT = 30;
const LIST = cx(
  "flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto overscroll-y-contain rounded-lg p-1",
  "outline-primary -outline-offset-2 data-accepts:outline-2 data-accepts:outline-dashed data-over:bg-primary/10",
  "empty:before:text-muted-fg empty:before:p-2 empty:before:text-xs empty:before:content-[attr(data-empty-label)]",
);

/** Só as etapas do tipo do chamado aceitam o cartão. */
const stageFits = (item: CaseView | undefined, to: string) => !item || to === DONE || item.stages.some((stage) => stage.id === to);

const draftOf = ({ item, provider }: InboxEntry, stage?: string): CaseDraft =>
  ({ title: item.title, links: [{ provider, id: item.id, url: item.url }], ...(stage && { stage }) });

export function CasesView({ projectId, q }: BoardScreenProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const query = useCases();
  const projectsQuery = useProjects();
  const projects = (projectsQuery.data ?? []).filter((p) => !projectId || p.id === projectId);
  const inbox = useInbox(projects, useWorkIndex(true), { q, ready: !projectsQuery.isPending });
  const now = useNow(60_000);
  const [filter, setFilter] = useState<CaseFilter>("all");
  const [creating, setCreating] = useState<CaseDraft | null>(null);
  const [dialog, setDialog] = useState<"import" | "settings" | null>(null);
  const settings = query.data?.settings;
  const moving = useCaseMove(settings);
  const stageName = useStageName(settings);
  const all = query.data?.cases ?? [];
  const onBoard = casesOnBoard(all, projectId, q);
  const cases = filterCases(onBoard, filter);
  const byId = new Map(cases.map((item) => [item.id, item]));
  const fresh = inbox.entries.filter(({ item, provider }) => !linkedItem(all, provider, item.id, item.url));
  const entries = new Map(fresh.slice(0, ENTRY_LIMIT).map((entry) => [entry.key, entry]));
  const columns = [...(settings?.stages ?? []), { id: DONE, name: t("cases.done"), description: t("cases.doneHint") }];
  // Do mais novo na etapa para o mais antigo; o Concluído também mostra primeiro o que acabou de fechar.
  const lists: Record<string, string[]> = {
    [ENTRY]: [...entries.keys()],
    ...Object.fromEntries(columns.map(({ id }) => [id, cases.filter((item) => item.stage === id)
      .sort((a, b) => stageSince(b).localeCompare(stageSince(a))).map((item) => item.id)])),
  };
  const open = (id: string) => void navigate({ to: "/cases/$caseId", params: { caseId: id } });
  const nameOf = (list: string) => list === ENTRY ? t("cases.entry") : stageName(list);

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-3 md:px-8">
        <div role="group" aria-label={t("cases.filter")} className="flex flex-wrap gap-1">
          {CASE_FILTERS.map((value) => (
            <Toggle key={value} pressed={filter === value} onPressedChange={() => setFilter(value)} className="h-auto gap-1.5 px-2 py-1 text-xs">
              {t(`cases.filter.${value}`)}
              <span className="text-muted-fg tabular-nums">{count(filterCases(onBoard, value).length)}</span>
            </Toggle>
          ))}
        </div>
        {settings && (
          <div className="ms-auto flex flex-wrap gap-2">
            <Button onClick={() => setDialog("import")}><FolderInputIcon aria-hidden className="size-4" /> {t("cases.import")}</Button>
            <Button onClick={() => setDialog("settings")}><SlidersHorizontalIcon aria-hidden className="size-4" /> {t("cases.configure")}</Button>
            <Button className={PRIMARY} onClick={() => setCreating({ title: "", links: [] })}><PlusIcon aria-hidden className="size-4" /> {t("cases.new")}</Button>
          </div>
        )}
      </header>
      {q && onBoard.length === 0 && all.length > 0 && fresh.length === 0 && <p className="text-muted-fg px-4 pb-2 text-sm md:px-8">{t("cases.noMatch")}</p>}
      {query.isError ? <p role="alert" className="text-failed px-4 text-sm md:px-8">{query.error.message}</p>
        : !settings ? <p role="status" className="text-muted-fg px-4 text-sm md:px-8">{t("cases.loading")}</p>
        : (
          <BoardRoot
            aria-label={t("cases.board")}
            lists={lists}
            accepts={(key, from, to) => to !== ENTRY && !(from === ENTRY && to === DONE) && (byId.has(key) || entries.has(key)) && stageFits(byId.get(key), to)}
            onMove={({ key, to }) => {
              const item = byId.get(key);
              const entry = entries.get(key);
              if (item) void moving.move(item, to);
              else if (entry) setCreating(draftOf(entry, to));
            }}
            itemLabel={(key) => byId.get(key)?.title ?? entries.get(key)?.item.title}
            listLabel={nameOf}
            message={(m) => t(`board.message.${m.type}`, { label: m.label, list: m.list })}
            className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-4 md:px-8"
          >
            {(state) => [{ id: ENTRY, name: t("cases.entry"), description: t("cases.entryHint") }, ...columns].map((column) => (
              <section key={column.id} aria-label={column.name} className={cx(
                // Coluna vazia cede espaço, para o fim do processo caber na tela.
                "flex min-h-0 flex-col", state.lists[column.id]?.length ? "min-w-52 flex-[2]" : "min-w-36 flex-1",
              )}>
                <h2 className="flex items-baseline gap-2 px-2 text-sm font-semibold">
                  <span className="truncate" title={column.name}>{column.name}</span>
                  <span className="text-muted-fg ms-auto text-xs font-normal tabular-nums">{count(column.id === ENTRY ? fresh.length : lists[column.id]!.length)}</span>
                </h2>
                <p className="text-muted-fg truncate px-2 pb-1 text-xs" title={column.description}>{column.description}</p>
                <BoardList value={column.id} aria-label={column.name} className={LIST}
                  data-empty-label={t(column.id === ENTRY ? "cases.entryEmpty" : "cases.columnEmpty")}>
                  {(state.lists[column.id] ?? []).map((key) => {
                    const item = byId.get(key);
                    const entry = entries.get(key);
                    if (item) return <CaseCard key={key} item={item} now={now} kind={item.kind === settings.kinds[0]?.id ? undefined : settings.kinds.find((k) => k.id === item.kind)?.name} onOpen={() => open(item.id)} />;
                    return entry && <EntryCard key={key} entry={entry} onBring={() => setCreating(draftOf(entry))} />;
                  })}
                </BoardList>
                {column.id === ENTRY && fresh.length > ENTRY_LIMIT && (
                  <p className="text-muted-fg px-2 pt-1 text-xs">{t("cases.entryLimit", { shown: ENTRY_LIMIT, total: count(fresh.length) })}</p>
                )}
              </section>
            ))}
          </BoardRoot>
        )}
      {moving.dialog}
      {settings && creating && <NewCaseDialog draft={creating} settings={settings} onClose={() => setCreating(null)} onCreated={(id) => { setCreating(null); open(id); }} />}
      {settings && dialog === "import" && <ImportCasesDialog settings={settings} onClose={() => setDialog(null)} />}
      {settings && dialog === "settings" && <CaseSettingsDialog settings={settings} onClose={() => setDialog(null)} />}
    </section>
  );
}

function CaseCard({ item, now, kind, onOpen }: { item: CaseView; now: number; /** Só o que foge do tipo padrão. */ kind?: string; onOpen: () => void }) {
  const { t } = useTranslation();
  const { done, total } = caseProgress(item);
  return (
    <BoardCard value={item.id} className={CARD}>
      {(kind || item.links.length > 0) && (
        <p className="flex min-w-0 flex-wrap gap-x-2 text-xs">
          {kind && <span className="text-muted-fg font-medium">{kind}</span>}
          {item.links.map((link) => <ExternalNumber key={`${link.provider}${link.id}`} provider={link.provider ?? ""} id={link.id} url={link.url} label={`#${link.id}`} />)}
        </p>
      )}
      <a href={`#/cases/${item.id}`} draggable={false} title={item.title} onClick={(e) => { e.preventDefault(); onOpen(); }}
        className="line-clamp-3 text-sm leading-snug font-medium no-underline after:absolute after:inset-0">
        {item.title}
      </a>
      {item.waiting && item.stage !== DONE && (
        <p className={cx("line-clamp-2 text-xs", item.waiting.who === "you" ? "text-cancelled" : "text-waiting")}>
          {t(`cases.waiting.${item.waiting.who}`)}{item.waiting.note && `: ${item.waiting.note}`}
          {item.waiting.since && ` · ${age(item.waiting.since, now)}`}
        </p>
      )}
      {item.folder_missing && <p className="text-failed text-xs">{t("cases.folderMissing")}</p>}
      {total > 0 && item.stage !== DONE && (
        <Progress value={done} max={total} className="w-full min-w-0" aria-label={t("cases.progress", { done, total })}>
          <ProgressTrack className="h-1 w-full min-w-0"><ProgressIndicator /></ProgressTrack>
        </Progress>
      )}
      <p className="text-muted-fg text-xs">
        {item.stage !== DONE && total > 0 && `${t("cases.progress", { done, total })} · `}{age(stageSince(item), now)}
      </p>
    </BoardCard>
  );
}

function EntryCard({ entry, onBring }: { entry: InboxEntry; onBring: () => void }) {
  const { t } = useTranslation();
  const { item, provider } = entry;
  return (
    <BoardCard value={entry.key} className={cx(CARD, "border-dashed")}>
      <p className="text-muted-fg flex min-w-0 items-center gap-2 text-xs">
        <ExternalNumber provider={provider} id={item.id} url={item.url} />
        <span className="truncate">{[item.kind, item.state].filter(Boolean).join(" · ")}</span>
      </p>
      <p className="line-clamp-3 text-sm leading-snug" title={item.title}>{item.title}</p>
      <Button className="relative z-1 h-auto self-start px-2 py-0.5 text-xs" aria-label={`${t("cases.bring")}: ${item.title}`} onClick={onBring}>{t("cases.bring")}</Button>
    </BoardCard>
  );
}
