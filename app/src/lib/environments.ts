// Regras puras da aba Ambientes (ADR 0060).
import type { Builds, CaseService, Environment, EnvironmentSettings, LogPage, LogSource, PipelineRun } from "@/api";

export const LOG_SOURCES: LogSource[] = ["argocd", "opensearch", "aws"];
export const LOG_MINUTES = [15, 60, 360, 1440, 10080] as const;

export const EMPTY_SERVICE: CaseService = { repo: "", branch: "", image: "", product: "" };
export const EMPTY_ENVIRONMENT: Environment = {
  name: "", production: false, argocd_project: "", deploy_value: "", log_index: "", aws_profile: "", aws_region: "",
};

/** Junta o que foi detectado ao que está na tela: preenche só o que está vazio, acrescenta o que falta e tira os cartões em branco. */
export function mergeEnvironments(current: Environment[], found: Environment[]): Environment[] {
  const key = (name: string) => name.trim().toLowerCase();
  const kept = current.filter((env) => Object.values(env).some((value) => value !== "" && value !== false));
  const merged = kept.map((env) => {
    const match = found.find((other) => key(other.name) === key(env.name));
    if (!match) return env;
    return {
      ...env,
      argocd_project: env.argocd_project || match.argocd_project,
      log_index: env.log_index || match.log_index,
      aws_profile: env.aws_profile || match.aws_profile,
    };
  });
  const names = new Set(kept.map((env) => key(env.name)));
  return [...merged, ...found.filter((env) => !names.has(key(env.name)))];
}

/** Se um pedaço da versão, de 7 letras ou mais, é o começo do SHA. A mesma regra do core (`has_commit`). */
export const hasCommit = (version: string, sha: string) =>
  version.split(/[-_.+]/).some((part) => part.length >= 7 && sha.toLowerCase().startsWith(part.toLowerCase()));

/** De onde a versão saiu: do último commit do branch, de um anterior dele, ou nenhum dos dois (`null`). */
export function versionOrigin(version: string, builds: Builds | undefined): "head" | "branch" | null {
  if (!builds) return null;
  if (builds.head && hasCommit(version, builds.head)) return "head";
  return builds.snapshots.some((run) => hasCommit(version, run.sha)) ? "branch" : null;
}

export const isRunningBuild = (run: PipelineRun) => run.status !== "completed";
export const runState = (run: PipelineRun) => isRunningBuild(run) ? "running" : run.conclusion === "success" ? "success" : run.conclusion === "cancelled" ? "cancelled" : "failure";

/** Se já há snapshot pronta do último commit; sem isso, o envio levaria a versão anterior. */
export const headIsBuilt = (builds: Builds | undefined) =>
  !!builds?.head && builds.snapshots.some((run) => run.sha === builds.head && run.conclusion === "success");

/** Os ambientes em que a fonte tem o que ler. */
export function logEnvironments(settings: EnvironmentSettings, source: LogSource): Environment[] {
  if (!settings[source]) return [];
  const field = { argocd: "argocd_project", opensearch: "log_index", aws: "aws_profile" } as const;
  return settings.environments.filter((env) => env[field[source]] !== "");
}

/** O log como texto, com a consulta no começo: a evidência precisa poder ser repetida. */
export const logText = (page: LogPage) =>
  [page.command, "", ...page.lines.map((line) => [line.at, line.level, line.origin, line.text].filter(Boolean).join(" "))].join("\n");
