import { isSettled, type Project, type Task, type TaskSummary } from "@/api";
import { isWithin, pathDepth } from "@/lib/paths";
import { tauriCore } from "@/lib/sessions";

/** As pastas já procuradas em cada lista de projetos. A lista do cache do Query só troca quando um projeto muda. */
const found = new WeakMap<readonly Project[], Map<string, Project | undefined>>();

/**
 * O projeto mais específico que contém `cwd` (regra de caminho em `lib/paths.ts`, também no Windows).
 *
 * Guarda a resposta: a barra pergunta por cada tarefa e cada sessão a cada aviso do daemon, e comparar com todos os projetos
 * travava a interface com dezenas deles. **Não mude a lista no lugar**; passe outra.
 */
export function projectOf(cwd: string | null, projects: readonly Project[]): Project | undefined {
  if (!cwd) return undefined;
  let known = found.get(projects);
  if (!known) found.set(projects, (known = new Map()));
  if (!known.has(cwd)) known.set(cwd, deepest(cwd, projects));
  return known.get(cwd);
}

function deepest(cwd: string, projects: readonly Project[]): Project | undefined {
  let best: Project | undefined;
  for (const project of projects) {
    if (isWithin(cwd, project.path) && (!best || pathDepth(project.path) > pathDepth(best.path))) best = project;
  }
  return best;
}

/** Quantas tarefas e chats principais ainda andam no projeto: é o que "Parar tudo" alcança, com `countChats` ou sem. */
export function activeInProject(projectId: string, projects: Project[], tasks: Task[] = [], chats: TaskSummary[] = []): number {
  return [
    ...tasks.map((task) => ({ task, dir: task.origin_dir ?? task.cwd })),
    ...chats.map((task) => ({ task, dir: task.worktree?.repo ?? task.cwd })),
  ].filter(({ task, dir }) => !task.parent_id && !isSettled(task.status) && projectOf(dir, projects)?.id === projectId).length;
}

export const canPickDirectory = () => Boolean(tauriCore());

/** A pasta escolhida no seletor do sistema, como está: o daemon roda no mesmo sistema que o app. */
export function pickDirectory(title: string): Promise<string | null> {
  return pick({ directory: true, title });
}

/** Um `.code-workspace` do VS Code escolhido no seletor do sistema. */
export function pickWorkspaceFile(title: string): Promise<string | null> {
  return pick({ directory: false, title, filters: [{ name: "VS Code", extensions: ["code-workspace"] }] });
}

async function pick(options: { directory: boolean; title: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null> {
  const core = tauriCore();
  if (!core) return null;
  const picked = await core.invoke<string | string[] | null>("plugin:dialog|open", {
    options: { ...options, multiple: false },
  });
  return Array.isArray(picked) ? (picked[0] ?? null) : picked;
}
