import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangleIcon, ArrowLeftIcon, BlocksIcon, LayoutPanelTopIcon, SearchIcon, ShieldCheckIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import type { AppScreenEntry, AppScreenItem } from "@/api";
import { TrustPill } from "@/components/apps/AppSources";
import { ScreenRenderer } from "@/components/apps/ScreenRenderer";
import { AutomationNav } from "@/components/automations/AutomationNav";
import { AreaPage } from "@/components/bots/BotsArea";
import { runAction } from "@/lib/actions";
import { useAppScreen, useAppScreens } from "@/lib/daemon/apps";
import { cx } from "@/lib/cx";

/** Abre o objeto que o app criou, na tela dele. */
export function useOpenAppItem() {
  const navigate = useNavigate();
  return (item: AppScreenItem) => {
    switch (item.kind) {
      case "preset":
        return void navigate({ to: "/agents", search: { preset: item.target } });
      case "workflow":
        return void navigate({ to: "/automations", search: { type: "workflow" } });
      case "template":
        return void runAction("tasks.templates");
      case "skill":
        return void runAction("app.settings", { tab: "skills" });
      case "connection":
        return void runAction("app.settings", { tab: "connections" });
      default:
        return undefined;
    }
  };
}

/** As telas agrupadas por app, na ordem em que chegaram. */
function byApp(list: AppScreenEntry[]): AppScreenEntry[][] {
  const groups = new Map<string, AppScreenEntry[]>();
  for (const entry of list) {
    const key = `${entry.source}/${entry.app}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()];
}

/**
 * `#/app-screens`: as telas que os apps instalados trazem. Cada app aparece com as telas dele; abrir leva à moldura,
 * que desenha a tela pelo vocabulário fechado.
 */
export function AppScreensScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const screens = useAppScreens();
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = (screens.data ?? []).filter((s) => !needle || [s.app_name, s.app, s.title, s.summary ?? ""].some((v) => v.toLowerCase().includes(needle)));
    return byApp(list);
  }, [screens.data, query]);
  const total = screens.data?.length ?? 0;

  return (
    <AreaPage nav={<AutomationNav />} title={t("apps.screens.title")} subtitle={t("apps.screens.subtitle")}>
      <div className="flex flex-col gap-4">
        {total > 0 && (
          <div className="relative max-w-md">
            <SearchIcon aria-hidden className="text-muted-fg pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2" />
            <Input aria-label={t("apps.screens.search")} placeholder={t("apps.screens.search")} value={query}
              onChange={(e) => setQuery(e.currentTarget.value)} className="w-full pl-8" />
          </div>
        )}
        {screens.isError ? (
          <p role="alert" className="text-failed text-sm">{screens.error.message}</p>
        ) : screens.isPending ? (
          <p role="status" className="av-shimmer text-muted-fg text-sm">{t("apps.loading")}</p>
        ) : total === 0 ? (
          <div className="border-line flex flex-col items-start gap-2 rounded-lg border p-4 text-sm">
            <p className="font-medium">{t("apps.screens.emptyTitle")}</p>
            <p className="text-muted-fg">{t("apps.screens.emptyText")}</p>
            <Button onClick={() => void navigate({ to: "/apps" })}>
              <BlocksIcon aria-hidden className="size-4" /> <span>{t("apps.screens.openStore")}</span>
            </Button>
          </div>
        ) : groups.length === 0 ? (
          <p className="text-muted-fg text-sm">{t("apps.screens.noMatch")}</p>
        ) : (
          <ul aria-label={t("apps.screens.title")} className="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3">
            {groups.map((group) => {
              const first = group[0]!;
              return (
                <li key={`${first.source}/${first.app}`} aria-label={first.app_name} className="border-line flex flex-col gap-2 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <BlocksIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate font-medium">{first.app_name}</span>
                    <span className="text-muted-fg text-xs tabular-nums">{first.version}</span>
                  </div>
                  <p className="text-muted-fg flex flex-wrap items-center gap-2 text-xs">
                    <span>{first.source}/{first.app}</span>
                    <TrustPill trust={first.trust} />
                  </p>
                  <ul className="flex flex-col gap-1">
                    {group.map((entry) => (
                      <li key={entry.id}>
                        <Button className="h-auto w-full justify-start py-1.5 text-left" disabled={!!entry.error}
                          aria-label={t("apps.screens.openScreen", { title: entry.title })}
                          onClick={() => void navigate({ to: "/app-screens/$source/$app/$screen", params: { source: entry.source, app: entry.app, screen: entry.id } })}>
                          <LayoutPanelTopIcon aria-hidden className="size-4 shrink-0" />
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate">{entry.title}</span>
                            {entry.error ? (
                              <span className="text-failed text-xs break-words whitespace-normal">{t("apps.screens.broken", { error: entry.error })}</span>
                            ) : entry.summary ? (
                              <span className="text-muted-fg text-xs break-words whitespace-normal">{entry.summary}</span>
                            ) : null}
                          </span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </AreaPage>
  );
}

/** `#/app-screens/<fonte>/<app>/<tela>`: a moldura de uma tela de app. */
export function AppScreenPage({ source, app, screen }: { source: string; app: string; screen: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const view = useAppScreen(source, app, screen);
  const openItem = useOpenAppItem();
  const data = view.data;
  const back = (
    <Button onClick={() => void navigate({ to: "/app-screens" })}>
      <ArrowLeftIcon aria-hidden className="size-4" /> <span>{t("apps.screens.back")}</span>
    </Button>
  );
  if (view.isError || !data) {
    return (
      <AreaPage nav={<AutomationNav />} title={t("apps.screens.title")} subtitle="">
        <div className="flex flex-col items-start gap-3">
          {back}
          {view.isError ? (
            <p role="alert" className="text-failed flex items-start gap-1.5 text-sm">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="break-words">{view.error.message}</span>
            </p>
          ) : (
            <p role="status" className="av-shimmer text-muted-fg text-sm">{t("apps.loading")}</p>
          )}
        </div>
      </AreaPage>
    );
  }
  return (
    <AreaPage nav={<AutomationNav />} title={data.screen.title} subtitle={data.screen.summary ?? ""}>
      <div className="flex flex-col gap-4">
        <header className="flex flex-wrap items-center gap-2">
          {back}
          <span className="text-muted-fg flex flex-wrap items-center gap-2 text-sm">
            <span>{data.entry.app_name}</span>
            <span className="tabular-nums">{data.entry.version}</span>
            <TrustPill trust={data.entry.trust} />
          </span>
        </header>
        {data.screens.length > 1 && (
          <nav aria-label={t("apps.screens.switch")} className="flex flex-wrap gap-1">
            {data.screens.map((s) => (
              <Button key={s.id} aria-current={s.id === screen ? "page" : undefined} disabled={!!s.error}
                className={cx(s.id === screen && "bg-muted")}
                onClick={() => void navigate({ to: "/app-screens/$source/$app/$screen", params: { source, app, screen: s.id } })}>
                {s.title}
              </Button>
            ))}
          </nav>
        )}
        <p className="text-muted-fg flex items-start gap-1.5 text-xs">
          <ShieldCheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {data.hosts.length > 0
              ? t("apps.screens.canWithLinks", { hosts: data.hosts.join(", ") })
              : t("apps.screens.can")}
          </span>
        </p>
        <div aria-label={t("apps.screens.content")} className="border-line rounded-lg border border-dashed p-4">
          <ScreenRenderer screen={data.screen} hosts={data.hosts} context={data.context} onOpenItem={openItem} />
        </div>
      </div>
    </AreaPage>
  );
}
