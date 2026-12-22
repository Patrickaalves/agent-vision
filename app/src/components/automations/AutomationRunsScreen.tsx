import { useTranslation } from "react-i18next";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { AutomationNav } from "@/components/automations/AutomationNav";
import { AreaPage } from "@/components/bots/BotsArea";
import { WorkflowHistory } from "@/components/workflows/WorkflowHistory";
import { WorkflowLive } from "@/components/workflows/WorkflowLive";
import { WorkflowRuns } from "@/components/workflows/WorkflowRuns";
import { useProjects } from "@/lib/daemon";

const RUN_TABS = ["runs", "live", "history"] as const;
export type RunTab = (typeof RUN_TABS)[number];

const ALL = "all";

/**
 * `#/automations/runs` (ADR 0062): o que bots, workflows e agenda rodaram ou estão rodando, num lugar só. A aba, o
 * projeto e a execução aberta ficam na URL.
 */
export function AutomationRunsScreen({ tab, project, run, onNavigate, onLibrary }: {
  tab: RunTab;
  project: string | null;
  run: string | null;
  onNavigate: (next: { tab?: RunTab; project?: string | null; run?: string | null }) => void;
  onLibrary: () => void;
}) {
  const { t } = useTranslation();
  const projects = useProjects();
  const items = [{ value: ALL, label: t("automations.project.all") }, ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name }))];
  const select = (id: string | null) => onNavigate({ run: id });
  const openRun = (id: string) => onNavigate({ tab: "runs", run: id });
  return (
    <AreaPage nav={<AutomationNav />} title={t("automations.runs.title")} subtitle={t("automations.runs.subtitle")}
      actions={(
        <Select value={project ?? ALL} items={items} onValueChange={(v) => typeof v === "string" && onNavigate({ project: v === ALL ? null : v, run: null })}>
          <SelectTrigger aria-label={t("automations.project")} className="min-w-48 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
      )}>
      <Tabs value={tab} onValueChange={(value) => {
        const next = RUN_TABS.find((v) => v === value);
        if (next) onNavigate({ tab: next });
      }}>
        <TabsList aria-label={t("automations.runs.tabs")} className="mb-3">
          <TabsTab value="runs">{t("workflows.tab.runs")}</TabsTab>
          <TabsTab value="live">{t("workflowRuns.tab.live")}</TabsTab>
          <TabsTab value="history">{t("workflowRuns.tab.history")}</TabsTab>
        </TabsList>
        <TabsPanel value="runs"><WorkflowRuns project={project} selected={run} onSelect={select} /></TabsPanel>
        <TabsPanel value="live"><WorkflowLive project={project} selected={run} onSelect={select} onLibrary={onLibrary} /></TabsPanel>
        <TabsPanel value="history"><WorkflowHistory project={project} onOpenRun={openRun} /></TabsPanel>
      </Tabs>
    </AreaPage>
  );
}
