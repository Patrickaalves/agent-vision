import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { PlusIcon, SearchIcon, SparklesIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Toggle } from "@ui-sdk/react/toggle";
import { AutomationNav } from "@/components/automations/AutomationNav";
import { CARD_GRID } from "@/components/automations/CardParts";
import { DifyCard } from "@/components/automations/DifyCard";
import { NewAutomationDialog } from "@/components/automations/NewAutomationDialog";
import { BotCard, TemplatePicker } from "@/components/bots/BotCard";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { AutomationsGuide, BotsGuide } from "@/components/bots/BotsGuide";
import { NewWorkflowDialog } from "@/components/workflows/NewWorkflowDialog";
import { WorkflowCard } from "@/components/workflows/WorkflowCard";
import { WorkflowDrafts } from "@/components/workflows/WorkflowDrafts";
import { runAction } from "@/lib/actions";
import { AUTOMATION_TYPES, GLOBAL, automations, botInProject, lastRuns, matching, workflowWhen, type AutomationType } from "@/lib/automations";
import { useBotSummaries, usePresets, useProjects, useSchedules } from "@/lib/daemon";
import { useDifyApps, useDifyStatus } from "@/lib/daemon/dify";
import { useWorkflowRuns, useWorkflowsIn, type WorkflowPlace } from "@/lib/daemon/workflows";
import { projectName } from "@/lib/bot-links";
import { count } from "@/lib/format";
import { LIBRARY_SITUATIONS, situationOf, type LibrarySituation } from "@/lib/workflow-new";
import { validateRootSearch } from "@/router-search";

const ALL = "all";

/**
 * `#/automations` (ADR 0058): bots, workflows e apps do Dify numa lista só, com a mesma busca, e o «Nova automação». O
 * tipo e o projeto ficam na URL. Cada cartão diz o que é, o que faz, quando age e o que dá para fazer agora.
 */
export function AutomationsScreen({ type, project, onNavigate, onOpenRun }: {
  type: AutomationType;
  /** O id do projeto, `GLOBAL` ou nenhum (todos). */
  project: string | null;
  onNavigate: (next: { type?: AutomationType; project?: string | null }) => void;
  onOpenRun: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [situation, setSituation] = useState<LibrarySituation>("all");
  const [choosing, setChoosing] = useState(false);
  const [creating, setCreating] = useState<"template" | "ask" | null>(null);
  const projects = useProjects();
  const only = project && project !== GLOBAL ? project : null;
  const place: WorkflowPlace = project ? { all: false, project: only } : { all: true };
  const summaries = useBotSummaries();
  const workflows = useWorkflowsIn(place);
  const ready = useDifyStatus().data?.ready;
  const apps = useDifyApps(ready ?? false);
  const schedules = useSchedules().data ?? [];
  const presets = usePresets().data ?? [];
  const last = lastRuns(useWorkflowRuns(only ? { project: only } : {}).data ?? []);

  const bots = summaries.data ?? [];
  const entries = workflows.data ?? [];
  const all = automations(bots.filter((s) => botInProject(s.bot, project)), entries, ready ? apps.data?.apps ?? [] : []);
  const found = matching(all, query);
  const counts = (value: AutomationType) => (value === "all" ? found : found.filter((a) => a.type === value)).length;
  const shown = found.filter((a) => (type === "all" || a.type === type)
    && (type !== "workflow" || situation === "all" || (a.type === "workflow" && situationOf(a.workflow) === situation)));
  const total = type === "all" ? all.length : all.filter((a) => a.type === type).length;
  const filtered = query.trim() !== "" || (type === "workflow" && situation !== "all");
  const clear = () => { setQuery(""); setSituation("all"); };

  // Só o que está à vista pode atrasar ou falhar a tela: um Dify fora do ar não esconde os bots.
  const sources = [
    ...(type === "all" || type === "bot" ? [summaries] : []),
    ...(type === "all" || type === "workflow" ? [workflows] : []),
    ...(ready && (type === "all" || type === "dify") ? [apps] : []),
  ];
  const failures = sources.flatMap((source) => (source.isError ? [source.error.message] : []));
  const loading = sources.some((source) => source.isPending);
  const projectItems = [
    { value: ALL, label: t("automations.project.all") },
    { value: GLOBAL, label: t("automations.project.global") },
    ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name })),
  ];
  const situationItems = LIBRARY_SITUATIONS.map((value) => ({ value, label: t(`workflows.library.situation.${value}`) }));
  const noBots = type === "bot" && summaries.isSuccess && bots.length === 0;

  const primary = type === "bot"
    ? { label: t("bots.action.new"), run: () => runAction("bots.new") }
    : type === "workflow"
      ? { label: t("workflows.new.button"), run: () => setCreating("template") }
      : { label: t("automations.new"), run: () => setChoosing(true) };

  return (
    <AreaPage nav={<AutomationNav />} title={t("automations.title")} subtitle={t("automations.subtitle")}
      guide={type === "bot" ? <BotsGuide /> : <AutomationsGuide empty={loading ? undefined : all.length === 0} />}
      actions={<>
        {type !== "bot" && type !== "dify" && (
          <Button onClick={() => setCreating("ask")}>
            <SparklesIcon aria-hidden className="size-4" /> <span>{t("workflows.ask.button")}</span>
          </Button>
        )}
        <Button className={PRIMARY} onClick={primary.run}>
          <PlusIcon aria-hidden className="size-4" /> <span>{primary.label}</span>
        </Button>
      </>}>
      <div role="search" className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <SearchIcon aria-hidden className="text-muted-fg pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2" />
          <Input aria-label={t("automations.search")} placeholder={t("automations.search")} value={query} className="w-full ps-8"
            onChange={(e) => setQuery(e.currentTarget.value)} />
        </div>
        <div role="group" aria-label={t("automations.type")} className="flex flex-wrap gap-1">
          {AUTOMATION_TYPES.map((value) => (
            <Toggle key={value} pressed={type === value} onPressedChange={() => onNavigate({ type: value })} className="h-auto gap-1.5 px-2 py-1 text-xs">
              {t(`automations.type.${value}`)}
              <span className="text-muted-fg tabular-nums">{count(counts(value))}</span>
            </Toggle>
          ))}
        </div>
        {type === "workflow" && (
          <Select value={situation} items={situationItems} onValueChange={(v) => typeof v === "string" && setSituation(v as LibrarySituation)}>
            <SelectTrigger aria-label={t("workflows.library.situation")} className="min-w-44 justify-between"><SelectValue /></SelectTrigger>
            <SelectContent>{situationItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <Select value={project ?? ALL} items={projectItems}
          onValueChange={(value) => typeof value === "string" && onNavigate({ project: value === ALL ? null : value })}>
          <SelectTrigger aria-label={t("automations.project")} className="min-w-48 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{projectItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        {filtered && total > 0 && <span className="text-muted-fg text-xs tabular-nums">{t("automations.count", { shown: shown.length, total })}</span>}
      </div>

      {(type === "all" || type === "workflow") && <WorkflowDrafts place={place} projects={projects.data} />}
      {failures.map((message) => <p key={message} role="alert" className="text-failed text-sm break-words">{t("automations.sourceError", { message })}</p>)}
      {type === "dify" && ready === false && (
        <div className="border-line flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed p-4">
          <p className="text-muted-fg text-sm">{t("automations.difyOff")}</p>
          <Button render={<Link to="/dify" search={(s) => validateRootSearch(s)} />}>{t("automations.difyConnect")}</Button>
        </div>
      )}
      {noBots ? (
        <TemplatePicker onPick={(template) => runAction("bots.new", { template })} />
      ) : shown.length > 0 ? (
        <ul aria-label={t("automations.list")} className={CARD_GRID}>
          {shown.map((item) => item.type === "bot"
            ? <BotCard key={item.key} summary={item.summary} schedules={schedules} presets={presets} />
            : item.type === "dify"
              ? <DifyCard key={item.key} app={item.app} />
              : <WorkflowCard key={item.key} workflow={item.workflow} project={item.workflow.project ?? only} projects={projects.data ?? []} library={entries}
                  place={item.workflow.project && !only ? projectName(projects.data, item.workflow.project) : undefined}
                  when={workflowWhen(t, item.workflow, schedules, bots.map((s) => s.bot))} last={last(item.workflow)} onOpenRun={onOpenRun} />)}
        </ul>
      ) : loading ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("workflows.loading")}</p>
      ) : filtered && total > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-muted-fg text-sm">{t("automations.emptyFiltered")}</p>
          <Button onClick={clear}>{t("automations.clear")}</Button>
        </div>
      ) : failures.length === 0 && !(type === "dify" && ready === false) && (
        <p className="text-muted-fg text-sm">{t("automations.empty")}</p>
      )}
      {choosing && <NewAutomationDialog onClose={() => setChoosing(false)} onWorkflow={setCreating} />}
      {creating && (
        <NewWorkflowDialog initialTab={creating} project={projects.data?.find((p) => p.id === only)} projects={projects.data ?? []} library={entries}
          onClose={() => setCreating(null)} />
      )}
    </AreaPage>
  );
}
