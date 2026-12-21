import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon, ArrowUpCircleIcon, BlocksIcon, DatabaseIcon, LayoutGridIcon, LayoutPanelTopIcon, ListIcon, PackageCheckIcon,
  PackageIcon, RefreshCwIcon, SearchIcon, Trash2Icon,
} from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type { AppCatalogEntry, AppSourceState, InstalledApp, RemoveReport } from "@/api";
import { RemoveSummary, useRemoveAppDialog } from "@/components/apps/AppRemove";
import { AppDetail } from "@/components/apps/AppDetail";
import { AppPlanDialog } from "@/components/apps/AppPlanDialog";
import { AppPublish } from "@/components/apps/AppPublish";
import { AppSources, TrustPill } from "@/components/apps/AppSources";
import { AutomationNav } from "@/components/automations/AutomationNav";
import { AreaPage } from "@/components/bots/BotsArea";
import { PluginCatalog } from "@/components/settings/PluginCatalog";
import { NO_FILTERS, filterApps, hasFilters, installedState, updateFor, type AppSort, type DiscoverFilters, type InstalledState } from "@/lib/app-store";
import { useAppCatalog, useInstalledApps, useRefreshAppCatalog } from "@/lib/daemon/apps";
import { cx } from "@/lib/cx";
import { count, relative } from "@/lib/format";
import { usePlugins } from "@/lib/plugins";
import { useNow } from "@/hooks/use-now";
import { usePersistentState } from "@/hooks/use-persistent-state";

/** Os tipos de item que o filtro oferece (os do `app.yaml` aceitos). */
const ITEM_TYPES = ["skill", "preset", "role", "template", "mcp", "workflow", "tool", "screen", "bundle", "plugin"] as const;
const ALL = "all";
const SORTS: AppSort[] = ["relevance", "name", "source"];

type Selected = { source: string; app: string };
type Updating = { source: string; app: string; version: string; project?: string | null };

/**
 * `#/apps`: a loja de apps declarativos (skills, presets, conexões, modelos, workflows, telas e guias de ferramenta).
 * Abas Descobrir (catálogo de todas as fontes, com busca, filtros e ordem, e o catálogo oficial de plugins),
 * Instalados (com atualização e remoção), Fontes e Publicar (empacotar local). O detalhe de um app abre no lugar das
 * abas; instalar e atualizar passam pelo plano, com o id digitado.
 */
export function AppsScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<Selected>();
  const [tab, setTab] = useState<string>("discover");
  const installed = useInstalledApps();

  if (selected) {
    return (
      <AreaPage nav={<AutomationNav />} title={t("apps.screen.title")} subtitle={t("apps.screen.subtitle")}>
        <AppDetail source={selected.source} app={selected.app} onBack={() => setSelected(undefined)} />
      </AreaPage>
    );
  }
  const installedCount = installed.data?.length ?? 0;
  return (
    <AreaPage nav={<AutomationNav />} title={t("apps.screen.title")} subtitle={t("apps.screen.subtitle")}
      actions={(
        <Button onClick={() => void navigate({ to: "/app-screens" })}>
          <LayoutPanelTopIcon aria-hidden className="size-4" /> <span>{t("apps.screens.title")}</span>
        </Button>
      )}>
      <Tabs value={tab} onValueChange={(next) => setTab(String(next))} className="flex flex-col">
        <TabsList aria-label={t("apps.tabs")} className="mb-3 shrink-0">
          <TabsTab value="discover">{t("apps.tab.discover")}</TabsTab>
          <TabsTab value="installed">
            {t("apps.tab.installed")}
            {installedCount > 0 && <span className="text-muted-fg ml-1 tabular-nums">{count(installedCount)}</span>}
          </TabsTab>
          <TabsTab value="sources">{t("apps.tab.sources")}</TabsTab>
          <TabsTab value="publish">{t("apps.tab.publish")}</TabsTab>
        </TabsList>
        <TabsPanel value="discover" className="flex flex-col gap-6">
          <Discover onOpen={setSelected} onSources={() => setTab("sources")} />
          <OfficialPlugins />
        </TabsPanel>
        <TabsPanel value="installed">
          <Installed onOpen={setSelected} onDiscover={() => setTab("discover")} />
        </TabsPanel>
        <TabsPanel value="sources">
          <AppSources />
        </TabsPanel>
        <TabsPanel value="publish">
          <AppPublish />
        </TabsPanel>
      </Tabs>
    </AreaPage>
  );
}

/** A leitura mais recente entre as fontes que responderam. */
function lastRead(sources: readonly AppSourceState[]): string | undefined {
  return sources.map((s) => s.fetched_at).filter((d): d is string => !!d).sort().at(-1);
}

function Discover({ onOpen, onSources }: { onOpen: (selected: Selected) => void; onSources: () => void }) {
  const { t } = useTranslation();
  const catalog = useAppCatalog();
  const refresh = useRefreshAppCatalog();
  const now = useNow(60_000);
  const [filters, setFilters] = useState<DiscoverFilters>(NO_FILTERS);
  const [sort, setSort] = useState<AppSort>("relevance");
  const [view, setView] = usePersistentState<"grid" | "list">("av.apps.view", "grid");
  const sources = catalog.data?.sources ?? [];
  const failed = sources.filter((s) => s.error);
  const apps = useMemo(() => filterApps(catalog.data?.apps ?? [], filters, sort), [catalog.data, filters, sort]);
  const bundles = apps.filter((a) => a.types.includes("bundle"));
  const others = apps.filter((a) => !a.types.includes("bundle"));
  const cached = new Set(sources.filter((s) => s.from_cache).map((s) => s.name));
  const set = (patch: Partial<DiscoverFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const typeItems = [{ value: ALL, label: t("apps.filter.allTypes") }, ...ITEM_TYPES.map((value) => ({ value, label: t(`apps.itemType.${value}`) }))];
  const sourceItems = [{ value: ALL, label: t("apps.filter.allSources") }, ...sources.map((s) => ({ value: s.name, label: s.name }))];
  const trustItems = [{ value: ALL, label: t("apps.filter.anyTrust") }, { value: "trusted", label: t("apps.filter.onlyTrusted") }];
  const sortItems = SORTS.map((value) => ({ value, label: t(`apps.sort.${value}`) }));
  const read = lastRead(sources);
  const total = catalog.data?.apps.length ?? 0;

  return (
    <section aria-labelledby="apps-discover" className="flex flex-col gap-3">
      <h2 id="apps-discover" className="sr-only">{t("apps.tab.discover")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <SearchIcon aria-hidden className="text-muted-fg pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2" />
          <Input aria-label={t("apps.search")} placeholder={t("apps.searchPlaceholder")} value={filters.query}
            onChange={(e) => set({ query: e.currentTarget.value })} className="w-full pl-8" />
        </div>
        <Select value={filters.type} items={typeItems} onValueChange={(next) => set({ type: String(next ?? ALL) })}>
          <SelectTrigger aria-label={t("apps.filter.type")} className="min-w-40 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{typeItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={filters.source} items={sourceItems} onValueChange={(next) => set({ source: String(next ?? ALL) })}>
          <SelectTrigger aria-label={t("apps.filter.source")} className="min-w-36 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{sourceItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={filters.trust} items={trustItems} onValueChange={(next) => set({ trust: next === "trusted" ? "trusted" : "all" })}>
          <SelectTrigger aria-label={t("apps.filter.trust")} className="min-w-36 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{trustItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={sort} items={sortItems} onValueChange={(next) => setSort(SORTS.includes(next as AppSort) ? (next as AppSort) : "relevance")}>
          <SelectTrigger aria-label={t("apps.sort.label")} className="min-w-36 justify-between"><SelectValue /></SelectTrigger>
          <SelectContent>{sortItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <div role="group" aria-label={t("apps.view.label")} className="flex gap-1">
          <Button aria-label={t("apps.view.grid")} aria-pressed={view === "grid"} className={cx(view === "grid" && "bg-muted")} onClick={() => setView("grid")}>
            <LayoutGridIcon aria-hidden className="size-4" />
          </Button>
          <Button aria-label={t("apps.view.list")} aria-pressed={view === "list"} className={cx(view === "list" && "bg-muted")} onClick={() => setView("list")}>
            <ListIcon aria-hidden className="size-4" />
          </Button>
        </div>
        <Button aria-label={t("apps.refresh")} title={t("apps.refresh")} disabled={refresh.isPending || catalog.isFetching} onClick={() => refresh.mutate()}>
          <RefreshCwIcon aria-hidden className={cx("size-4", refresh.isPending && "animate-spin motion-reduce:animate-none")} />
        </Button>
      </div>
      {catalog.data && (
        <p className="text-muted-fg text-xs">
          {t("apps.discover.summary", { count: total, sources: sources.length })}
          {cached.size > 0 && ` · ${t("apps.discover.cached", { count: cached.size })}`}
          {read && ` · ${t("apps.discover.read", { when: relative(read, now) })}`}
        </p>
      )}

      {failed.map((s) => (
        <p key={s.name} role="alert" className="text-failed flex items-start gap-1.5 text-sm">
          <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="break-words">{t("apps.sourceFailed", { source: s.name, error: s.error })}</span>
        </p>
      ))}
      {refresh.isError && <p role="alert" className="text-failed text-sm">{refresh.error.message}</p>}

      {catalog.isError ? (
        <p role="alert" className="text-failed text-sm">{catalog.error.message}</p>
      ) : catalog.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("apps.loading")}</p>
      ) : total === 0 ? (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p className="text-muted-fg">{t("apps.discover.empty")}</p>
          <Button onClick={onSources}>{t("apps.discover.addSource")}</Button>
        </div>
      ) : apps.length === 0 ? (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p className="text-muted-fg">{t("apps.discover.noMatch")}</p>
          {hasFilters(filters) && <Button onClick={() => setFilters(NO_FILTERS)}>{t("apps.discover.clear")}</Button>}
        </div>
      ) : (
        <>
          {bundles.length > 0 && (
            <section aria-labelledby="apps-bundles" className="flex flex-col gap-2">
              <h3 id="apps-bundles" className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("apps.discover.bundles")}</h3>
              <AppList apps={bundles} view={view} cached={cached} onOpen={onOpen} label={t("apps.discover.bundles")} />
            </section>
          )}
          {others.length > 0 && <AppList apps={others} view={view} cached={cached} onOpen={onOpen} label={t("apps.catalog")} />}
        </>
      )}
    </section>
  );
}

function AppList({ apps, view, cached, onOpen, label }: {
  apps: AppCatalogEntry[];
  view: "grid" | "list";
  cached: Set<string>;
  onOpen: (selected: Selected) => void;
  label: string;
}) {
  return (
    <ul aria-label={label} className={view === "grid"
      ? "grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3"
      : "border-line divide-line flex flex-col divide-y rounded-lg border"}>
      {apps.map((entry) => <AppCard key={`${entry.source}/${entry.app}`} entry={entry} list={view === "list"} cached={cached.has(entry.source)} onOpen={onOpen} />)}
    </ul>
  );
}

function AppCard({ entry, list, cached, onOpen }: { entry: AppCatalogEntry; list: boolean; cached: boolean; onOpen: (selected: Selected) => void }) {
  const { t } = useTranslation();
  const update = updateFor(entry);
  const Icon = entry.types.includes("bundle") ? PackageIcon : BlocksIcon;
  const meta = (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted-fg">{entry.source}</span>
      <TrustPill trust={entry.trust} />
      {cached && (
        <span title={t("apps.discover.cachedHint")} className="text-muted-fg inline-flex items-center gap-1">
          <DatabaseIcon aria-hidden className="size-3" /> {t("apps.discover.fromCache")}
        </span>
      )}
      {entry.installed && (
        <span className="text-primary inline-flex items-center gap-1">
          <PackageCheckIcon aria-hidden className="size-3.5" /> {t("apps.installedVersion", { version: entry.installed.version })}
        </span>
      )}
      {update && (
        <span className="text-waiting inline-flex items-center gap-1">
          <ArrowUpCircleIcon aria-hidden className="size-3.5" /> {t("apps.updateAvailable", { version: update })}
        </span>
      )}
    </div>
  );
  const open = (
    <Button aria-label={t("apps.openLabel", { app: entry.app })} onClick={() => onOpen({ source: entry.source, app: entry.app })}>
      {t("apps.open")}
    </Button>
  );
  const header = (
    <span className="flex min-w-0 items-center gap-2">
      <Icon aria-hidden className="text-muted-fg size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-medium">{entry.app}</span>
      {entry.latest && <span className="text-muted-fg text-xs tabular-nums">{entry.latest}</span>}
    </span>
  );
  if (list) {
    return (
      <li aria-label={entry.app} className="flex flex-wrap items-center gap-3 p-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {header}
          <p className="text-muted-fg truncate text-sm">{entry.summary || t("apps.noSummary")}</p>
          {meta}
        </div>
        {open}
      </li>
    );
  }
  return (
    <li aria-label={entry.app} className="border-line flex flex-col gap-2 rounded-lg border p-3">
      {header}
      <p className="text-muted-fg line-clamp-3 text-sm">{entry.summary || t("apps.noSummary")}</p>
      {meta}
      {entry.types.length > 0 && (
        <p className="text-muted-fg text-xs">{entry.types.map((type) => t(`apps.itemType.${type}`, { defaultValue: type })).join(" · ")}</p>
      )}
      <div className="mt-auto flex justify-end">{open}</div>
    </li>
  );
}

/** O catálogo oficial de plugins, com o mesmo fluxo das Configurações: instalar desligado, aprovar e ligar. */
function OfficialPlugins() {
  const { t } = useTranslation();
  const plugins = usePlugins();
  return (
    <section aria-labelledby="apps-plugins" className="flex flex-col gap-2">
      <h2 id="apps-plugins" className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("apps.plugins.title")}</h2>
      <p className="text-muted-fg text-sm">{t("apps.plugins.hint")}</p>
      <PluginCatalog installed={plugins.data ?? []} embedded />
    </section>
  );
}

function Installed({ onOpen, onDiscover }: { onOpen: (selected: Selected) => void; onDiscover: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const installed = useInstalledApps();
  const catalog = useAppCatalog();
  const [report, setReport] = useState<RemoveReport>();
  const [updating, setUpdating] = useState<Updating>();
  const { ask, dialog, remove } = useRemoveAppDialog(setReport);
  const now = useNow(60_000);
  const list = installed.data ?? [];
  const stateOf = (app: InstalledApp) => (catalog.data ? installedState(app, catalog.data.apps, catalog.data.sources) : undefined);
  const updates = list.filter((app) => stateOf(app)?.kind === "update").length;

  if (installed.isError) return <p role="alert" className="text-failed text-sm">{installed.error.message}</p>;
  if (installed.isPending) return <p role="status" className="av-shimmer text-muted-fg text-sm">{t("apps.loading")}</p>;
  return (
    <div className="flex flex-col gap-3">
      {remove.isError && <p role="alert" className="text-failed text-sm">{remove.error.message}</p>}
      {report && <RemoveSummary report={report} />}
      {list.length === 0 ? (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p className="text-muted-fg">{t("apps.installed.empty")}</p>
          <Button onClick={onDiscover}>{t("apps.installed.discover")}</Button>
        </div>
      ) : (
        <>
          <p className="text-muted-fg text-xs">
            {t("apps.installed.summary", { count: list.length })}
            {updates > 0 && ` · ${t("apps.installed.updates", { count: updates })}`}
          </p>
          <ul aria-label={t("apps.tab.installed")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
            {list.map((app) => {
              const state = stateOf(app);
              const screens = app.created.filter((c) => c.kind === "screen").length;
              return (
                <li key={app.id} aria-label={app.name} className="flex flex-col gap-2 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-2 font-medium">
                        <BlocksIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
                        <span className="truncate">{app.name}</span>
                        <span className="text-muted-fg text-xs tabular-nums">{app.version}</span>
                        {state && <StateTag state={state} />}
                      </span>
                      <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
                        <span>{app.source}/{app.app}</span>
                        <TrustPill trust={app.trust} />
                        <span>· {t("apps.installedAt", { when: relative(app.installed_at, now) })}</span>
                        {app.required_by && <span>· {t("apps.requiredBy", { app: app.required_by })}</span>}
                      </span>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      {state?.kind === "update" && (
                        <Button aria-label={t("apps.updateLabel", { name: app.name, version: state.version })}
                          onClick={() => setUpdating({ source: app.source, app: app.app, version: state.version, project: app.project ?? null })}>
                          <ArrowUpCircleIcon aria-hidden className="size-4" /> <span>{t("apps.update")}</span>
                        </Button>
                      )}
                      {screens > 0 && (
                        <Button aria-label={t("apps.screensOf", { name: app.name })} onClick={() => void navigate({ to: "/app-screens" })}>
                          <LayoutPanelTopIcon aria-hidden className="size-4" /> <span>{t("apps.screensCount", { count: screens })}</span>
                        </Button>
                      )}
                      <Button aria-label={t("apps.openLabel", { app: app.app })} onClick={() => onOpen({ source: app.source, app: app.app })}>
                        {t("apps.open")}
                      </Button>
                      <Button aria-label={t("apps.removeLabel", { name: app.name })} className="text-failed" disabled={remove.isPending} onClick={() => ask(app)}>
                        <Trash2Icon aria-hidden className="size-4" /> <span>{t("apps.remove")}</span>
                      </Button>
                    </div>
                  </div>
                  {app.created.length > 0 && (
                    <details className="text-xs">
                      <summary className="text-muted-fg cursor-pointer">{t("apps.created", { count: app.created.length })}</summary>
                      <ul aria-label={t("apps.createdBy", { name: app.name })} className="mt-1 flex flex-col gap-0.5 pl-4">
                        {app.created.map((c) => (
                          <li key={`${c.kind}:${c.target}`}>
                            <span className="text-muted-fg">{t(`apps.kind.${c.kind}`)}:</span> {c.label}
                            <span className="text-muted-fg"> · {t(`apps.arrive.${c.kind}`)}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {dialog}
      {updating && (
        <AppPlanDialog source={updating.source} app={updating.app} version={updating.version} update
          project={updating.project} onClose={() => setUpdating(undefined)} />
      )}
    </div>
  );
}

function StateTag({ state }: { state: InstalledState }) {
  const { t } = useTranslation();
  const label = state.kind === "update" ? t("apps.installedState.update", { version: state.version }) : t(`apps.installedState.${state.kind}`);
  return (
    <span className={cx("rounded-pill border px-2 text-xs leading-5 font-normal",
      state.kind === "update" ? "border-waiting text-waiting" : state.kind === "current" ? "border-line text-completed" : "border-line text-muted-fg")}>
      {label}
    </span>
  );
}
