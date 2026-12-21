import { useScope, useEffectiveProjects } from "@/lib/workspaces";
// O começo de um chat: o campo, o agent, a pasta e a autonomia. O painel inferior, a tela de chat e a Home usam o
// mesmo formulário; quem chama decide para onde a conversa vai depois do primeiro envio.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useRouterState } from "@tanstack/react-router";
import { Textarea } from "@ui-sdk/react/textarea";
import { AGENT_LABEL, api, type AgentKind, type Autonomy, type Project, type Task } from "@/api";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { askBlock } from "@/lib/autonomy";
import { cx } from "@/lib/cx";
import { useAgents, useChats, useLiveLimits, usePrefetchModels, useProjects, useSubmitTask, useTask } from "@/lib/daemon";
import { useCases } from "@/lib/daemon/cases";
import { basename } from "@/lib/format";
import { projectOf } from "@/lib/projects";
import { useUserSettings } from "@/lib/settings-context";
import type { TurnOptions } from "@/lib/task-chat";
import { useContextDraft } from "./ContextChips";
import { ComposerLine, LineAutonomy, LineSelect } from "./ComposerLine";
import { AttachButton, MESSAGE_FIELD, MessageBox, SendButton, TurnOptionsButton, useAttachmentDraft, useFileMention, useHistoryKeys, useOpeningBot } from "./ComposerParts";
import { AgentFace } from "./TaskFace";

export interface Folder {
  key: string;
  label: string;
  path: string;
}

/** As pastas do chamado aberto na tela: a dele e, se a etapa atual tiver subpasta, a da etapa (o daemon recusa a que
 * ainda não existe). */
export function caseFolders(
  pathname: string,
  board: { settings: { stages: { id: string; folder: string }[] }; cases: { id: string; path: string | null; stage: string; folder_missing: boolean }[] } | undefined,
  label: (key: "case" | "stage", name: string) => string,
): Folder[] {
  const id = /^\/cases\/([^/]+)/.exec(pathname)?.[1];
  const item = id ? board?.cases.find((c) => c.id === id) : undefined;
  if (!item?.path || item.folder_missing) return [];
  const sep = item.path.includes("\\") && !item.path.includes("/") ? "\\" : "/";
  const out: Folder[] = [{ key: "case", label: label("case", basename(item.path)), path: item.path }];
  const sub = board?.settings.stages.find((s) => s.id === item.stage)?.folder;
  if (sub) out.push({ key: "case-stage", label: label("stage", sub), path: `${item.path.replace(/[\\/]+$/, "")}${sep}${sub}` });
  return out;
}

/** Onde abrir um terminal: a pasta do chamado aberto (e a da etapa), a da tarefa aberta (ou a worktree dela) e as dos
 * projetos. */
export function useFolders(keep?: { id?: string; path?: string | null }): Folder[] {
  const { t } = useTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const taskId = /^\/tasks\/([^/]+)/.exec(pathname)?.[1] ?? "";
  const task = useTask(taskId).data;
  const scope = useScope();
  const projects = useProjects().data ?? [];
  const onCase = pathname.startsWith("/cases/");
  const board = useCases(onCase).data;
  const folders: Folder[] = onCase
    ? caseFolders(pathname, board, (key, name) => t(key === "case" ? "panel.caseFolder" : "panel.caseStageFolder", { name }))
    : [];
  if (task) {
    const dir = task.worktree?.state === "active" ? task.worktree.dir : task.cwd;
    folders.push({ key: "task", label: t("panel.taskFolder", { name: basename(dir) }), path: dir });
  }
  for (const project of projects) {
    if (!scope.includes(project.id) && project.id !== keep?.id && project.path !== keep?.path) continue;
    if (!folders.some((f) => f.path === project.path)) {
      folders.push({ key: project.id, label: project.name, path: project.path });
    }
  }
  return folders;
}

export interface NewChatHeadingContext {
  agent: AgentKind;
  agentOk: boolean;
  project: Project | null;
  folder: Folder | undefined;
}

export type OwnChatInput = { agent: AgentKind; prompt: string; cwd: string; autonomy: Autonomy; model?: string; effort?: string; attachments?: string[] };

export function NewChatForm({ onStarted, projectId, heading, className, showOptions = true, prominent = false, input, own }: {
  onStarted: (task: Task) => void;
  /** O projeto em foco (a rota de onde o chat foi aberto): vale até você escolher outra pasta. */
  projectId?: string;
  /** Título acima do campo; sem ele, a dica de que chats ficam fora do quadro. */
  heading?: ReactNode | ((ctx: NewChatHeadingContext) => ReactNode);
  className?: string;
  showOptions?: boolean;
  /** Destaque do campo quando o formulário é o centro da tela (ex.: `#/chat`). */
  prominent?: boolean;
  input?: { prompt: string; setPrompt: (value: string) => void };
  /** Conversa que nasce ligada a outra coisa (um chamado): as pastas possíveis, a primeira é a sugerida, e o envio. */
  own?: { folders: Folder[]; send: (input: OwnChatInput) => Promise<Task> };
}) {
  const { t } = useTranslation();
  const settings = useUserSettings();
  const agents = (useAgents().data ?? []).filter((agent) => agent.available);
  const submit = useSubmitTask();
  const prefetchModels = usePrefetchModels();
  const [agent, setAgent] = usePersistentState<AgentKind>("av.chatAgent", settings.agent);
  const [remembered, remember] = usePersistentState<string | null>("av.chatFolder", null);
  const [picked, setPicked] = useState<string | null>(null);
  const open = useFolders({ id: projectId, path: picked });
  const folders = own?.folders ?? open;
  const focused = projectId ? folders.find((f) => f.key === projectId)?.path : undefined;
  const chosen = picked ?? (own ? null : focused ?? remembered);
  const [sending, setSending] = useState(false);
  const setChosen = (path: string) => {
    setPicked(path);
    if (!own) remember(path);
  };
  // `null`: segue o padrão do projeto da pasta, senão a preferência do app (como o Delegar).
  const [chosenAutonomy, setAutonomy] = useState<Autonomy | null>(null);
  const [draftPrompt, setDraftPrompt] = useState("");
  const { prompt, setPrompt } = input ?? { prompt: draftPrompt, setPrompt: setDraftPrompt };
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<TurnOptions>({});
  const draft = useAttachmentDraft((file) => api.uploadPendingAttachment(file));
  // O ↑ traz os pedidos dos chats recentes.
  const recent = useChats(true, useScope().param).data ?? [];
  const history = [...new Set(recent.map((chat) => chat.prompt.trim()).filter(Boolean))];
  const keys = useHistoryKeys(history, prompt, setPrompt);
  const folder = folders.find((f) => f.path === chosen) ?? folders[0];
  // Fixe o destino quando o rascunho começar, mesmo que a pasta tenha sido sugerida.
  if (prompt && folder && !picked) setPicked(folder.path);
  const projects = useEffectiveProjects();
  const project = folder ? projectOf(folder.path, projects) : null;
  const autonomy = chosenAutonomy ?? project?.defaults?.autonomy ?? settings.autonomy;
  // O teto das sessões vivas e os bots só importam ao escrever: pede ao daemon quando o formulário é usado, não ao
  // abrir a Home.
  const [engaged, setEngaged] = useState(false);
  // `@bot` na primeira mensagem: a conversa abre e o pedido vai ao bot (`useOpeningBot`).
  const bot = useOpeningBot(prompt, engaged);
  const context = useContextDraft(project?.id);
  const mention = useFileMention(project?.id, prompt, setPrompt, undefined, bot.bots, context);
  const agentOk = agents.some((a) => a.kind === agent);
  const liveSessions = useLiveLimits(agent === "claude_code" && engaged).sessions;
  const canSend = !!folder && agentOk && prompt.trim() !== "" && !context.busy && !submit.isPending && !sending && !draft.uploading;

  const send = async () => {
    if (!canSend || !folder) return;
    setError(null);
    if (bot.asked && context.hasItems) {
      setError(t("context.bot"));
      return;
    }
    if (bot.asked && draft.ready.length > 0) {
      setError(t("bots.mention.noAttachments"));
      return;
    }
    setSending(true);
    try {
      const request: OwnChatInput = {
        agent,
        prompt: context.hasItems ? await context.resolve(bot.opening) : bot.opening,
        cwd: folder.path,
        autonomy,
        ...(options.model ? { model: options.model } : {}),
        ...(options.effort ? { effort: options.effort } : {}),
        ...(draft.ready.length ? { attachments: draft.ready.map((a) => a.name) } : {}),
      };
      const task = await (own ? own.send(request) : submit.mutateAsync({ ...request, chat: true }));
      context.clear();
      await bot.ask(task);
      onStarted(task);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };
  const shownError = error ?? draft.error;

  return (
    <form
      aria-label={t("panel.newChat")}
      className={cx("mx-auto flex w-full flex-col gap-2", className ?? "h-full max-w-4xl overflow-y-auto p-4")}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onFocusCapture={() => setEngaged(true)}
      onPointerDownCapture={() => setEngaged(true)}
      onDragOver={draft.onDragOver}
      onDrop={draft.onDrop}
    >
      {typeof heading === "function"
        ? heading({ agent, agentOk, project: project ?? null, folder })
        : (heading ?? <p className="text-muted-fg my-auto text-center text-xs">{t("panel.chatHint")}</p>)}
      <MessageBox
        draft={draft}
        label={t("panel.chatPrompt")}
        error={shownError}
        prominent={prominent}
        start={
          <>
            <AttachButton draft={draft} />
            {mention.picker}
          </>
        }
        end={
          <>
            {showOptions && <TurnOptionsButton
              agent={agentOk ? agent : null}
              base={{ autonomy, model: null, effort: null }}
              options={options}
              setOptions={setOptions}
              others={agents.map((a) => a.kind).filter((kind) => kind !== agent)}
              onAgentChange={(next, turn) => {
                setAgent(next);
                setOptions(turn);
              }}
            />}
            <SendButton disabled={!canSend} label={t("panel.chatSend")} title={t("task.composer.sendHint")} />
          </>
        }
      >
        {context.chips}
        <Textarea
          readOnly={context.busy}
          autoResize
          submitShortcut="enter"
          value={prompt}
          ref={mention.ref}
          onValueChange={(value) => {
            mention.detect(value);
            keys.onChange(value);
          }}
          onBlur={mention.onBlur}
          onKeyDown={keys.onKeyDown}
          onPaste={draft.onPaste}
          placeholder={t("panel.chatPlaceholder")}
          className={cx(MESSAGE_FIELD, prominent && "min-h-16 px-4 pt-3.5 pb-1.5")}
        />
      </MessageBox>
      {bot.hint}
      <ComposerLine>
        <LineSelect
          label={t("chat.agent")}
          value={agentOk ? agent : null}
          items={agents.map((a) => ({ value: a.kind, label: AGENT_LABEL[a.kind] }))}
          icon={agentOk ? <AgentFace agent={agent} size="xs" /> : undefined}
          placeholder={t("delegate.agent")}
          onChange={(value) => {
            setAgent(value as AgentKind);
            prefetchModels(value as AgentKind);
            // Modelo e esforço são do catálogo de cada CLI.
            setOptions({});
          }}
        />
        <LineSelect
          label={t("panel.folder")}
          title={folder?.path}
          value={folder?.path ?? null}
          items={folders.map((f) => ({ value: f.path, label: f.label }))}
          placeholder={t("delegate.chooseProject")}
          onChange={setChosen}
        />
        <LineAutonomy value={autonomy} onChange={setAutonomy} askBlocked={askBlock({ agent, liveSessions })} />
      </ComposerLine>
    </form>
  );
}

