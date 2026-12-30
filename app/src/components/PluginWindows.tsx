import { createContext, lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarIcon, GlobeIcon, ListChecksIcon, NotebookIcon, TimerIcon, type LucideIcon, PencilRulerIcon, PuzzleIcon, FilesIcon, GitBranchIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { api, type PluginAction } from "@/api";
import { usePlugins } from "@/lib/plugins";
import { useActionHandler } from "@/lib/actions";
import { useUserSettings } from "@/lib/settings-context";
import { toolWindows } from "@/lib/tool-windows";
import { subscribePluginWindowOpen } from "@/lib/mcp-apps";
import { count } from "@/lib/format";
import type { UserSettings } from "@/lib/user-settings";
import type { PluginNavItem } from "./PluginNav";

export const pluginIcons = {
  list_checks: ListChecksIcon, notebook: NotebookIcon, timer: TimerIcon, calendar: CalendarIcon, puzzle: PuzzleIcon, globe: GlobeIcon,
  pencil_ruler: PencilRulerIcon, files: FilesIcon, git_branch: GitBranchIcon,
};
/** A janela de ferramentas em que a tela aparece: a da direita ou a da esquerda (`side` no manifesto). */
export type PluginWindowId = "plugins" | "pluginsLeft";
const windowOf = (a: PluginAction): PluginWindowId => (a.side === "left" ? "pluginsLeft" : "plugins");
export type PluginStripe = { key: string; window: PluginWindowId; label: string; icon: LucideIcon; selected: boolean; badge: boolean; show: () => void; nav: PluginNavItem };
export const PluginStripes = createContext<PluginStripe[]>([]);

const Screen = lazy(() => import("./PluginScreen").then((m) => ({ default: m.PluginScreen })));

/** O contador de uma tela de plugin (`badge` no manifesto), com um pedido só para todos os lugares que o mostram. */
export function usePluginBadge(key: string | undefined): number {
  const [plugin, id] = (key ?? "").split("/");
  const { data } = useQuery({
    queryKey: ["plugin-badge", plugin, id],
    queryFn: async () => (await api.pluginAction(plugin!, id!, undefined, true)).badge ?? null,
    enabled: !!key, refetchInterval: 30_000, retry: false, gcTime: 0,
  });
  return data ?? 0;
}

/** O contador no canto do ícone do menu do topo. */
export function PluginNavBadge({ screen }: { screen: string }) {
  const value = usePluginBadge(screen);
  return value > 0 ? <span className="rounded-pill bg-muted px-1 text-[0.625rem] leading-4 tabular-nums">{badgeText(value)}</span> : null;
}

export const badgeText = (value: number) => (value > 99 ? "99+" : count(value));

/** Sem as barras das janelas, que têm um botão por plugin, a troca entre eles fica na própria janela. */
function WindowSwitch({ windows, selected, show }: { windows: { key: string; title: string; label: string }[]; selected: string; show: (key: string) => void }) {
  const { toolWindowStripes } = useUserSettings();
  if (toolWindowStripes || windows.length < 2) return null;
  return (
    <div className="flex gap-1 overflow-auto border-b border-line p-2">
      {windows.map((a) => <Button key={a.key} title={a.title} aria-pressed={selected === a.key}
        className="shrink-0 aria-pressed:bg-muted" onClick={() => show(a.key)}>{a.label}</Button>)}
    </div>
  );
}

type PluginScreenEntry = PluginAction & { Icon: LucideIcon; plugin: string; key: string; title: string; nav: PluginNavItem };

/**
 * Uma posição de cada lado do workbench, compartilhada pelas telas autorizadas daquele lado, sem persistir conteúdo de plugins. `pluginNav` é a escolha do
 * usuário sobre o menu do topo; sem escolha, ficam lá as telas com `navigation` no manifesto e as que não têm botão na faixa das
 * janelas (ou todas, com as faixas desligadas): sem isso, só a paleta as abriria.
 */
export function usePluginWindows({ pluginNav, toolWindowStripes }: UserSettings, updateSettings: (patch: Partial<UserSettings>) => void) {
  const { data } = usePlugins();
  const [active, setActive] = useState<Partial<Record<PluginWindowId, string>>>({});
  const screens = useMemo(() => (data ?? []).flatMap((plugin) => plugin.status !== "enabled" ? [] :
    (plugin.actions ?? []).filter((a) => a.location === "screen").map((a): PluginScreenEntry => {
      const key = `${plugin.id}/${a.id}`;
      const Icon = pluginIcons[a.icon ?? "puzzle"] ?? PuzzleIcon;
      const byDefault = !!a.navigation || ((!!a.sidebar || !!a.window) && !(toolWindowStripes && a.window));
      const setOnTop = (on: boolean) => {
        const { [key]: _, ...others } = pluginNav;
        // Igual ao padrão, não é escolha: some da preferência.
        updateSettings({ pluginNav: on === byDefault ? others : { ...others, [key]: on } });
      };
      return { ...a, Icon, plugin: plugin.id, key, title: plugin.id + " · " + a.label,
        nav: { label: a.label, icon: Icon, onTop: pluginNav[key] ?? byDefault, setOnTop } };
    })), [data, pluginNav, toolWindowStripes, updateSettings]);
  const windows = screens.filter((a) => a.window);
  const at = (id: PluginWindowId) => {
    const own = windows.filter((a) => windowOf(a) === id);
    return { own, selected: own.find((a) => a.key === active[id]) ?? own[0] };
  };
  const show = (a: PluginScreenEntry) => {
    const id = windowOf(a);
    setActive((current) => ({ ...current, [id]: a.key }));
    toolWindows.show(id, { focus: true });
  };
  useEffect(() => subscribePluginWindowOpen((pluginId) => {
    const target = windows.find((w) => w.plugin === pluginId);
    if (target) show(target);
  }), [windows]);
  useActionHandler("view.togglePluginWindow", () => toolWindows.toggle("plugins", { focus: true }), () => !!at("plugins").selected);
  useActionHandler("view.togglePluginWindowLeft", () => toolWindows.toggle("pluginsLeft", { focus: true }), () => !!at("pluginsLeft").selected);
  const panel = (id: PluginWindowId) => {
    const { own, selected } = at(id);
    return selected ? (
      <div className="flex h-full min-h-0 flex-col">
        <WindowSwitch windows={own} selected={selected.key} show={(key) => setActive((current) => ({ ...current, [id]: key }))} />
        <Suspense fallback={null}><Screen key={selected.key} pluginId={selected.plugin} screenId={selected.id} /></Suspense>
      </div>
    ) : null;
  };
  return {
    navigation: screens.filter((a) => a.nav.onTop),
    stripes: windows.map((a) => ({
      key: a.key, label: a.title, icon: a.Icon, window: windowOf(a), selected: at(windowOf(a)).selected === a, badge: !!a.badge, nav: a.nav,
      show: () => show(a),
    })),
    panels: { plugins: panel("plugins"), pluginsLeft: panel("pluginsLeft") },
  };
}
