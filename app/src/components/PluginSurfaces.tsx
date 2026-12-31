import { NewChatForm } from "./NewChatForm";
import { panel } from "@/lib/bottom-panel";
import { projectOf } from "@/lib/projects";
import { useProjects } from "@/lib/daemon";
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { MenuItem } from "@ui-sdk/react/menu";
import { ActionMenu, copyText } from "./menus/ActionMenu";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { Input } from "@ui-sdk/react/input";
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import { api, type PluginPanelData, type PluginSurface } from "@/api";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronRightIcon } from "lucide-react";
import { asQuote } from "@/lib/quote";
import { count } from "@/lib/format";
import { cx } from "@/lib/cx";
import type { WorkspaceUpdate } from "@/lib/task-workspace";
import { usePlugins } from "@/lib/plugins";
import { PluginPanel, surfaceKey, type PanelContext } from "./PluginActions";
import { ComposeContext, type ComposeTarget } from "./PluginCompose";
import { pluginIcons } from "./PluginWindows";

export function useContributions(location: PluginSurface, enabled = true) {
  const plugins = usePlugins(enabled);
  return useMemo(() => (enabled ? plugins.data ?? [] : []).flatMap((p) => p.status !== "enabled" ? [] :
    (p.actions ?? []).filter((a) => a.location === location).map((a) => ({
      ...a, plugin: p.id, key: `plugin.${p.id}/${a.id}` as const, Icon: pluginIcons[a.icon ?? "puzzle"],
      screen: p.actions?.find((s) => s.location === "screen")?.id,
    }))), [plugins.data, enabled, location]);
}

export type PluginContribution = ReturnType<typeof useContributions>[number];
type Item = PluginContribution;

/** `live`: relê de tempos em tempos. Desligado com um painel aberto, para não trocar o que a pessoa está preenchendo. */
function useSurface(item: Item, context: PanelContext, task?: string, open = true, live = !open) {
  return useQuery({
    queryKey: surfaceKey(item.plugin, item.id, task, context.project_id, context.surface),
    queryFn: () => api.pluginAction(item.plugin, item.id, task, true, undefined, context),
    enabled: open || !!item.badge,
    refetchInterval: live ? 30_000 : false,
    refetchOnWindowFocus: live,
    retry: false, gcTime: 0,
  });
}

function hasPanelContent(data: PluginPanelData | undefined): boolean {
  if (!data) return false;
  return Boolean(
    data.text?.trim()
    || Object.keys(data.fields ?? {}).length > 0
    || (data.blocks && data.blocks.length > 0)
    || data.badge != null,
  );
}

export function PluginWidget({ item }: { item: Item }) {
  const { t } = useTranslation();
  const panel = useSurface(item, { surface: "dashboard" }, undefined, true, true);
  return <section aria-label={item.label} className="min-w-0 space-y-3 rounded-lg border border-line bg-surface p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold">
        <item.Icon aria-hidden className="size-4 shrink-0 text-primary" />{item.label}
      </h2>
      {item.screen && <Link className="text-xs text-primary" to="/plugins/$pluginId/$screenId"
        params={{ pluginId: item.plugin, screenId: item.screen }}>{t("plugins.seeAll")}</Link>}
    </div>
    {panel.data && <PluginPanel plugin={item.plugin} action={item.id} data={panel.data} screen context={{ surface: "dashboard" }} />}
    {panel.isError && <p className="text-failed">{panel.error.message || t("plugins.loadError")}</p>}
  </section>;
}

type ChatProps = ComposeTarget & { task?: string; project?: string };
export function PluginChat(props: ChatProps) {
  const items = useContributions("chat");
  return items.map((item) => <DrawerSurface key={item.key} item={item} surface="chat" {...props} />);
}

/** Botões/badges no cabeçalho da conversa (`chat_header`). */
export function PluginChatHeader(props: ChatProps & { task: string }) {
  const items = useContributions("chat_header");
  return items.map((item) => <DrawerSurface key={item.key} item={item} surface="chat_header" {...props} />);
}

/** Botões na barra do campo de envio (`composer_toolbar`). */
export function PluginComposerToolbar(props: ChatProps) {
  const items = useContributions("composer_toolbar");
  return items.map((item) => <DrawerSurface key={item.key} item={item} surface="composer_toolbar" compact {...props} />);
}

function DrawerSurface({ item, surface, compact = false, task, project, insert, submit }: ChatProps & {
  item: Item;
  surface: "chat" | "chat_header" | "composer_toolbar";
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const context: PanelContext = { surface, project_id: task ? undefined : project };
  const panel = useSurface(item, context, task, open);
  const badge = item.badge ? panel.data?.badge : null;
  return <Drawer side="right" open={open} onOpenChange={setOpen}>
    <DrawerTrigger type="button" title={item.label} aria-label={item.label}
      className={cx(
        "flex max-w-full items-center gap-1.5 text-sm",
        compact
          ? "text-muted-fg hover:text-fg size-8 justify-center border-transparent bg-transparent p-0 shadow-none"
          : (!task || badge != null) && "w-fit px-3",
      )}>
      <item.Icon aria-hidden className="size-4 shrink-0 text-primary" />
      {!compact && !task && <span className="truncate">{item.label}</span>}
      {badge != null && <span className="shrink-0 rounded-pill bg-primary/10 px-1.5 text-xs text-primary tabular-nums">{count(badge)}</span>}
    </DrawerTrigger>
    <DrawerBackdrop className="bg-fg/15" />
    <DrawerContent className="h-dvh w-[min(100vw,26rem)] max-w-full overflow-x-hidden overflow-y-auto bg-bg p-4 text-left text-fg">
      <div className="mb-4 flex items-center justify-between gap-2">
        <DrawerTitle>{item.label}</DrawerTitle>
        <DrawerClose>{t("shortcuts.close")}</DrawerClose>
      </div>
      {panel.isError && <p className="text-failed">{panel.error.message || t("plugins.loadError")}</p>}
      {panel.data && <ComposeContext.Provider value={{ insert: (value) => { insert(value); setOpen(false); }, submit }}>
        <PluginPanel plugin={item.plugin} action={item.id} task={task} data={panel.data} screen context={context}
          dismiss={() => setOpen(false)} />
      </ComposeContext.Provider>}
    </DrawerContent>
  </Drawer>;
}

/** Pílulas de contexto acima do campo de envio (`composer_chip`). */
export function PluginComposerChips(props: ChatProps) {
  const items = useContributions("composer_chip");
  if (!items.length) return null;
  return <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2 empty:hidden">
    {items.map((item) => <ComposerChipItem key={item.key} item={item} {...props} />)}
  </div>;
}

function ComposerChipItem({ item, task, project, insert, submit }: ChatProps & { item: Item }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const context: PanelContext = { surface: "composer_chip", project_id: task ? undefined : project };
  const panel = useSurface(item, context, task, true, !open);
  // Aberto, o painel fica até a pessoa fechar, mesmo que a interação o esvazie.
  if (!open && !panel.isError && !hasPanelContent(panel.data)) return null;
  const label = panel.data?.text?.trim() || item.label;
  const badge = item.badge ? panel.data?.badge : null;
  return <Drawer side="right" open={open} onOpenChange={setOpen}>
    <DrawerTrigger type="button" title={item.label} aria-label={item.label}
      className="border-line bg-muted/60 text-fg hover:bg-muted inline-flex h-6 max-w-60 items-center gap-1.5 rounded-pill border px-2 text-xs shadow-none">
      <item.Icon aria-hidden className="size-3 shrink-0 text-primary" />
      <span className="min-w-0 truncate">{label}</span>
      {badge != null && <span className="shrink-0 rounded-pill bg-primary/15 px-1 text-[11px] text-primary tabular-nums">{count(badge)}</span>}
    </DrawerTrigger>
    <DrawerBackdrop className="bg-fg/15" />
    <DrawerContent className="h-dvh w-[min(100vw,26rem)] max-w-full overflow-x-hidden overflow-y-auto bg-bg p-4 text-left text-fg">
      <div className="mb-4 flex items-center justify-between gap-2">
        <DrawerTitle>{item.label}</DrawerTitle>
        <DrawerClose>{t("shortcuts.close")}</DrawerClose>
      </div>
      {panel.isError && <p className="text-failed">{panel.error.message || t("plugins.loadError")}</p>}
      {panel.data && <ComposeContext.Provider value={{ insert: (value) => { insert(value); setOpen(false); }, submit }}>
        <PluginPanel plugin={item.plugin} action={item.id} task={task} data={panel.data} screen context={context}
          dismiss={() => setOpen(false)} />
      </ComposeContext.Provider>}
    </DrawerContent>
  </Drawer>;
}

/** Faixas discretas no topo da conversa (`chat_banner`), visíveis só quando o plugin devolve conteúdo. */
export function PluginChatBanner(props: ChatProps & { task: string }) {
  const items = useContributions("chat_banner");
  if (!items.length) return null;
  return <div className="flex flex-col gap-1.5 empty:hidden">
    {items.map((item) => <ChatBannerItem key={item.key} item={item} {...props} />)}
  </div>;
}

function ChatBannerItem({ item, task, insert, submit }: ChatProps & { item: Item; task: string }) {
  const context: PanelContext = { surface: "chat_banner" };
  const panel = useSurface(item, context, task, true, true);
  if (!panel.data || !hasPanelContent(panel.data)) return null;
  return <div role="status" aria-label={item.label}
    className="border-line bg-muted/50 flex min-w-0 items-start gap-2 rounded-md border px-3 py-1.5 text-xs">
    <item.Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />
    <div className="min-w-0 flex-1">
      <ComposeContext.Provider value={{ insert, submit }}>
        <PluginPanel plugin={item.plugin} action={item.id} task={task} data={panel.data} screen context={context} />
      </ComposeContext.Provider>
    </div>
  </div>;
}

/** Seções dobráveis na barra lateral direita (`task_details`). */
export function PluginTaskDetails({ task }: { task: string }) {
  const items = useContributions("task_details");
  return items.map((item) => <TaskDetailsItem key={item.key} item={item} task={task} />);
}

function TaskDetailsItem({ item, task }: { item: Item; task: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const context: PanelContext = { surface: "task_details" };
  const panel = useSurface(item, context, task, open, true);
  const badge = item.badge ? panel.data?.badge : undefined;
  return <section aria-label={item.label}>
    <Collapsible open={open} onOpenChange={setOpen}>
      <h3>
        <CollapsibleTrigger className="text-muted-fg hover:text-fg hover:bg-[var(--av-hover-surface)] group flex h-auto min-h-7 w-full justify-start gap-2 rounded-sm border-0 bg-transparent px-1 text-[11px] font-semibold tracking-wider whitespace-normal uppercase shadow-none text-start">
          <item.Icon aria-hidden className="size-3.5 shrink-0 opacity-80" />
          {item.label}
          <span className="text-muted-fg ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-1 text-xs font-normal tracking-normal normal-case tabular-nums">
            {badge != null ? count(badge) : null}
          </span>
          <ChevronRightIcon aria-hidden className="text-muted-fg size-3.5 shrink-0 group-aria-expanded:rotate-90" />
        </CollapsibleTrigger>
      </h3>
      <CollapsiblePanel>
        <div className="flex flex-col gap-2 pt-2">
          {panel.isError && <p className="text-failed text-xs">{panel.error.message || t("plugins.loadError")}</p>}
          {panel.data && <PluginPanel plugin={item.plugin} action={item.id} task={task} data={panel.data} screen context={context} />}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  </section>;
}

/** Página própria do plugin em Configurações (`settings_section`). */
export function PluginSettingsSection({ item }: { item: Item }) {
  const { t } = useTranslation();
  const context: PanelContext = { surface: "settings_section" };
  const panel = useSurface(item, context, undefined, true);
  return <section aria-label={item.label} className="min-w-0 space-y-3">
    {panel.isError && <p role="alert" className="text-failed text-sm">{panel.error.message || t("plugins.loadError")}</p>}
    {panel.data && <PluginPanel plugin={item.plugin} action={item.id} data={panel.data} screen context={context} />}
  </section>;
}

type Capture = { item: Item; text: string };
const Messages = createContext<{ items: Item[]; capture: (value: Capture) => void } | null>(null);

const Draft = createContext<{ cwd: string; quote?: (text: string) => void }>({ cwd: "" });

// Não invalida as mensagens já renderizadas a cada tecla no campo de resposta.
export function MessageDraft({ cwd, update, children }: {
  cwd: string; update?: WorkspaceUpdate; children: ReactNode;
}) {
  const latest = useRef(update);
  latest.current = update;
  const editable = !!update;
  const value = useMemo(() => ({
    cwd,
    quote: editable ? (text: string) => latest.current?.((state) => ({
      ...state, message: [state.message.trimEnd(), asQuote(text)].filter(Boolean).join("\n\n") + "\n\n",
    })) : undefined,
  }), [cwd, editable]);
  return <Draft.Provider value={value}>{children}</Draft.Provider>;
}

/** A pasta da conversa e `quote`, que põe um texto no campo como citação; sem ele, a conversa não aceita mensagem. */
export const useMessageDraft = () => useContext(Draft);

/** As ações dos plugins para um texto da conversa, como itens de menu. */
export function useCaptureItems(text: string) {
  const actions = useContext(Messages);
  return actions?.items.map((item) => <MenuItem key={item.key} onSelect={() => actions.capture({ item, text })}>
    <item.Icon aria-hidden className="size-3.5" />{item.label}
  </MenuItem>);
}

export function MessageMenu({ text, children }: { text: string; children: ReactNode }) {
  const captures = useCaptureItems(text);
  const draft = useContext(Draft);
  const [chat, setChat] = useState<string>();
  return <>
    {chat !== undefined && <ChatFromMessage text={chat} cwd={draft.cwd} close={() => setChat(undefined)} />}
    <ActionMenu target={{ kind: "message", text, ...draft, copy: copyText, chat: () => setChat(text) }}
      extra={captures}>
      {children}
    </ActionMenu>
  </>;
}

export function ChatFromMessage({ text, cwd, close }: { text: string; cwd: string; close: () => void }) {
  const { t } = useTranslation();
  const [prompt, setPrompt] = useState(text);
  const project = projectOf(cwd, useProjects().data ?? []);
  return <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
    <DialogBackdrop />
    <DialogContent className="modal-lg">
      <DialogTitle>{t("contextMenu.chat")}</DialogTitle>
      <NewChatForm input={{ prompt, setPrompt }} projectId={project?.id}
        onStarted={(task) => { close(); panel.openChat(task.id); }} />
    </DialogContent>
  </Dialog>;
}

const TurnFooters = createContext<{ items: Item[]; run: (item: Item, text: string) => void } | null>(null);

/** O daemon recusa um valor de interação maior que isto, em bytes. */
const MAX_VALUE_BYTES = 4096;

function clipBytes(text: string) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= MAX_VALUE_BYTES) return text;
  // `stream` deixa de fora o caractere cortado ao meio.
  return new TextDecoder().decode(bytes.subarray(0, MAX_VALUE_BYTES), { stream: true });
}

export function TurnFooterButtons({ text }: { text: string }) {
  const actions = useContext(TurnFooters);
  return actions?.items.map((item) => <Button key={item.key} aria-label={item.label} title={item.label}
    className="size-7 border-transparent bg-transparent p-0 text-muted-fg shadow-none hover:text-primary"
    onClick={() => actions.run(item, text)}><item.Icon aria-hidden className="size-3.5" /></Button>);
}

export function MessageButtons({ text }: { text: string }) {
  const actions = useContext(Messages);
  return actions?.items.map((item) => <Button key={item.key} aria-label={item.label} title={item.label}
    className="size-7 border-transparent bg-transparent p-0 text-muted-fg shadow-none hover:text-primary"
    onClick={() => actions.capture({ item, text })}><item.Icon aria-hidden className="size-3.5" /></Button>);
}

export function MessageActions({ task, children }: { task?: string; children: ReactNode }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const items = useContributions("message", !!task);
  const footerItems = useContributions("turn_footer", !!task);
  const [draft, setDraft] = useState<Capture>();
  const { mutate: runFooter } = useMutation({
    mutationFn: ({ item, text }: Capture) => api.pluginAction(item.plugin, item.id, task, false,
      { id: item.id, values: { text: clipBytes(text) } }, { surface: "turn_footer" }),
    onSuccess: (panel, { item }) => {
      for (const name of ["plugin-screen", "plugin-surface", "plugin-badge"])
        void client.invalidateQueries({ queryKey: [name, item.plugin] });
      toast.success(panel.text || item.label);
    },
    onError: (err: Error) => toast.error(err.message || t("plugins.loadError")),
  });
  const value = useMemo(() => items.length ? { items, capture: setDraft } : null, [items]);
  const footerValue = useMemo(() => footerItems.length
    ? { items: footerItems, run: (item: Item, text: string) => runFooter({ item, text }) }
    : null, [footerItems, runFooter]);
  return <Messages.Provider value={value}>
    <TurnFooters.Provider value={footerValue}>
      {children}
      {task && draft && items.some((i) => i.key === draft.item.key) &&
        <CaptureDialog {...draft} task={task} close={() => setDraft(undefined)} />}
    </TurnFooters.Provider>
  </Messages.Provider>;
}

function CaptureDialog({ item, text, task, close }: Capture & { task: string; close: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [title, setTitle] = useState(Array.from(text.trim().split("\n")[0].replace(/\p{Cc}/gu, " ")).slice(0, 32).join(""));
  const [description, setDescription] = useState(text.slice(0, 1024));
  const tooLong = new TextEncoder().encode(title.trim()).length > 128;
  const save = useMutation({
    mutationFn: () => api.pluginAction(item.plugin, item.id, task, false,
      { id: "capture", values: { title, description } }, { surface: "message" }),
    onSuccess: (panel) => {
      for (const name of ["plugin-screen", "plugin-surface", "plugin-badge"])
        void client.invalidateQueries({ queryKey: [name, item.plugin] });
      toast.success(panel.text || t("plugins.captured"));
      close();
    },
  });
  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogBackdrop />
    <DialogContent className="modal-md max-h-[90dvh] space-y-3 overflow-y-auto">
      <DialogTitle>{item.label}</DialogTitle>
      <label className="grid gap-1">{t("plugins.captureTitle")}
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={128} />
      </label>
      <label className="grid gap-1">{t("plugins.captureExcerpt", { plugin: item.plugin })}
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={6} maxLength={1024} />
      </label>
      {tooLong && <p role="alert" className="text-failed">{t("plugins.titleLimit")}</p>}
      {save.isError && <p role="alert" className="text-failed">{save.error.message}</p>}
      <div className="flex justify-end gap-2">
        <DialogClose>{t("shortcuts.close")}</DialogClose>
        <Button className="bg-primary text-primary-fg"
          onClick={() => save.mutate()} disabled={save.isPending || tooLong || !title.trim()}>{t("plugins.captureSave")}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
