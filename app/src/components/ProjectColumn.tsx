import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@ui-sdk/react/button";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { ArrowUpRightIcon, MessageSquarePlusIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import { AGENT_LABEL, type Project } from "@/api";
import { cx } from "@/lib/cx";
import { useProjectChats, useProjectConversations, useTask } from "@/lib/daemon";
import { openConversations } from "@/lib/project-conversation";
import { showInColumn, updateColumn, useColumnState, type ColumnConversation } from "@/lib/project-column";
import { useProjectSessions } from "@/lib/sessions";
import { projectOf } from "@/lib/projects";
import { useProjects } from "@/lib/daemon";
import { taskName } from "@/lib/task-name";
import { ChatView } from "./ChatView";
import { LineSelect } from "./ComposerLine";
import { NewChatForm } from "./NewChatForm";
import { SessionView } from "./SessionView";

const ghost = "text-muted-fg h-auto border-transparent bg-transparent px-1.5 py-1 text-xs shadow-none";

const valueOf = (open: ColumnConversation) => open.kind === "chat" ? `chat:${open.taskId}` : `session:${open.agent}:${open.sessionId}`;

/**
 * A coluna da esquerda da tela do projeto: o resumo (`overview`) ou uma conversa do projeto, lado a lado com o
 * editor. O alternador fica no topo, com o botão de recolher; a escolha fica lembrada por projeto.
 */
export function ProjectColumn({ project, overview }: { project: Project; overview: ReactNode }) {
  const { t } = useTranslation();
  const state = useColumnState(project.id);
  return (
    <section aria-label={t("projectColumn.label")} className="grid h-full min-h-0 min-w-0 grid-rows-[max-content_minmax(0,1fr)]">
      <div className="border-line flex items-center gap-2 border-b px-3 py-1.5">
        <SegmentedControl
          aria-label={t("projectColumn.show")}
          value={state.view}
          onValueChange={(view) => (view === "overview" || view === "conversation")
            && updateColumn(project.id, (s) => ({ ...s, view }))}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="overview">{t("projectColumn.overview")}</SegmentedControlItem>
          <SegmentedControlItem value="conversation">{t("projectColumn.conversation")}</SegmentedControlItem>
        </SegmentedControl>
        <Button
          className={cx(ghost, "ms-auto")}
          aria-label={t("projectColumn.collapse")}
          title={t("projectColumn.collapse")}
          onClick={() => updateColumn(project.id, (s) => ({ ...s, collapsed: true }))}
        >
          <PanelLeftCloseIcon aria-hidden className="size-4" />
        </Button>
      </div>
      {state.view === "overview" ? overview : <ColumnConversationPane project={project} open={state.open} />}
    </section>
  );
}

/** A coluna recolhida: uma faixa estreita com o botão que a mostra de novo. */
export function CollapsedColumn({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  return (
    <div className="border-line flex h-full flex-col items-center border-e py-1.5">
      <Button
        className={ghost}
        aria-label={t("projectColumn.expand")}
        title={t("projectColumn.expand")}
        onClick={() => updateColumn(projectId, (s) => ({ ...s, collapsed: false }))}
      >
        <PanelLeftOpenIcon aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

function ColumnConversationPane({ project, open }: { project: Project; open: ColumnConversation | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const chats = useProjectChats(project.id).data ?? [];
  const conversations = useProjectConversations(project.id).data ?? [];
  const projects = useProjects().data ?? [];
  const sessions = useProjectSessions().data?.sessions ?? [];
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: { value: string; label: string; open: ColumnConversation }[] = [];
    for (const task of [...openConversations(conversations), ...chats]) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      out.push({ value: `chat:${task.id}`, label: taskName(task), open: { kind: "chat", taskId: task.id } });
    }
    for (const session of sessions) {
      if (!session.cwd || projectOf(session.cwd, projects)?.id !== project.id) continue;
      const entry: ColumnConversation = { kind: "session", agent: session.agent, sessionId: session.id };
      out.push({ value: valueOf(entry), label: `${session.title || t("session.untitled")} · ${AGENT_LABEL[session.agent]}`, open: entry });
    }
    return out;
  }, [conversations, chats, sessions, projects, project.id, t]);
  const current = open ? valueOf(open) : null;
  const full = () => {
    if (open?.kind === "chat") void navigate({ to: "/chat/$taskId", params: { taskId: open.taskId }, search: (s) => s });
    else if (open?.kind === "session") void navigate({ to: "/sessions/$agent/$sessionId", params: { agent: open.agent, sessionId: open.sessionId }, search: (s) => s });
  };

  return (
    <div className="grid min-h-0 min-w-0 grid-rows-[max-content_minmax(0,1fr)]">
      <div className="border-line flex min-w-0 items-center gap-1 border-b px-3 py-1">
        {items.length > 0 && (
          <LineSelect
            label={t("projectColumn.pick")}
            value={current && items.some((item) => item.value === current) ? current : null}
            placeholder={t("projectColumn.pickPlaceholder")}
            items={items.map(({ value, label }) => ({ value, label }))}
            onChange={(value) => {
              const found = items.find((item) => item.value === value);
              if (found) showInColumn(project.id, found.open);
            }}
          />
        )}
        <div className="ms-auto flex items-center gap-1">
          {open && (
            <Button className={ghost} onClick={() => showInColumn(project.id, null)}>
              <MessageSquarePlusIcon aria-hidden className="size-3.5" /> {t("projectColumn.new")}
            </Button>
          )}
          {open && (
            <Button className={ghost} aria-label={t("projectColumn.full")} title={t("projectColumn.full")} onClick={full}>
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </Button>
          )}
        </div>
      </div>
      {open?.kind === "chat" ? <ColumnChat key={open.taskId} taskId={open.taskId} />
        : open?.kind === "session" ? <SessionView key={valueOf(open)} embedded agent={open.agent} sessionId={open.sessionId} />
        : (
          <div className="min-h-0 overflow-y-auto p-4">
            <NewChatForm
              projectId={project.id}
              className="max-w-none p-0"
              onStarted={(task) => showInColumn(project.id, { kind: "chat", taskId: task.id })}
            />
          </div>
        )}
    </div>
  );
}

function ColumnChat({ taskId }: { taskId: string }) {
  const { t } = useTranslation();
  const task = useTask(taskId);
  if (task.isPending) return null;
  if (!task.data) return <p role="status" className="text-muted-fg p-4 text-sm">{t("panel.chatGone")}</p>;
  return <ChatView task={task.data} />;
}
