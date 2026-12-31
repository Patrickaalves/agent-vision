// Servidores MCP para começar uma conexão, dos plugins ligados (`contributes.connections` no manifesto): o diálogo preenche o
// formulário e o usuário completa a credencial. Os de um serviço sem plugin estão na loja. Só sugestão; o daemon valida tudo ao salvar.
import type { ConnectionInput, PluginInfo } from "@/api";

export interface CatalogEntry {
  id: string;
  /** Nome do produto, igual nos dois idiomas. */
  label: string;
  input: ConnectionInput;
}

const base = { description: "", everywhere: false, terminal: true, enabled: true } as const;

/** As sugestões dos plugins ligados, pelo nome. */
export function connectionCatalog(plugins: readonly PluginInfo[] | undefined): CatalogEntry[] {
  const suggested = (plugins ?? []).filter((p) => p.enabled && p.status === "enabled").flatMap((plugin) =>
    (plugin.manifest?.contributes.connections ?? []).map(({ label, ...input }): CatalogEntry => ({ id: `${plugin.id}:${input.name}`, label, input: { ...base, ...input } })));
  return suggested.sort((a, b) => a.label.localeCompare(b.label));
}
