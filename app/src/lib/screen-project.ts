import { useParams } from "@tanstack/react-router";
import type { AgentKind, Project } from "@/api";
import { useTask } from "@/lib/daemon";
import { projectOf } from "@/lib/projects";
import { useLocalSession } from "@/lib/sessions";

/** Projeto da tela atual (visão do projeto, quadro do projeto, tarefa ou sessão local), se houver. */
export function useScreenProject(projects: Project[]): Project | null {
  const params = useParams({ strict: false }) as { projectId?: string; taskId?: string; agent?: string; sessionId?: string };
  const task = useTask(params.taskId ?? "").data;
  const { session } = useLocalSession((params.agent ?? "") as AgentKind, params.sessionId ?? "");
  if (params.projectId) return projects.find((p) => p.id === params.projectId) ?? null;
  if (task) return projectOf(task.origin_dir ?? task.cwd, projects) ?? null;
  if (session?.cwd) return projectOf(session.cwd, projects) ?? null;
  return null;
}
