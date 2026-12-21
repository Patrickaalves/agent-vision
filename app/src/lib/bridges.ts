import type { BridgeState } from "@/api";

/** Nome de cada ponte (o id é o do plugin oficial, `plugins::bridges` no daemon). Id sem nome aparece como veio. */
const NAMES: Record<string, string> = {
  "ai-memory": "ai-memory",
  "code-index": "Code Index",
  "azure-devops": "Azure DevOps",
  github: "GitHub",
  argocd: "ArgoCD",
  "aws-logs": "AWS Logs",
  opensearch: "OpenSearch",
  postman: "Postman",
  dify: "Dify",
  "local-hub": "Local Hub",
};

/** Pontes com plano (o plugin escolhe servidor ou CLI): o painel do plugin oferece conferir o caminho. */
export const PROBED_BRIDGES: readonly string[] = ["ai-memory", "code-index"];

/**
 * Campos da configuração que valem só por projeto: o daemon os ignora na configuração geral do plugin (uma coordenada
 * global misturaria a memória de repositórios diferentes), então o formulário geral não os mostra.
 */
export function generalField(plugin: string, key: string): boolean {
  return plugin !== "ai-memory" || (key !== "workspace" && key !== "project");
}

export function bridgeName(id: string): string {
  return NAMES[id] ?? id;
}

/**
 * As pontes desligadas entre `ids`. Sem a lista do daemon (versão antiga, ainda carregando), nada aparece desligado:
 * o aviso só sai quando o daemon diz que a integração está desligada.
 */
export function bridgesOff(bridges: BridgeState[] | undefined, ids: readonly string[]): string[] {
  if (!bridges) return [];
  return ids.filter((id) => bridges.some((b) => b.id === id && !b.enabled));
}
