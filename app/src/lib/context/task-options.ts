import type { Project, Task } from "@/api";
import { taskName } from "@/lib/task-name";
import { isUserChat } from "@/lib/chats";
import { projectOf } from "@/lib/projects";

/** Opção de tarefa ou chat exibida no seletor de contexto `@`. */
export interface TaskOption {
  id: string;
  label: string;
  chat: boolean;
}

const MAX_PER_KIND = 8;

export function taskOptions(
  tasks: readonly Task[],
  projects: readonly Project[],
  projectId: string,
  currentId: string | undefined,
  query: string,
): TaskOption[] {
  if (!projectId) return [];
  const projectList = [...projects];
  const q = query.trim().toLowerCase();

  const options = new Map<string, TaskOption>();
  const counts = { chat: 0, task: 0 };
  for (const task of [...tasks].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    if (task.parent_id || task.id === currentId || options.has(task.id)) continue;
    if (task.chat && !isUserChat(task)) continue;
    const kind = task.chat ? "chat" : "task";
    if (counts[kind] >= MAX_PER_KIND || projectOf(task.origin_dir ?? task.cwd, projectList)?.id !== projectId) continue;
    const label = taskName(task).split("\n", 1)[0].trim() || task.id.slice(0, 8);
    if (q && !label.toLowerCase().includes(q) && !task.prompt.toLowerCase().includes(q) && !task.id.toLowerCase().startsWith(q)) continue;
    options.set(task.id, { id: task.id, label: label.slice(0, 120), chat: !!task.chat });
    counts[kind]++;
  }
  return [...options.values()];
}
