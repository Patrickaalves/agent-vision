import { isSettled } from "@/api";
import { taskRun } from "@/lib/automations";
import { useAutomationTasks, useProjects } from "@/lib/daemon";
import { projectOf } from "@/lib/projects";
import { taskName } from "@/lib/task-name";
import type { ListedRun } from "@/lib/workflow-runs";

/** As tarefas de bots e da agenda como linhas das Execuções, do projeto escolhido ou de todos. */
export function useTaskRuns(project: string | null) {
  const tasks = useAutomationTasks();
  const projects = useProjects().data ?? [];
  const list: ListedRun[] = (tasks.data ?? [])
    .map((task) => taskRun(task, taskName(task), projectOf(task.cwd, projects)?.id ?? ""))
    .filter((run) => !project || run.project === project);
  const live = list.filter(({ task }) => task && !isSettled(task.status));
  return { query: tasks, list, live };
}
