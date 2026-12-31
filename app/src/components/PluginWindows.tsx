import { createContext, lazy, Suspense, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { preloadEditor } from "@/lib/preload-editor";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { CalendarIcon, GlobeIcon, ListChecksIcon, NotebookIcon, TimerIcon, type LucideIcon, PencilRulerIcon, PuzzleIcon, FilesIcon, GitBranchIcon, SearchIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { api, type PluginAction } from "@/api";
import { usePlugins } from "@/lib/plugins";
import { useActionHandler } from "@/lib/actions";
import { useUserSettings } from "@/lib/settings-context";
import { isVisible, toolWindows, useLayout } from "@/lib/tool-windows";
import { subscribePluginWindowOpen } from "@/lib/mcp-apps";
import { count } from "@/lib/format";
import type { UserSettings } from "@/lib/user-settings";
import type { PluginNavItem } from "./PluginNav";
import { PluginStack } from "./PluginStack";

export const pluginIcons = {
  list_checks: ListChecksIcon, notebook: NotebookIcon, timer: TimerIcon, calendar: CalendarIcon, puzzle: PuzzleIcon, globe: GlobeIcon,
  pencil_ruler: PencilRulerIcon, files: FilesIcon, git_branch: GitBranchIcon, search: SearchIcon,
};
/** A janela de ferramentas em que a tela aparece: a da direita ou a da esquerda (`side` no manifesto). */
export type PluginWindowId = "plugins" | "pluginsLeft";
const windowOf = (a: PluginAction): PluginWindowId => (a.side === "left" ? "pluginsLeft" : "plugins");
export type PluginStripe = { key: string; window: PluginWindowId; label: string; icon: LucideIcon; selected: boolean; badge: boolean; show: () => void; hide: () => void;
  /** Junta a tela às que já estão abertas na janela; `undefined` quando não há a que juntar. */
  join?: () => void;
  nav: PluginNavItem };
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
function WindowSwitch({ windows, isOpen, toggle }: { windows: PluginScreenEntry[]; isOpen: (a: PluginScreenEntry) => boolean; toggle: (a: PluginScreenEntry) => void }) {
  const { toolWindowStripes } = useUserSettings();
  if (toolWindowStripes || windows.length < 2) return null;
  return (
    <div className="flex gap-1 overflow-auto border-b border-line p-2">
      {windows.map((a) => <Button key={a.key} title={a.title} aria-pressed={isOpen(a)}
        className="shrink-0 aria-pressed:bg-muted" onClick={() => toggle(a)}>{a.label}</Button>)}
    </div>
  );
}

/** O que está gravado pode ter sido mexido à mão ou vir de outra versão. */
const chosenAt = (stored: Partial<Record<PluginWindowId, string[]>> | null, id: PluginWindowId) => (Array.isArray(stored?.[id]) ? stored[id] : []);

export type PluginScreenEntry = PluginAction & { Icon: LucideIcon; plugin: string; /** Alcança arquivos: dela se abre o editor. */ files: boolean; key: string; title: string; nav: PluginNavItem };

/**
 * Uma posição de cada lado do workbench, usada pelas telas autorizadas daquele lado. Abrir uma troca a que estava ali; duas só
 * ficam juntas quando o usuário arrasta o botão de uma para cima da outra (`join`), e seguem juntas até ele fechar uma delas.
 * Guarda só quais estão abertas, nunca o conteúdo delas; sem escolha, abre a primeira. `pluginNav` é a escolha do
 * usuário sobre o menu do topo; sem escolha, ficam lá as telas com `navigation` no manifesto e as que não têm botão na faixa das
 * janelas (ou todas, com as faixas desligadas): sem isso, só a paleta as abriria.
 */
export function usePluginWindows({ pluginNav, toolWindowStripes }: UserSettings, updateSettings: (patch: Partial<UserSettings>) => void) {
  const { data } = usePlugins();
  const [stored, setStored] = usePersistentState<Partial<Record<PluginWindowId, string[]>>>("av.layout.pluginWindows", {});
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
      return { ...a, Icon, plugin: plugin.id, files: !!plugin.approved?.scopes.some((scope) => scope.startsWith("files:")), key, title: plugin.id + " · " + a.label,
        nav: { label: a.label, icon: Icon, onTop: pluginNav[key] ?? byDefault, setOnTop } };
    })), [data, pluginNav, toolWindowStripes, updateSettings]);
  const layout = useLayout();
  const windows = screens.filter((a) => a.window);
  const at = (id: PluginWindowId) => {
    const own = windows.filter((a) => windowOf(a) === id);
    const chosen = chosenAt(stored, id);
    const open = own.filter((a) => chosen.includes(a.key));
    return { own, open: open.length ? open : own.slice(0, 1) };
  };
  const browsing = (["plugins", "pluginsLeft"] as const).some((id) => isVisible(layout, id) && at(id).open.some((a) => a.files));
  useEffect(() => { if (browsing) preloadEditor(); }, [browsing]);
  const show = (a: PluginScreenEntry) => {
    const id = windowOf(a);
    // Já escolhida, sozinha ou junto de outra: a janela volta como estava.
    if (!at(id).open.includes(a)) setStored((current) => ({ ...current, [id]: [a.key] }));
    toolWindows.show(id, { focus: true });
  };
  const join = (a: PluginScreenEntry) => {
    const id = windowOf(a);
    const visible = at(id).open.map((o) => o.key);
    setStored((current) => ({ ...current, [id]: [...visible.filter((key) => key !== a.key), a.key] }));
    toolWindows.show(id, { focus: true });
  };
  const hide = (a: PluginScreenEntry) => {
    const id = windowOf(a);
    const visible = at(id).open.map((o) => o.key);
    // A última fecha a janela e continua escolhida: reabrir a traz de volta.
    if (visible.length < 2) return toolWindows.hide(id);
    setStored((current) => ({ ...current, [id]: chosenAt(current, id).filter((key) => key !== a.key) }));
  };
  useEffect(() => subscribePluginWindowOpen((pluginId) => {
    const target = windows.find((w) => w.plugin === pluginId);
    if (target) show(target);
  }), [windows, stored]);
  useActionHandler("view.togglePluginWindow", () => toolWindows.toggle("plugins", { focus: true }), () => !!at("plugins").own.length);
  useActionHandler("view.togglePluginWindowLeft", () => toolWindows.toggle("pluginsLeft", { focus: true }), () => !!at("pluginsLeft").own.length);
  const panel = (id: PluginWindowId) => {
    const { own, open } = at(id);
    const isOpen = (a: PluginScreenEntry) => open.includes(a);
    return open.length ? (
      <div className="flex h-full min-h-0 flex-col">
        <WindowSwitch windows={own} isOpen={isOpen} toggle={(a) => (isOpen(a) && open.length > 1 ? hide(a) : show(a))} />
        <PluginStack id={id} screens={open} hide={hide}
          render={(a) => <Suspense fallback={null}><Screen pluginId={a.plugin} screenId={a.id} /></Suspense>} />
      </div>
    ) : null;
  };
  return {
    navigation: screens.filter((a) => a.nav.onTop),
    stripes: windows.map((a): PluginStripe => ({
      key: a.key, label: a.title, icon: a.Icon, window: windowOf(a), selected: at(windowOf(a)).open.includes(a), badge: !!a.badge, nav: a.nav,
      show: () => show(a), hide: () => hide(a),
      join: isVisible(layout, windowOf(a)) && !at(windowOf(a)).open.includes(a) ? () => join(a) : undefined,
    })),
    panels: { plugins: panel("plugins"), pluginsLeft: panel("pluginsLeft") },
  };
}
