// As conversas de uma etapa. Cada uma nasce com o que as etapas anteriores deixaram (o daemon monta esse contexto).
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PlusIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Toggle } from "@ui-sdk/react/toggle";
import type { CaseSettings, CaseStageState, CaseView } from "@/api";
import { ChatView } from "@/components/ChatView";
import { NewChatForm, type Folder } from "@/components/NewChatForm";
import { Requirements } from "@/components/Requirements";
import { fillPrompt } from "@/lib/cases";
import { useProjects, useTask } from "@/lib/daemon";
import { useCaseContext, useOpenCaseChat } from "@/lib/daemon/cases";
import { ConversationRuns } from "@/components/workflows/ConversationRuns";
import { WorkflowRequests } from "@/components/workflows/WorkflowRequests";

export function CaseChats({ item, stage, settings }: { item: CaseView; stage: CaseStageState; settings: CaseSettings }) {
  const { t } = useTranslation();
  const chats = item.runs.filter((run) => run.kind === "chat" && run.stage === stage.id).reverse();
  // `null`: conversa nova; `undefined`: a mais recente, ou uma nova se não há nenhuma.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const open = picked === undefined ? chats[0]?.target ?? null : picked;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5">
      {chats.length > 0 && (
        <div role="group" aria-label={t("cases.chat.list")} className="flex flex-wrap gap-1">
          {chats.map((run) => (
            <Toggle key={run.target} pressed={run.target === open} onPressedChange={() => setPicked(run.target)} title={run.title} className="h-auto max-w-56 px-2 py-1 text-xs">
              <span className="truncate">{run.title}</span>
            </Toggle>
          ))}
          <Button className="h-auto px-2 py-1 text-xs" aria-pressed={open === null} onClick={() => setPicked(null)}><PlusIcon aria-hidden className="size-3.5" /> {t("cases.chat.new")}</Button>
        </div>
      )}
      {open ? <OpenChat key={open} id={open} /> : <NewChat key={stage.id} item={item} stage={stage} settings={settings} onStarted={setPicked} />}
    </div>
  );
}

function OpenChat({ id }: { id: string }) {
  const { t } = useTranslation();
  const task = useTask(id);
  if (task.data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        {/* Workflow pedido acima da autonomia da conversa: nada roda até a pessoa escolher (ADR 0063). */}
        <WorkflowRequests task={task.data.id} />
        {/* As execuções que a conversa pediu: andamento, confirmação no lugar e o fim (que também volta como mensagem). */}
        <ConversationRuns task={task.data.id} />
        <div className="border-line grid min-h-[26rem] flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden rounded-lg border @4xl:min-h-44"><ChatView task={task.data} compact /></div>
      </div>
    );
  }
  if (task.isError) return <p className="text-muted-fg text-sm">{t("cases.chat.gone")}</p>;
  return <p role="status" className="text-muted-fg text-sm">{t("cases.chat.loading")}</p>;
}

function NewChat({ item, stage, settings, onStarted }: { item: CaseView; stage: CaseStageState; settings: CaseSettings; onStarted: (id: string) => void }) {
  const { t } = useTranslation();
  const open = useOpenCaseChat();
  const projects = useProjects().data ?? [];
  const defined = settings.stages.find((s) => s.id === stage.id);
  const [prompt, setPrompt] = useState(() => fillPrompt(defined?.prompt ?? "", item, stage.folder));
  const linked = projects.find((p) => p.id === item.project_id);
  const folders: Folder[] = [
    ...(item.path && !item.folder_missing ? [{ key: "case", label: t("cases.chat.caseFolder"), path: item.path }] : []),
    ...[...(linked ? [linked] : []), ...projects.filter((p) => p !== linked)].map((p) => ({ key: p.id, label: p.name, path: p.path })),
  ];
  return (
    <div className="flex flex-col gap-3">
      <NewChatForm className="max-w-none" heading={<StageContext id={item.id} stage={stage.id} skills={defined?.skills ?? []} />}
        input={{ prompt, setPrompt }}
        own={{
          folders,
          send: ({ attachments = [], model = null, effort = null, ...rest }) =>
            open.mutateAsync({ id: item.id, input: { ...rest, attachments, model, effort, stage: stage.id } }),
        }}
        onStarted={(task) => onStarted(task.id)} />
      <Requirements skills={defined?.skills ?? []} project={item.project_id ?? null} />
      {folders.length === 0 && <p role="alert" className="text-failed text-sm">{t("cases.chat.noFolder")}</p>}
    </div>
  );
}

/** O que vai junto com o pedido, para ninguém precisar explicar de novo o que outra etapa já concluiu. */
export function StageContext({ id, stage, skills = [] }: { id: string; stage: string; skills?: string[] }) {
  const { t } = useTranslation();
  const context = useCaseContext(id, stage);
  return (
    <details className="text-muted-fg text-xs">
      <summary className="cursor-pointer">
        {t("cases.context.title")}{skills.length > 0 && ` · ${t("cases.context.skills", { list: skills.join(", ") })}`}
      </summary>
      {context.isError ? <p role="alert" className="text-failed">{context.error.message}</p>
        : <pre className="bg-muted mt-1 max-h-72 overflow-auto rounded-md p-2 whitespace-pre-wrap">{context.data ?? t("cases.context.loading")}</pre>}
    </details>
  );
}
